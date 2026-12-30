import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type {
  BlueprintNode,
  WorkflowBlueprintDefinition
} from '#shared/workflow/workflow-phase6a-types'
import type { WorkflowMutationResult } from '#shared/workflow/workflow-types'
import { CliAdapterRegistry } from '../../adapters/cli-adapter-registry'
import type { CliAdapterRunRequest } from '../../adapters/cli-adapter-types'
import { WorkflowDb } from '../../db/workflow-db'
import { NodeSandboxManager } from '../../sandbox/node-sandbox-manager'
import { BLUEPRINT_DELETE_BUSY_MESSAGE } from '../../blueprint/blueprint-removal'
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

async function harness() {
  const parent = join(process.cwd(), 'out', 'blueprint-removal-tests')
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(join(parent, 'run-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const dbPath = join(root, 'workflow.sqlite')
  const db = new WorkflowDb(dbPath)
  const sandbox = new NodeSandboxManager({
    db,
    worktreeRoot: join(root, 'wt'),
    runDataRoot: join(root, 'runs')
  })
  const adapters = new CliAdapterRegistry()
  adapters.registerCustomAdapter('phase6a_ai', {
    supportsReadonly: true,
    supportsStructuredStream: false,
    buildCommand(_req: CliAdapterRunRequest) {
      return { command: process.execPath, args: ['-e', 'console.log("implementation complete")'] }
    }
  })
  const engine = new WorkflowEngine(db, sandbox, adapters)
  const control = new WorkflowControlService(engine)
  cleanups.push(async () => {
    if (!db.isOpen()) {
      return
    }
    for (const run of db.listRuns()) {
      await control.cancelRun({ runId: run.runId, idempotencyKey: `cleanup-${run.runId}` })
    }
    db.close()
  })
  return { dbPath, db, control }
}

const ai = (): BlueprintNode => ({
  nodeId: 'implement',
  title: 'implement',
  nodeKind: 'ai',
  cliId: 'custom',
  customCommandRef: 'phase6a_ai',
  model: 'test',
  effort: 'high',
  readonly: false,
  prompt: 'implement {{input.goal}}'
})

const gate = (): BlueprintNode => ({
  nodeId: 'approve_gate',
  title: 'Approve',
  nodeKind: 'human_gate',
  rejectPolicy: { targetNodeId: 'implement', maxLoops: 2 }
})

function definition(): WorkflowBlueprintDefinition {
  return {
    groupId: 'group_development',
    name: 'Removal example',
    description: '',
    sortOrder: 0,
    inputs: [{ key: 'goal', label: 'Goal', kind: 'textarea', required: true }],
    stages: [
      { stageId: 'stage_implementation', title: 'Implement', nodes: [ai()] },
      { stageId: 'stage_review', title: 'Review', nodes: [gate()] }
    ]
  }
}

async function waitForGate(control: WorkflowControlService, runId: string) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const snapshot = control.readSnapshot(runId)
    if (snapshot?.nodes.some((node) => node.status === 'WaitingApproval')) {
      return snapshot
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`Gate did not open: ${JSON.stringify(control.readSnapshot(runId)?.run.state)}`)
}

async function start(control: WorkflowControlService) {
  const { blueprint } = data(control.blueprints.createBlueprint(definition()))
  const result = data(
    await control.blueprints.runBlueprint({
      blueprintId: blueprint.blueprintId,
      inputs: { goal: 'Goal value' },
      idempotencyKey: `start-${blueprint.blueprintId}`
    })
  )
  const runId = result.snapshot.run.runId
  await waitForGate(control, runId)
  return { runId, blueprint }
}

it('deletes waiting-gate and waiting-input sessions with their blueprint, and blocks a live run', async () => {
  const { db, control } = await harness()
  const waitingGate = await start(control)
  expect(
    data(await control.deleteRun({ runId: waitingGate.runId, includeThread: false })).deletedRunIds
  ).toContain(waitingGate.runId)
  expect(db.getRun(waitingGate.runId)).toBeNull()
  db.blueprints.seed()
  expect(db.getRun(waitingGate.runId)).toBeNull()
  expect(db.blueprints.getBlueprint(waitingGate.blueprint.blueprintId)).not.toBeNull()

  const waitingInput = await start(control)
  const inputNode = db.listNodes(waitingInput.runId).find((node) => node.nodeId === 'approve_gate')!
  inputNode.pendingRunIntent = 'queued_start'
  db.upsertNode(inputNode, new Date().toISOString())
  db.updateRunState(waitingInput.runId, 'WaitingUserReply', new Date().toISOString())
  expect(
    data(await control.deleteRun({ runId: waitingInput.runId, includeThread: true })).deletedRunIds
  ).toContain(waitingInput.runId)
  expect(db.getRun(waitingInput.runId)).toBeNull()

  const live = await start(control)
  const liveNode = db.listNodes(live.runId).find((node) => node.nodeId === 'implement')!
  liveNode.status = 'Running'
  db.upsertNode(liveNode, new Date().toISOString())
  const blocked = await control.blueprints.deleteBlueprint(live.blueprint.blueprintId)
  expect(blocked).toMatchObject({
    ok: false,
    code: 'INVALID_STATE_TRANSITION',
    message: BLUEPRINT_DELETE_BUSY_MESSAGE
  })
  expect(db.getRun(live.runId)).not.toBeNull()
  expect(db.blueprints.getBlueprint(live.blueprint.blueprintId)).not.toBeNull()

  liveNode.status = 'Done'
  db.upsertNode(liveNode, new Date().toISOString())
  expect(data(await control.blueprints.deleteBlueprint(live.blueprint.blueprintId)).deleted).toBe(
    true
  )
  expect(db.getRun(live.runId)).toBeNull()
  db.blueprints.seed()
  expect(db.blueprints.getBlueprint(live.blueprint.blueprintId)).toBeNull()
  expect(db.getRun(live.runId)).toBeNull()
})

it('keeps an approved gate completed on reopen and does not report success when the gate is still waiting', async () => {
  const { dbPath, db, control } = await harness()
  const { runId } = await start(control)
  const missed = await control.blueprints.decideGate({
    runId,
    nodeId: 'missing_gate',
    decision: 'approve',
    idempotencyKey: 'missing-gate'
  })
  expect(missed.ok).toBe(false)
  expect(
    control.readSnapshot(runId)?.nodes.find((node) => node.nodeId === 'approve_gate')?.status
  ).toBe('WaitingApproval')
  expect(control.readSnapshot(runId)?.run.state).not.toBe('Completed')

  expect(
    (
      await control.blueprints.decideGate({
        runId,
        nodeId: 'approve_gate',
        decision: 'approve',
        idempotencyKey: 'approve-gate'
      })
    ).ok
  ).toBe(true)
  const deadline = Date.now() + 15000
  while (Date.now() < deadline && control.readSnapshot(runId)?.run.state !== 'Completed') {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  expect(control.readSnapshot(runId)?.run.state).toBe('Completed')
  expect(
    control.readSnapshot(runId)?.nodes.find((node) => node.nodeId === 'approve_gate')?.status
  ).toBe('Done')
  db.close()
  const reopened = new WorkflowDb(dbPath)
  expect(reopened.getRun(runId)?.state).toBe('Completed')
  expect(reopened.listNodes(runId).find((node) => node.nodeId === 'approve_gate')?.status).toBe(
    'Done'
  )
  reopened.close()
})
