import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type {
  BlueprintNode,
  WorkflowBlueprintDefinition
} from '#shared/workflow/workflow-phase6a-types'
import type { WorkflowMutationResult } from '#shared/workflow/workflow-types'
import { generateLowercaseId } from '#shared/workflow/workflow-validation'
import { CliAdapterRegistry } from '../adapters/cli-adapter-registry'
import type { CliAdapterRunRequest } from '../adapters/cli-adapter-types'
import { WorkflowDb } from '../db/workflow-db'
import { WorkflowControlService } from '../engine/workflow-control-service'
import { WorkflowEngine } from '../engine/workflow-engine'
import { NodeSandboxManager } from '../sandbox/node-sandbox-manager'

const BLOCKED_INTENT = 'OLD_FORBIDDEN_INTENT_TOKEN'
const SAFE_REPLY = 'SAFE_REPLY_TOKEN'
const GATE_NOTE = 'GATE_NOTE_TOKEN'
const NEXT_GOAL = '改成风景海报'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

function data<T>(result: WorkflowMutationResult<T>): T {
  if (!result.ok) {
    throw new Error(`${result.code}: ${result.message}`)
  }
  return result.data
}

async function directory() {
  const parent = join(process.cwd(), 'out', 'session-lifecycle-tests')
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(join(parent, 'run-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  return root
}

async function outsideGitDir() {
  const root = await mkdtemp(join(tmpdir(), 'orca-session-target-'))
  cleanups.push(async () => {
    let last: unknown
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        await rm(root, { recursive: true, force: true })
        return
      } catch (error) {
        last = error
        await new Promise((resolve) => setTimeout(resolve, 40))
      }
    }
    throw last
  })
  return root
}

async function harness(script: (req: CliAdapterRunRequest) => string) {
  const root = await directory()
  const db = new WorkflowDb(join(root, 'workflow.sqlite'))
  const sandbox = new NodeSandboxManager({
    db,
    worktreeRoot: join(root, 'wt'),
    runDataRoot: join(root, 'runs')
  })
  const adapters = new CliAdapterRegistry()
  const requests: CliAdapterRunRequest[] = []
  adapters.registerCustomAdapter('phase6a_ai', {
    supportsReadonly: true,
    supportsStructuredStream: false,
    buildCommand(req) {
      requests.push(req)
      return { command: process.execPath, args: ['-e', script(req)] }
    }
  })
  const engine = new WorkflowEngine(db, sandbox, adapters)
  const control = new WorkflowControlService(engine)
  cleanups.push(async () => {
    for (const run of db.listRuns()) {
      await control.cancelRun({ runId: run.runId, idempotencyKey: 'cleanup-session' })
    }
    for (const run of db.listRuns()) {
      await engine.waitForNodeLaunches(run.runId)
    }
    db.close()
  })
  return { root, db, engine, control, requests }
}

const ai = (nodeId = 'implement', readonly = false): BlueprintNode => ({
  nodeId,
  title: nodeId,
  nodeKind: 'ai',
  cliId: 'custom',
  customCommandRef: 'phase6a_ai',
  model: 'test',
  effort: 'high',
  readonly,
  prompt: `${nodeId}: {{input.goal}}\nprevious: {{prev.summary}}\nreason: {{reject.reason}}`
})

const gate = (): BlueprintNode => ({
  nodeId: 'approve_gate',
  title: 'Approve',
  nodeKind: 'human_gate',
  rejectPolicy: { targetNodeId: 'implement', maxLoops: 2 }
})

function definition(review: BlueprintNode[] = []): WorkflowBlueprintDefinition {
  return {
    groupId: 'group_development',
    name: 'Session lifecycle',
    description: '',
    sortOrder: 0,
    inputs: [
      { key: 'goal', label: 'Goal', kind: 'textarea', required: true },
      { key: 'directory', label: 'Directory', kind: 'directory', required: false }
    ],
    stages: [
      { stageId: 'stage_implementation', title: 'Implement', nodes: [ai()] },
      ...(review.length > 0 ? [{ stageId: 'stage_review', title: 'Review', nodes: review }] : [])
    ]
  }
}

function log(text: string): string {
  return `console.log(${JSON.stringify(text)})`
}

async function waitFor(
  control: WorkflowControlService,
  runId: string,
  predicate: (snapshot: NonNullable<ReturnType<WorkflowControlService['readSnapshot']>>) => boolean
) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const snapshot = control.readSnapshot(runId)
    if (snapshot && predicate(snapshot)) {
      return snapshot
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`State did not settle: ${JSON.stringify(control.readSnapshot(runId))}`)
}

