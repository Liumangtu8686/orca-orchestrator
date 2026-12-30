import type {
  BlueprintNode,
  BlueprintRuntimeState,
  WorkflowBlueprintRunParams
} from '#shared/workflow/workflow-phase6a-types'
import {
  assembleRollingContext,
  deriveSessionPhase,
  primaryInstruction,
  renderRollingContext,
  sessionAcceptsNextTurn,
  type RollingTurnMemory
} from '#shared/workflow/session-model'
import type {
  NodeRuntimeRecord,
  WorkflowEventRecord,
  WorkflowMutationResult,
  WorkflowRunRecord
} from '#shared/workflow/workflow-types'
import { generateLowercaseId } from '#shared/workflow/workflow-validation'
import type { WorkflowEngine } from '../engine/workflow-engine'
import { failMutation } from '../engine/workflow-interventions'
import {
  inheritBoardFromPreviousRoundInTx,
  syncBoardMarkdownFile
} from '../engine/workflow-run-board'
import { captureLightSnapshot } from '../sandbox/directory-snapshot'
import {
  instantiateBlueprintRun,
  type BlueprintSessionLink
} from '../blueprint/blueprint-instantiation'

function saveState(
  engine: WorkflowEngine,
  runId: string,
  state: BlueprintRuntimeState,
  now: string,
  events: WorkflowEventRecord[]
): void {
  engine.db.blueprints.saveState(runId, state, now)
  events.push(
    engine.db.appendEvent(runId, 'blueprint.state_changed', { blueprintState: state }, now)
  )
}

function writeDecision(
  engine: WorkflowEngine,
  runId: string,
  label: string,
  content: string,
  now: string
): void {
  const text = content.trim()
  if (!text) {
    return
  }
  engine.db.insertBoardEntry({
    id: generateLowercaseId('brd'),
    runId,
    kind: 'decision',
    authorNodeId: null,
    authorLabel: label,
    content: text.slice(0, 8192),
    artifactPath: null,
    artifactMime: null,
    pinned: true,
    createdAt: now
  })
}

export function suspendForNeedsInput(
  engine: WorkflowEngine,
  run: WorkflowRunRecord,
  node: NodeRuntimeRecord,
  spec: BlueprintNode | undefined,
  question: string,
  now: string,
  events: WorkflowEventRecord[]
): void {
  const state = run.blueprintState
  if (!state) {
    return
  }
  const previous = node.status
  const targetNodeId = spec?.rejectPolicy?.targetNodeId ?? node.nodeId
  state.pendingInput = {
    nodeId: node.nodeId,
    targetNodeId,
    question: question.trim() || '请补充继续执行所需的关键信息。',
    createdAt: now
  }
  state.sessionHold = null
  state.transitioning = false
  node.status = 'Paused'
  node.approvalPhase = null
  node.pendingRunIntent = 'none'
  node.finishedAt = null
  engine.recordStatusTransition(node, previous, 'blueprint_needs_input', now, events)
  saveState(engine, run.runId, state, now, events)
}

export function sealComplianceBlock(
  engine: WorkflowEngine,
  run: WorkflowRunRecord,
  node: NodeRuntimeRecord,
  reason: string,
  maxLoops: number,
  now: string,
  events: WorkflowEventRecord[]
): void {
  const state = run.blueprintState
  if (!state) {
    return
  }
  const previous = node.status
  const cleaned = reason.trim() || 'Node rejected'
  state.transitioning = false
  state.pendingReject = null
  state.pendingInput = null
  state.sessionHold = 'blocked'
  state.blockedIntent = primaryInstruction(state.inputs) || cleaned
  state.circuitBreaker = {
    nodeId: node.nodeId,
    reason: `Reject limit (${maxLoops}) reached: ${cleaned}`,
    createdAt: now
  }
  node.status = 'Error'
  node.approvalPhase = null
  node.pendingRunIntent = 'none'
  node.finishedAt = now
  node.lastError = {
    code: 'INVALID_STATE_TRANSITION',
    message: state.circuitBreaker.reason,
    recoverable: false
  }
  engine.recordStatusTransition(node, previous, 'blueprint_compliance_blocked', now, events)
  saveState(engine, run.runId, state, now, events)
}

function reopenFromNode(
  engine: WorkflowEngine,
  runId: string,
  state: BlueprintRuntimeState,
  targetNodeId: string,
  now: string,
  events: WorkflowEventRecord[]
): void {
  const targetStage = state.blueprint.stages.findIndex((stage) =>
    stage.nodes.some((node) => node.nodeId === targetNodeId)
  )
  const stageIndex = Math.max(targetStage, 0)
  const resetIds = new Set(
    state.blueprint.stages
      .slice(stageIndex)
      .flatMap((stage) => stage.nodes.map((node) => node.nodeId))
  )
  for (const node of engine.db.listNodes(runId)) {
    if (!resetIds.has(node.nodeId)) {
      continue
    }
    if (node.currentManifestId) {
      engine.db.markManifestSuperseded(node.currentManifestId)
    }
    const previous = node.status
    Object.assign(node, {
      status: 'Idle',
      activeExecutionId: null,
      pendingRunIntent: 'none',
      approvalPhase: null,
      currentManifestId: null,
      pendingApprovalManifestId: null,
      worktreePath: null,
      worktreeBranch: null,
      consumedInputs: [],
      promptOverride: null,
      nativeSessionId: null,
      lastError: null,
      finishedAt: null
    })
    engine.recordStatusTransition(node, previous, 'blueprint_input_reopen', now, events)
  }
  state.stageIndex = stageIndex
  state.generation += 1
  state.pendingInput = null
  state.sessionHold = null
  state.transitioning = false
  state.pendingReject = null
}

