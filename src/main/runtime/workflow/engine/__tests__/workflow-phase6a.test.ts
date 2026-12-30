import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import type {
  BlueprintNode,
  WorkflowBlueprintDefinition
} from '#shared/workflow/workflow-phase6a-types'
import type { WorkflowMutationResult } from '#shared/workflow/workflow-types'
import {
  formatFriendlyWorkflowError,
  publicSoloErrorDetail
} from '#shared/workflow/workflow-error-copy'
import { BlueprintDefinitionSchema } from '#shared/workflow/workflow-blueprint-validation'
import { normalizeWorkflowSessionSpec } from '#shared/workflow/workflow-validation'
import { CliAdapterRegistry } from '../../adapters/cli-adapter-registry'
import type { CliAdapterRunRequest } from '../../adapters/cli-adapter-types'
import { WorkflowDb } from '../../db/workflow-db'
import { WORKFLOW_SCHEMA_SQL } from '../../db/workflow-db-schema'
import { NodeSandboxManager } from '../../sandbox/node-sandbox-manager'
import { WorkflowControlService } from '../workflow-control-service'
import { WorkflowEngine } from '../workflow-engine'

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
  const parent = join(process.cwd(), 'out', 'phase6a-tests')
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(join(parent, 'run-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  return root
}
async function harness(
  script: (req: CliAdapterRunRequest) => string = () => 'console.log("implementation complete")'
) {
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
    if (!db.isOpen()) {
      return
    }
    for (const run of db.listRuns()) {
      await control.cancelRun({ runId: run.runId, idempotencyKey: 'cleanup-phase6a' })
    }
    for (const run of db.listRuns()) {
      await engine.waitForNodeLaunches(run.runId)
    }
    db.close()
  })
  return { root, db, adapters, engine, control, requests }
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
function definition(nodes: BlueprintNode[] = [gate()]): WorkflowBlueprintDefinition {
  return {
    groupId: 'group_development',
    name: 'Phase6a example',
    description: '',
    sortOrder: 0,
    inputs: [
      { key: 'goal', label: 'Goal', kind: 'textarea', required: true },
      { key: 'directory', label: 'Directory', kind: 'directory', required: false }
    ],
    stages: [
      { stageId: 'stage_implementation', title: 'Implement', nodes: [ai()] },
      { stageId: 'stage_review', title: 'Review', nodes }
    ]
  }
}
async function waitFor(
  control: WorkflowControlService,
  runId: string,
  predicate: (snapshot: NonNullable<ReturnType<WorkflowControlService['readSnapshot']>>) => boolean
) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const snapshot = control.readSnapshot(runId)!
    if (predicate(snapshot)) {
      return snapshot
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`State did not settle: ${JSON.stringify(control.readSnapshot(runId))}`)
}
async function start(control: WorkflowControlService, def = definition(), repoPath?: string) {
  const { blueprint } = data(control.blueprints.createBlueprint(def))
  const params = {
    blueprintId: blueprint.blueprintId,
    inputs: { goal: 'Goal value' },
    repoPath,
    idempotencyKey: `start-${blueprint.blueprintId}`
  }
  const result = data(await control.blueprints.runBlueprint(params))
  return { runId: result.snapshot.run.runId, blueprint, params }
}