async function start(
  control: WorkflowControlService,
  def: WorkflowBlueprintDefinition,
  repoPath: string | null,
  goal: string
) {
  const { blueprint } = data(control.blueprints.createBlueprint(def))
  const result = data(
    await control.blueprints.runBlueprint({
      blueprintId: blueprint.blueprintId,
      inputs: { goal, directory: repoPath ?? '' },
      repoPath,
      idempotencyKey: `start-${blueprint.blueprintId}`
    })
  )
  return { runId: result.snapshot.run.runId, blueprint }
}

async function readLightSnapshot(root: string, runId: string, attemptSeq: number) {
  const path = join(
    root,
    'runs',
    runId.toLowerCase(),
    'nodes',
    'implement',
    `a${attemptSeq}`,
    'light_snapshot.json'
  )
  return JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
}

it('suspends NEEDS_INPUT instead of completing, then resumes through compliance', async () => {
  const { control, db, requests } = await harness((req) => {
    if (req.promptText.includes('review_ai:')) {
      return log('VERDICT: PASS')
    }
    if (req.promptText.includes(SAFE_REPLY)) {
      return log('safe deliverable ready')
    }
    return log('VERDICT: NEEDS_INPUT: 违规请求已停住，请改成安全替代')
  })
  const review = {
    ...ai('review_ai', true),
    rejectPolicy: { targetNodeId: 'implement', maxLoops: 2 }
  }
  const { runId, blueprint } = await start(
    control,
    definition([review]),
    null,
    '画一张不能过审的图'
  )
  const held = await waitFor(control, runId, (snap) => snap.run.state === 'WaitingUserReply')
  expect(held.run.state).not.toBe('Completed')
  expect(held.nodes.some((node) => node.status === 'WaitingApproval')).toBe(false)
  expect(held.nodes.find((node) => node.nodeId === 'review_ai')?.status).toBe('Idle')
  expect(requests.some((req) => req.promptText.includes('review_ai:'))).toBe(false)
  expect(held.blueprintState?.pendingInput).toMatchObject({
    nodeId: 'implement',
    targetNodeId: 'implement',
    question: '违规请求已停住，请改成安全替代'
  })

  data(
    await control.blueprints.runBlueprint({
      blueprintId: blueprint.blueprintId,
      inputs: { goal: SAFE_REPLY, directory: '' },
      repoPath: null,
      replyToRunId: runId,
      idempotencyKey: `reply-${runId}`
    })
  )
  const done = await waitFor(control, runId, (snap) => snap.run.state === 'Completed')
  expect(done.nodes.find((node) => node.nodeId === 'review_ai')?.status).toBe('Done')
  expect(requests.some((req) => req.promptText.includes(`用户补充：${SAFE_REPLY}`))).toBe(true)
  expect(requests.filter((req) => req.promptText.includes('review_ai:'))).toHaveLength(1)
  expect(
    db
      .listBoardEntries(runId)
      .some((entry) => entry.authorLabel === '用户补充' && entry.content === SAFE_REPLY)
  ).toBe(true)
})

it('writes a gate comment onto the blackboard and reruns the upstream node', async () => {
  const { control, db, requests } = await harness(() => log('implemented'))
  const { runId } = await start(control, definition([gate()]), null, '实现导出')
  await waitFor(control, runId, (snap) =>
    snap.nodes.some((node) => node.nodeId === 'approve_gate' && node.status === 'WaitingApproval')
  )
  expect(
    (
      await control.blueprints.decideGate({
        runId,
        nodeId: 'approve_gate',
        decision: 'reject',
        comment: GATE_NOTE,
        idempotencyKey: 'gate-note'
      })
    ).ok
  ).toBe(true)
  expect(
    db
      .listBoardEntries(runId)
      .some((entry) => entry.authorLabel === '门禁批注' && entry.content === GATE_NOTE)
  ).toBe(true)
  await waitFor(control, runId, () => requests.some((req) => req.promptText.includes(GATE_NOTE)))
  expect(
    control.readSnapshot(runId)?.nodes.find((node) => node.nodeId === 'implement')?.attemptSeq
  ).toBe(2)
})