export async function resumeSessionInput(
  engine: WorkflowEngine,
  runId: string,
  message: string
): Promise<WorkflowMutationResult<{ runId: string }>> {
  const text = message.trim()
  if (!text) {
    return failMutation('SCHEMA_VALIDATION_FAILED', 'Reply is empty')
  }
  const events: WorkflowEventRecord[] = []
  const result = await engine.withRunLock(runId, () =>
    engine.db.transaction((): WorkflowMutationResult<{ runId: string }> => {
      const run = engine.db.getRun(runId)
      const state = run?.blueprintState
      const pending = state?.pendingInput
      if (!run || !state || !pending) {
        return failMutation('INVALID_STATE_TRANSITION', 'Session is not waiting for input')
      }
      if (run.state === 'Cancelled') {
        return failMutation('INVALID_STATE_TRANSITION', 'Session is cancelled')
      }
      const now = new Date().toISOString()
      writeDecision(engine, runId, '用户补充', text, now)
      state.rejectReasons[pending.targetNodeId] = `用户补充：${text}`
      reopenFromNode(engine, runId, state, pending.targetNodeId, now, events)
      saveState(engine, runId, state, now, events)
      engine.updateRunLifecycleInTx({ ...run, blueprintState: state }, now, events)
      return { ok: true, data: { runId } }
    })
  )
  engine.broadcastEvents(events)
  if (result.ok) {
    await syncBoardMarkdownFile(engine.db, engine.sandbox.getRunDataRoot(), runId).catch(() => {})
    await engine.pumpScheduler(runId)
  }
  return result
}

function turnMemory(engine: WorkflowEngine, run: WorkflowRunRecord): RollingTurnMemory {
  const decisions = engine.db
    .listBoardEntries(run.runId)
    .filter((entry) => entry.pinned && (entry.kind === 'decision' || entry.kind === 'contract'))
    .map((entry) => entry.content.trim())
    .filter((content) => content.length > 0)
  return {
    roundIndex: run.roundIndex,
    decisions,
    constraints: run.spec.globalConstraints ?? [],
    blockedIntent: run.blueprintState?.blockedIntent ?? null
  }
}

async function artifactNames(targetDir: string | null): Promise<string[]> {
  if (!targetDir) {
    return []
  }
  const snapshot = await captureLightSnapshot(targetDir).catch(() => null)
  return snapshot ? Object.keys(snapshot).sort() : []
}

export async function openNextSessionTurn(
  engine: WorkflowEngine,
  blueprint: Parameters<typeof instantiateBlueprintRun>[1],
  params: WorkflowBlueprintRunParams
): Promise<WorkflowMutationResult<{ runId: string }>> {
  const sourceId = params.continueFromRunId
  if (!sourceId) {
    return failMutation('SCHEMA_VALIDATION_FAILED', 'Missing session to continue')
  }
  const source = engine.db.getRun(sourceId)
  if (!source?.blueprintState) {
    return failMutation('RUN_NOT_FOUND', 'Session turn not found')
  }
  const gateWaiting = engine.db
    .listNodes(source.runId)
    .some((node) => node.status === 'WaitingApproval' && node.approvalPhase === null)
  const phase = deriveSessionPhase({
    state: source.state,
    waitingUserReply: Boolean(source.blueprintState.pendingInput),
    waitingGateCount: gateWaiting ? 1 : 0
  })
  if (!sessionAcceptsNextTurn(phase)) {
    return failMutation('INVALID_STATE_TRANSITION', 'Session cannot open a new turn in this state')
  }
  const threadId = source.threadId || source.runId
  const turns = engine.db.listRunsByThread(threadId)
  const latestRound = turns.reduce((max, run) => Math.max(max, run.roundIndex), 0)
  if (source.roundIndex < latestRound) {
    return failMutation('INVALID_STATE_TRANSITION', 'Only the latest turn can open the next turn')
  }
  const instruction = primaryInstruction(params.inputs)
  if (!instruction) {
    return failMutation('SCHEMA_VALIDATION_FAILED', 'Next turn instruction is empty')
  }
  const artifacts = await artifactNames(source.repoPath)
  const context = assembleRollingContext({
    instruction,
    artifacts,
    turns: (turns.length > 0 ? turns : [source]).map((run) => turnMemory(engine, run))
  })
  const rendered = renderRollingContext(context)
  const link: BlueprintSessionLink = {
    threadId,
    roundIndex: latestRound + 1,
    sessionId: source.sessionId,
    rollingContext: rendered
  }
  let runId: string
  try {
    runId = await instantiateBlueprintRun(engine, blueprint, params, link)
  } catch (error) {
    return failMutation('SCHEMA_VALIDATION_FAILED', String(error))
  }
  const now = new Date().toISOString()
  engine.db.transaction(() => {
    inheritBoardFromPreviousRoundInTx({
      db: engine.db,
      prevRun: source,
      newRunId: runId,
      now
    })
    if (context.omittedIntent) {
      for (const entry of engine.db.listBoardEntries(runId)) {
        if (entry.content.includes(context.omittedIntent!)) {
          engine.db.deleteBoardEntry(runId, entry.id)
        }
      }
    }
  })
  await syncBoardMarkdownFile(engine.db, engine.sandbox.getRunDataRoot(), runId).catch(() => {})
  return { ok: true, data: { runId } }
}