it('migrates a populated old SQLite database without losing runs and idempotently restores missing builtins', async () => {
  const root = await directory()
  const path = join(root, 'old.sqlite')
  const old = new DatabaseSync(path)
  old.exec(WORKFLOW_SCHEMA_SQL)
  const spec = normalizeWorkflowSessionSpec({
    sessionId: 'sess_legacy123',
    title: 'Legacy autonomous',
    mode: 'single_chat',
    nodes: [{ nodeId: 'legacy_chat', title: 'chat', cliId: 'shell', prompt: 'echo legacy' }]
  })
  old
    .prepare(`INSERT INTO workflow_runs (run_id, session_id, title, mode, repo_path, base_ref, base_commit_sha, concurrency_limit, state, spec_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, '', '', '', 1, 'Completed', ?, '2026-01-01', '2026-01-01')`)
    .run(spec.runId, spec.sessionId, spec.title, spec.mode, JSON.stringify(spec))
  old.close()
  const db = new WorkflowDb(path)
  expect(db.getRun(spec.runId)).toMatchObject({
    title: 'Legacy autonomous',
    blueprintId: null,
    pinned: false
  })
  expect(db.blueprints.listGroups().map((group) => group.name)).toEqual([
    '研发与审计',
    '内容与脚本'
  ])
  expect(db.blueprints.listBlueprints()).toHaveLength(3)
  for (const blueprint of db.blueprints.listBlueprints()) {
    expect(
      BlueprintDefinitionSchema.safeParse({
        groupId: blueprint.groupId,
        name: blueprint.name,
        description: blueprint.description,
        sortOrder: blueprint.sortOrder,
        inputs: blueprint.inputs,
        stages: blueprint.stages
      }).success
    ).toBe(true)
  }
  db.rawDb().exec('DELETE FROM workflow_blueprints; DELETE FROM workflow_blueprint_groups;')
  db.close()
  const reopened = new WorkflowDb(path)
  expect(reopened.listRuns()).toHaveLength(1)
  expect(reopened.blueprints.listBlueprints()).toHaveLength(3)
  reopened.close()
})