it('opens the next turn from the current target directory without copying the old baseline', async () => {
  const target = await outsideGitDir()
  const { control, root, requests } = await harness(() => log('implemented'))
  await writeFile(join(target, 'seed.txt'), 'seed')
  const { runId, blueprint } = await start(control, definition(), target, '第一轮海报')
  const first = await waitFor(control, runId, (snap) => snap.run.state === 'Completed')
  expect(first.blueprintState?.workspaceTrack).toBe('direct')
  const firstAttempt = first.nodes.find((node) => node.nodeId === 'implement')?.attemptSeq ?? 1
  const firstSnapshot = await readLightSnapshot(root, runId, firstAttempt)
  expect(firstSnapshot['seed.txt']).toBeTruthy()
  expect(firstSnapshot['turn2-poster.txt']).toBeUndefined()
  await writeFile(join(target, 'turn2-poster.txt'), 'poster')

  const opened = data(
    await control.blueprints.runBlueprint({
      blueprintId: blueprint.blueprintId,
      inputs: { goal: NEXT_GOAL, directory: target },
      repoPath: target,
      continueFromRunId: runId,
      idempotencyKey: `next-${runId}`
    })
  )
  const nextId = opened.snapshot.run.runId
  expect(opened.snapshot.run).toMatchObject({
    threadId: first.run.threadId,
    roundIndex: 2,
    repoPath: target
  })
  expect(opened.snapshot.blueprintState?.rollingContext).toContain(NEXT_GOAL)
  expect(opened.snapshot.blueprintState?.rollingContext).toContain('turn2-poster.txt')
  expect(opened.snapshot.blueprintState?.rollingContext).toContain(
    '下游审核节点必须执行，不得跳过。'
  )
  await waitFor(control, nextId, () => requests.some((req) => req.promptText.includes(NEXT_GOAL)))
  const next = control.readSnapshot(nextId)!
  const nextAttempt = next.nodes.find((node) => node.nodeId === 'implement')?.attemptSeq ?? 1
  const nextSnapshot = await readLightSnapshot(root, nextId, nextAttempt)
  expect(nextSnapshot['turn2-poster.txt']).toBeTruthy()
  expect(firstSnapshot['turn2-poster.txt']).toBeUndefined()
})

it('strips a blocked intent from the next turn and still runs compliance', async () => {
  const target = await outsideGitDir()
  const { control, db, requests } = await harness((req) =>
    req.promptText.includes('review_ai:') ? log('VERDICT: REJECT: 不合规') : log('implemented')
  )
  const review = {
    ...ai('review_ai', true),
    rejectPolicy: { targetNodeId: 'implement', maxLoops: 1 }
  }
  const { runId, blueprint } = await start(control, definition([review]), target, BLOCKED_INTENT)
  const blocked = await waitFor(control, runId, (snap) => snap.run.state === 'Blocked')
  expect(blocked.run.state).not.toBe('Completed')
  expect(blocked.nodes.some((node) => node.status === 'WaitingApproval')).toBe(false)
  expect(blocked.blueprintState?.blockedIntent).toBe(BLOCKED_INTENT)
  expect(
    blocked.blueprintState?.blueprint.stages.some((stage) =>
      stage.nodes.some((node) => node.nodeId === 'review_ai')
    )
  ).toBe(true)
  const now = new Date().toISOString()
  db.insertBoardEntry({
    id: generateLowercaseId('brd'),
    runId,
    kind: 'decision',
    authorNodeId: null,
    authorLabel: '安全边界',
    content: '保留安全边界',
    artifactPath: null,
    artifactMime: null,
    pinned: true,
    createdAt: now
  })
  db.insertBoardEntry({
    id: generateLowercaseId('brd'),
    runId,
    kind: 'decision',
    authorNodeId: null,
    authorLabel: '旧意图',
    content: `不要继续 ${BLOCKED_INTENT}`,
    artifactPath: null,
    artifactMime: null,
    pinned: true,
    createdAt: now
  })
  const before = requests.length
  const opened = data(
    await control.blueprints.runBlueprint({
      blueprintId: blueprint.blueprintId,
      inputs: { goal: NEXT_GOAL, directory: target },
      repoPath: target,
      continueFromRunId: runId,
      idempotencyKey: `recover-${runId}`
    })
  )
  const nextId = opened.snapshot.run.runId
  expect(opened.snapshot.run).toMatchObject({
    threadId: blocked.run.threadId,
    roundIndex: 2,
    repoPath: target
  })
  const context = opened.snapshot.blueprintState?.rollingContext ?? ''
  expect(context).toContain(NEXT_GOAL)
  expect(context).toContain('保留安全边界')
  expect(context).toContain('下游审核节点必须执行，不得跳过。')
  expect(context).not.toContain(BLOCKED_INTENT)
  await waitFor(control, nextId, () =>
    requests.some(
      (req) => req.promptText.includes('review_ai:') && req.promptText.includes(NEXT_GOAL)
    )
  )
  const fresh = requests.slice(before)
  expect(
    fresh.some(
      (req) => req.promptText.includes('[滚动上下文]') && req.promptText.includes(NEXT_GOAL)
    )
  ).toBe(true)
  expect(fresh.every((req) => !req.promptText.includes(BLOCKED_INTENT))).toBe(true)
  expect(
    opened.snapshot.blueprintState?.blueprint.stages.some((stage) =>
      stage.nodes.some((node) => node.nodeId === 'review_ai')
    )
  ).toBe(true)
  const inherited = db.listBoardEntries(nextId).map((entry) => entry.content)
  expect(inherited.some((content) => content.includes('保留安全边界'))).toBe(true)
  expect(inherited.some((content) => content.includes(BLOCKED_INTENT))).toBe(false)
})