it('rejects invalid reverse edges, required directories and stale node updates', async () => {
  const { control } = await harness()
  const def = definition()
  const { blueprint } = data(control.blueprints.createBlueprint(def))
  expect(
    control.blueprints.createBlueprint({
      ...def,
      inputs: [{ key: 'repo', label: 'repo', kind: 'directory', required: true }]
    }).ok
  ).toBe(false)
  expect(
    control.blueprints.updateBlueprint({
      blueprintId: blueprint.blueprintId,
      expectedRevision: 1,
      node: { ...gate(), rejectPolicy: { targetNodeId: 'approve_gate', maxLoops: 2 } }
    }).ok
  ).toBe(false)
  const updated = data(
    control.blueprints.updateBlueprint({
      blueprintId: blueprint.blueprintId,
      expectedRevision: 1,
      node: { ...gate(), rejectPolicy: { targetNodeId: 'implement', maxLoops: 1 } }
    })
  )
  expect(updated.blueprint.revision).toBe(2)
  expect(
    control.blueprints.updateBlueprint({
      blueprintId: blueprint.blueprintId,
      expectedRevision: 1,
      node: gate()
    })
  ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' })
  expect(control.blueprints.deleteGroup(def.groupId).ok).toBe(false)
})

it('runs with no repo, pauses at a zero-token human gate and makes decisions idempotent', async () => {
  const { control } = await harness()
  const { runId, params } = await start(control)
  const snapshot = await waitFor(control, runId, (snap) =>
    snap.nodes.some((node) => node.status === 'WaitingApproval')
  )
  expect(snapshot.run.repoPath).toBeNull()
  expect(snapshot.run.spec.nodes[0].workspacePolicy).toBe('ephemeral_dir')
  expect(snapshot.nodes.find((node) => node.nodeId === 'approve_gate')?.usage).toMatchObject({
    inputTokens: 0,
    outputTokens: 0
  })
  expect(data(await control.blueprints.runBlueprint(params)).snapshot.run.runId).toBe(runId)
  const decision = {
    runId,
    nodeId: 'approve_gate',
    decision: 'approve' as const,
    comment: 'Accepted',
    idempotencyKey: 'gate-approved'
  }
  expect((await control.blueprints.decideGate(decision)).ok).toBe(true)
  expect((await control.blueprints.decideGate(decision)).ok).toBe(true)
  await waitFor(control, runId, (snap) => snap.run.state === 'Completed')
  expect(
    (await control.readNodeDetail({ runId, nodeId: 'approve_gate' }))?.manifest?.summary
  ).toContain('Accepted')
  expect(control.readSnapshot(runId)?.blueprintState?.gateDecisions).toHaveLength(1)
  expect(await control.blueprints.decideGate({ ...decision, comment: 'Changed' })).toMatchObject({
    ok: false,
    code: 'IDEMPOTENCY_CONFLICT'
  })
})

it('supports non-Git folders, readonly permission transmission, and optional directory inputs', async () => {
  const { control, root, requests } = await harness()
  const source = join(root, 'folder with spaces')
  await mkdir(source)
  await writeFile(join(source, '.git'), 'gitdir: ./missing-git-dir')
  await writeFile(join(source, 'example.txt'), 'source')
  const def = definition()
  def.stages[0].nodes = [ai('implement', true)]
  const { runId } = await start(control, def, source)
  await waitFor(control, runId, (snap) =>
    snap.nodes.some((node) => node.status === 'WaitingApproval')
  )
  expect(control.readSnapshot(runId)?.run.spec.nodes[0].workspacePolicy).toBe('none')
  expect(requests[0].readonlyDirs).toContain(source)
  expect(requests[0].mcpPolicy).toBe('disabled')
  expect(await readFile(join(source, 'example.txt'), 'utf8')).toBe('source')
})

it('runs same-stage nodes concurrently and joins all before the next gate', async () => {
  const { control, requests } = await harness(
    (req) =>
      `setTimeout(()=>console.log(${JSON.stringify(req.promptText.includes('review_a') ? 'A' : 'B')}), 150)`
  )
  const def = definition([ai('review_a', true), ai('review_b', true)])
  def.stages.push({ stageId: 'stage_gate', title: 'Gate', nodes: [gate()] })
  const { runId } = await start(control, def)
  await waitFor(
    control,
    runId,
    (snap) => snap.nodes.filter((node) => node.status === 'Running').length === 2
  )
  expect(
    control.readSnapshot(runId)?.nodes.find((node) => node.nodeId === 'approve_gate')?.status
  ).toBe('Idle')
  await waitFor(control, runId, (snap) =>
    snap.nodes.some((node) => node.nodeId === 'approve_gate' && node.status === 'WaitingApproval')
  )
  expect(requests).toHaveLength(3)
  expect(control.readSnapshot(runId)?.nodes.filter((node) => node.status === 'Done')).toHaveLength(
    3
  )
})

it('reworks after a nonzero shell exit, persists outputs and injects the rejection reason', async () => {
  const { control, requests } = await harness()
  const check: BlueprintNode = {
    nodeId: 'shell_check',
    title: 'Check',
    nodeKind: 'shell',
    command:
      'node -e "console.log(\'shell-reason\');process.exit(Number(process.env.ORCA_WF_ATTEMPT_SEQ) === 1 ? 1 : 0)"',
    rejectPolicy: { targetNodeId: 'implement', maxLoops: 2 }
  }
  const def = definition([check])
  const { runId } = await start(control, def)
  const done = await waitFor(control, runId, (snap) => snap.run.state === 'Completed')
  expect(done.blueprintState?.rejectHistory).toMatchObject([
    { loopIndex: 1, triggeredBy: 'shell', toNodeId: 'implement' }
  ])
  expect(requests[1].promptText).toContain('shell-reason')
  const detail = await control.readNodeDetail({ runId, nodeId: 'shell_check' })
  expect(detail?.blueprintAttempts).toHaveLength(2)
  expect(detail?.blueprintAttempts?.[0].summary).toContain('shell-reason')
  expect(detail?.node.usage).toMatchObject({ inputTokens: 0, outputTokens: 0 })
})

it('only explicit AI REJECT triggers rework and records AI review history', async () => {
  let reviews = 0
  const { control, requests } = await harness((req) => {
    if (!req.promptText.includes('review_ai:')) {
      return 'console.log("implemented")'
    }
    return `console.log(${JSON.stringify(++reviews === 1 ? 'VERDICT: REJECT: fix parser boundary' : 'Example REJECT word is not a verdict.\nVERDICT: PASS')})`
  })
  const review = {
    ...ai('review_ai', true),
    rejectPolicy: { targetNodeId: 'implement', maxLoops: 2 }
  }
  const { runId } = await start(control, definition([review]))
  const done = await waitFor(control, runId, (snap) => snap.run.state === 'Completed')
  expect(done.blueprintState?.rejectHistory).toMatchObject([
    { reason: 'fix parser boundary', triggeredBy: 'ai_review' }
  ])
  expect(
    requests.filter((req) => req.promptText.includes('# Task (Node: implement,'))[1].promptText
  ).toContain('fix parser boundary')
})

it('supports human rejection and freezes at the loop limit until explicitly approved', async () => {
  const { control } = await harness()
  const limitedGate = { ...gate(), rejectPolicy: { targetNodeId: 'implement', maxLoops: 1 } }
  const { runId } = await start(control, definition([limitedGate]))
  await waitFor(control, runId, (snap) =>
    snap.nodes.some((node) => node.status === 'WaitingApproval')
  )
  data(
    await control.blueprints.decideGate({
      runId,
      nodeId: 'approve_gate',
      decision: 'reject',
      comment: 'redo requested',
      idempotencyKey: 'reject-first'
    })
  )
  await waitFor(control, runId, (snap) =>
    snap.nodes.some(
      (node) =>
        node.nodeId === 'approve_gate' && node.status === 'WaitingApproval' && node.attemptSeq === 2
    )
  )
  data(
    await control.blueprints.decideGate({
      runId,
      nodeId: 'approve_gate',
      decision: 'reject',
      comment: 'still rejected',
      idempotencyKey: 'reject-again'
    })
  )
  expect(control.readSnapshot(runId)?.blueprintState?.circuitBreaker?.reason).toContain(
    'Reject limit'
  )
  expect(
    await control.blueprints.decideGate({
      runId,
      nodeId: 'approve_gate',
      decision: 'reject',
      comment: 'again',
      idempotencyKey: 'reject-over-limit'
    })
  ).toMatchObject({ ok: false, code: 'INVALID_STATE_TRANSITION' })
  data(
    await control.blueprints.decideGate({
      runId,
      nodeId: 'approve_gate',
      decision: 'approve',
      idempotencyKey: 'approve-breaker'
    })
  )
  const done = await waitFor(control, runId, (snap) => snap.run.state === 'Completed')
  expect(done.blueprintState?.rejectHistory).toHaveLength(1)
  expect(done.blueprintState?.circuitBreaker).toBeNull()
})

it('opens a circuit breaker after repeated shell failures and deletes that blocked run with the blueprint', async () => {
  const { control } = await harness()
  const { runId, blueprint } = await start(
    control,
    definition([
      {
        nodeId: 'shell_check',
        title: 'Check',
        nodeKind: 'shell',
        command: 'node -e "console.log(\'failure\');process.exit(1)"',
        rejectPolicy: { targetNodeId: 'implement', maxLoops: 1 }
      }
    ])
  )
  const broken = await waitFor(control, runId, (snap) =>
    Boolean(snap.blueprintState?.circuitBreaker)
  )
  expect(broken.run.state).toBe('Blocked')
  expect(broken.nodes.find((node) => node.nodeId === 'shell_check')?.status).toBe('Error')
  expect(broken.nodes.find((node) => node.nodeId === 'implement')?.attemptSeq).toBe(2)
  expect(data(await control.blueprints.deleteBlueprint(blueprint.blueprintId)).deleted).toBe(true)
  expect(control.readSnapshot(runId)).toBeNull()
  expect(
    await control.blueprints.decideGate({
      runId,
      nodeId: 'shell_check',
      decision: 'approve',
      idempotencyKey: 'force-check-pass'
    })
  ).toMatchObject({ ok: false, code: 'RUN_NOT_FOUND' })
})

it('pins solo chats, filters blueprint ownership and retains legacy list calls', async () => {
  const { control } = await harness()
  const solo = data(
    await control.createRun({
      sessionId: 'sess_solo1234',
      title: 'Solo conversation',
      mode: 'single_chat',
      nodes: [{ nodeId: 'chat_node', title: 'Chat', cliId: 'shell', prompt: 'echo hello' }]
    })
  ).snapshot.run.runId
  const { runId, blueprint } = await start(control)
  data(control.blueprints.setPinned({ runId: solo, pinned: true }))
  expect(control.listRuns().total).toBe(2)
  expect(control.listRuns().runs[0]).toMatchObject({ runId: solo, pinned: true, blueprintId: null })
  expect(control.listRuns({ scope: 'solo_chat' }).runs.map((run) => run.runId)).toEqual([solo])
  expect(
    control
      .listRuns({ scope: 'blueprint', blueprintId: blueprint.blueprintId })
      .runs.map((run) => run.runId)
  ).toEqual([runId])
  expect(control.listRuns({ scope: 'all', search: 'SOLO' }).total).toBe(1)
  data(control.blueprints.setPinned({ runId: solo, pinned: false }))
  expect(control.listRuns({ scope: 'solo_chat' }).runs[0].pinned).toBe(false)
})

it('terminates a running sibling before rework and discards its late completion', async () => {
  let reviews = 0
  const { control, engine } = await harness((req) => {
    if (req.promptText.includes('slow_review:') && ++reviews === 1) {
      return 'console.log("started");setTimeout(()=>console.log("late old result"),60000)'
    }
    return 'console.log("current result")'
  })
  const { runId } = await start(control, definition([ai('slow_review', true), gate()]))
  await waitFor(
    control,
    runId,
    (snap) =>
      snap.nodes.some((node) => node.status === 'WaitingApproval') &&
      Boolean(engine.getActiveExecution(runId, 'slow_review'))
  )
  const old = engine.getActiveExecution(runId, 'slow_review')!
  data(
    await control.blueprints.decideGate({
      runId,
      nodeId: 'approve_gate',
      decision: 'reject',
      comment: 'Rebuild safely',
      idempotencyKey: 'reject-with-sibling'
    })
  )
  expect((await old.handle.done).cancelled).toBe(true)
  expect(engine.getActiveExecution(runId, 'slow_review')?.executionId).not.toBe(old.executionId)
  await waitFor(control, runId, (snap) =>
    snap.nodes.some(
      (node) => node.nodeId === 'slow_review' && node.status === 'Done' && node.attemptSeq === 2
    )
  )
  const detail = await control.readNodeDetail({ runId, nodeId: 'slow_review' })
  expect(detail?.blueprintAttempts?.map((attempt) => attempt.summary)).toEqual(['current result'])
  expect(detail?.node.attemptSeq).toBe(2)
})

it('routes AI execution failure through the same bounded review policy', async () => {
  let reviews = 0
  const { control } = await harness((req) => {
    if (req.promptText.includes('review_ai:') && ++reviews === 1) {
      return 'console.error("review execution failed");process.exit(3)'
    }
    return 'console.log("VERDICT: PASS")'
  })
  const review = {
    ...ai('review_ai', true),
    rejectPolicy: { targetNodeId: 'implement', maxLoops: 1 }
  }
  const { runId } = await start(control, definition([review]))
  const done = await waitFor(control, runId, (snap) => snap.run.state === 'Completed')
  expect(done.blueprintState?.rejectHistory).toMatchObject([
    { triggeredBy: 'ai_review', loopIndex: 1 }
  ])
  expect(
    done.blueprintState?.attempts.filter((attempt) => attempt.nodeId === 'review_ai')
  ).toHaveLength(2)
})

it('supports optional ungrouped blueprints without breaking foreign keys or visible groups list', async () => {
  const { control, db } = await harness()
  const ungroupedDef = { ...definition(), groupId: 'group_ungrouped', name: 'Ungrouped Mode' }
  const { blueprint } = data(control.blueprints.createBlueprint(ungroupedDef))
  expect(blueprint.groupId).toBe('group_ungrouped')
  // System placeholder group stays hidden from user-facing listGroups
  expect(db.blueprints.listGroups().map((g) => g.groupId)).not.toContain('group_ungrouped')
  expect(control.blueprints.listBlueprints().blueprints.map((b) => b.blueprintId)).toContain(
    blueprint.blueprintId
  )
  // Moving an existing blueprint back to ungrouped also succeeds
  const moved = data(
    control.blueprints.updateBlueprint({
      blueprintId: blueprint.blueprintId,
      expectedRevision: blueprint.revision,
      definition: { ...ungroupedDef, name: 'Renamed Ungrouped' }
    })
  )
  expect(moved.blueprint.name).toBe('Renamed Ungrouped')
})

it('auto-adapts persisted builtin codex blueprints when codex is missing and intercepts uninstalled user CLIs cleanly', async () => {
  const { db, adapters, engine } = await harness()
  const fakeRadar = {
    getCachedClis: () => [
      {
        id: 'codex',
        name: 'OpenAI Codex CLI',
        primary: true,
        installed: false,
        online: false,
        status: 'offline' as const,
        command: null,
        executable: null,
        version: null,
        authDetail: null,
        capabilitiesSource: 'declared_profile' as const,
        capabilities: {
          nonInteractive: true,
          streamingJson: true,
          readonlySupported: true,
          interruptVerified: false
        },
        adapterRegistered: true,
        latencyMs: 1,
        availableModels: [],
        defaultModel: 'gpt-6.1-sol',
        supportedEfforts: ['medium' as const, 'high' as const]
      },
      {
        id: 'agy',
        name: 'Antigravity CLI',
        primary: true,
        installed: true,
        online: true,
        status: 'online' as const,
        command: 'agy',
        executable: 'D:\\soft\\AgyCli\\bin\\agy.exe',
        version: '1.0.0',
        authDetail: 'Authenticated',
        capabilitiesSource: 'live_verified' as const,
        capabilities: {
          nonInteractive: true,
          streamingJson: true,
          readonlySupported: true,
          interruptVerified: false
        },
        adapterRegistered: true,
        latencyMs: 1,
        availableModels: [{ id: 'Gemini 4 Neon', label: 'Gemini 4 Neon' }],
        defaultModel: 'Gemini 4 Neon',
        supportedEfforts: ['medium' as const, 'high' as const]
      }
    ],
    listClis: async () => ({
      schemaVersion: '1.1.0',
      detectedAt: new Date().toISOString(),
      cached: false,
      platform: process.platform,
      clis: fakeRadar.getCachedClis()
    })
  }
  const controlWithRadar = new WorkflowControlService(
    engine,
    fakeRadar as unknown as ConstructorParameters<typeof WorkflowControlService>[1]
  )
  // Simulate an old SQLite row still containing codex + legacy title
  const rawDev = db.blueprints.getBlueprint('blueprint_development')!
  expect(rawDev.stages[0]!.nodes[0]!.nodeKind === 'ai' && rawDev.stages[0]!.nodes[0]!.cliId).toBe(
    'codex'
  )

  const resolved = await controlWithRadar.blueprints.listBlueprintsResolved()
  const adaptedDev = resolved.blueprints.find((b) => b.blueprintId === 'blueprint_development')!
  const firstNode = adaptedDev.stages[0]!.nodes[0]!
  expect(firstNode.nodeKind === 'ai' && firstNode.cliId).toBe('agy')
  expect(firstNode.nodeKind === 'ai' && firstNode.model).toBe('Gemini 4 Neon')

  // User-created blueprint pointing to uninstalled codex is intercepted before spawn with plain-Chinese message
  const customWithCodex = data(
    controlWithRadar.blueprints.createBlueprint({
      groupId: 'group_development',
      name: 'User Codex Flow',
      description: '',
      sortOrder: 5,
      inputs: [{ key: 'goal', label: 'Goal', kind: 'textarea', required: true }],
      stages: [
        {
          stageId: 'stage_1',
          title: '实现',
          nodes: [
            {
              nodeId: 'n1',
              title: '写代码',
              nodeKind: 'ai',
              cliId: 'codex',
              model: 'gpt-6.1-sol',
              effort: 'medium',
              prompt: '{{input.goal}}',
              readonly: false
            }
          ]
        }
      ]
    })
  )
  const blockedRun = await controlWithRadar.blueprints.runBlueprint({
    blueprintId: customWithCodex.blueprint.blueprintId,
    inputs: { goal: 'test' },
    idempotencyKey: 'cli-missing-check'
  })
  expect(blockedRun.ok).toBe(false)
  if (!blockedRun.ok) {
    expect(blockedRun.code).toBe('CLI_UNAVAILABLE')
    expect(blockedRun.message).toContain('本机未安装')
    expect(blockedRun.message).not.toContain('ENOENT')
  }

  // Error copy translator converts raw Windows spawn ENOENT into plain Chinese without clobbering shell/test logs
  const translated = formatFriendlyWorkflowError(
    'CLI exited with code null: spawn C:\\Windows\\System32\\codex ENOENT',
    'codex'
  )
  expect(translated.isCliMissing).toBe(true)
  expect(translated.message).toContain('本机未安装 Codex 工具')
  expect(translated.message).not.toContain('ENOENT')
  const shellTestLog = formatFriendlyWorkflowError(
    'FAIL foo.test.ts: ENOENT: no such file or directory, open /tmp/a.txt',
    'shell'
  )
  expect(shellTestLog.isCliMissing).toBe(false)
  expect(shellTestLog.message).toContain('FAIL foo.test.ts')
  const proseMention = formatFriendlyWorkflowError(
    'Review passed: fixed ENOENT handling in file reader.',
    'agy'
  )
  expect(proseMention.isCliMissing).toBe(false)
  expect(proseMention.message).toContain('Review passed')
  expect(adapters.resolve('agy', null)).not.toBeNull()
})

it('deletes builtin blueprints without resurrecting them and keeps edited builtins', async () => {
  const { db, control } = await harness()
  const builtinsBefore = control.blueprints.listBlueprints().blueprints.filter((b) => b.isBuiltin)
  expect(builtinsBefore.length).toBeGreaterThanOrEqual(2)
  const targetBuiltin = builtinsBefore[0]!
  expect(data(await control.blueprints.deleteBlueprint(targetBuiltin.blueprintId)).deleted).toBe(
    true
  )
  expect(db.blueprints.getBlueprint(targetBuiltin.blueprintId)).toBeNull()

  const editedBuiltin = builtinsBefore[1]!
  const edited = data(
    control.blueprints.updateBlueprint({
      blueprintId: editedBuiltin.blueprintId,
      expectedRevision: editedBuiltin.revision,
      definition: {
        groupId: editedBuiltin.groupId,
        name: '用户自定义改名内置流',
        description: editedBuiltin.description,
        sortOrder: editedBuiltin.sortOrder,
        inputs: editedBuiltin.inputs,
        stages: editedBuiltin.stages
      }
    })
  )
  const custom = data(control.blueprints.createBlueprint(definition()))
  db.blueprints.seed()
  expect(db.blueprints.getBlueprint(targetBuiltin.blueprintId)).toBeNull()
  expect(db.blueprints.getBlueprint(edited.blueprint.blueprintId)?.name).toBe(
    '用户自定义改名内置流'
  )
  expect(db.blueprints.getBlueprint(custom.blueprint.blueprintId)?.name).toBe('Phase6a example')

  const restored = control.blueprints.restoreBuiltinBlueprints().blueprints
  expect(restored.some((blueprint) => blueprint.blueprintId === targetBuiltin.blueprintId)).toBe(
    true
  )
  expect(db.blueprints.getBlueprint(edited.blueprint.blueprintId)?.name).toBe(
    '用户自定义改名内置流'
  )
  expect(db.blueprints.getBlueprint(custom.blueprint.blueprintId)?.name).toBe('Phase6a example')
})

function insertBlueprintRun(
  db: WorkflowDb,
  runId: string,
  blueprintId: string,
  state: 'Running' | 'Completed'
): void {
  db.rawDb()
    .prepare(
      `INSERT INTO workflow_runs (
        run_id, session_id, title, mode, repo_path, base_ref, base_commit_sha,
        concurrency_limit, state, spec_json, created_at, updated_at, blueprint_id
      ) VALUES (?, ?, 'live', 'dag_workflow', '', '', '', 1, ?, '{}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ?)`
    )
    .run(runId, `sess_${runId}`, state, blueprintId)
}

it('deletes empty default groups without resurrecting them and rebuilds groups when builtins are restored', async () => {
  const { root, db, control } = await harness()
  const custom = data(control.blueprints.createGroup({ name: '临时分组' }))
  const live = data(
    control.blueprints.createBlueprint({
      ...definition(),
      groupId: custom.group.groupId,
      name: 'live mode'
    })
  )
  insertBlueprintRun(db, 'run_grouplive01', live.blueprint.blueprintId, 'Running')
  expect(control.blueprints.deleteGroup(custom.group.groupId)).toMatchObject({
    ok: false,
    code: 'INVALID_STATE_TRANSITION',
    message: '存在运行中任务，请先停止'
  })
  db.rawDb()
    .prepare(`UPDATE workflow_runs SET state = 'Completed' WHERE run_id = ?`)
    .run('run_grouplive01')
  expect(control.blueprints.deleteGroup(custom.group.groupId).ok).toBe(false)
  expect(data(await control.blueprints.deleteBlueprint(live.blueprint.blueprintId)).deleted).toBe(
    true
  )
  expect(data(control.blueprints.deleteGroup(custom.group.groupId)).deleted).toBe(true)

  const hidden = control.blueprints
    .listBlueprints()
    .blueprints.find((blueprint) => blueprint.blueprintId === 'blueprint_development')
  expect(hidden?.groupId).toBe('group_development')
  for (const blueprint of control.blueprints
    .listBlueprints()
    .blueprints.filter((item) => item.isBuiltin)) {
    expect(data(await control.blueprints.deleteBlueprint(blueprint.blueprintId)).deleted).toBe(true)
  }
  db.blueprints.putBlueprint(hidden!)
  insertBlueprintRun(db, 'run_hiddendev01', 'blueprint_development', 'Running')
  expect(
    control.blueprints
      .listBlueprints()
      .blueprints.some((item) => item.blueprintId === 'blueprint_development')
  ).toBe(false)

  expect(data(control.blueprints.deleteGroup('group_development')).deleted).toBe(true)
  expect(data(control.blueprints.deleteGroup('group_content')).deleted).toBe(true)
  expect(db.blueprints.getBlueprint('blueprint_development')).toBeNull()
  expect(db.blueprints.getGroup('group_development')).toBeNull()
  expect(db.blueprints.getGroup('group_content')).toBeNull()

  db.close()
  const reopened = new WorkflowDb(join(root, 'workflow.sqlite'))
  try {
    expect(reopened.blueprints.getGroup('group_development')).toBeNull()
    expect(reopened.blueprints.getGroup('group_content')).toBeNull()
    expect(reopened.blueprints.listBlueprints().some((item) => item.isBuiltin)).toBe(false)
    const sandbox = new NodeSandboxManager({
      db: reopened,
      worktreeRoot: join(root, 'wt-reopen'),
      runDataRoot: join(root, 'runs-reopen')
    })
    const restored = new WorkflowControlService(
      new WorkflowEngine(reopened, sandbox, new CliAdapterRegistry())
    ).blueprints.restoreBuiltinBlueprints().blueprints
    expect(reopened.blueprints.getGroup('group_development')).toMatchObject({
      name: '研发与审计',
      isBuiltin: true
    })
    expect(reopened.blueprints.getGroup('group_content')).toMatchObject({
      name: '内容与脚本',
      isBuiltin: true
    })
    expect(restored.map((item) => item.blueprintId)).toEqual(
      expect.arrayContaining(['blueprint_development', 'blueprint_assessment', 'blueprint_content'])
    )
  } finally {
    reopened.close()
  }
})

it('translates solo trust, setup, and bare Internal errors without leaking protocol text', () => {
  const internal = formatFriendlyWorkflowError('Internal error', 'cursor')
  expect(internal.message).toContain('内部出错')
  expect(internal.message).not.toMatch(/\binternal\b/i)
  expect(
    formatFriendlyWorkflowError('Workspace Trust Required: D:\\scratch is not trusted', 'cursor')
      .message
  ).toContain('信任')
  expect(formatFriendlyWorkflowError('still being set up', 'cursor').message).toContain(
    '账号还在初始化'
  )
  expect(
    formatFriendlyWorkflowError('ActionRequiredError: Your account is still being set up', 'cursor')
      .message
  ).toContain('账号')
  expect(publicSoloErrorDetail('session_id=abc-123 raw')).toBe('session_id=已省略 raw')
  expect(publicSoloErrorDetail('{"jsonrpc":"2.0","error":{"code":-32603}}')).toBe(
    '原始协议数据已省略'
  )
})
