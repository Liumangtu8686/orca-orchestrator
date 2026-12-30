import { parseReviewVerdict } from '#shared/workflow/session-model'
import { formatFriendlyWorkflowError } from '#shared/workflow/workflow-error-copy'
import type { BlueprintRuntimeState } from '#shared/workflow/workflow-phase6a-types'
import { cleanStructuredStreamText } from '#shared/workflow/workflow-output-sanitizer'
import type {
  ArtifactManifest,
  NodeRuntimeRecord,
  WorkflowEventRecord,
  WorkflowRunRecord
} from '#shared/workflow/workflow-types'
import { generateLowercaseId } from '#shared/workflow/workflow-validation'
import type { CliExecutionExitResult } from '../adapters/cli-adapter-types'
import type { WorkflowEngine } from '../engine/workflow-engine'
import { suspendForNeedsInput } from '../session/session-lifecycle'
import { requestBlueprintReject, saveBlueprintState } from './blueprint-scheduler'

export function recordBlueprintExit(
  engine: WorkflowEngine,
  run: WorkflowRunRecord,
  node: NodeRuntimeRecord,
  exit: CliExecutionExitResult,
  collected: { manifest: ArtifactManifest } | null,
  now: string,
  events: WorkflowEventRecord[]
): boolean {
  const state = run.blueprintState
  if (!state) {
    return false
  }
  const failed = exit.exitCode !== 0 || exit.timedOut || exit.authBlocked || exit.cancelled
  const nodeSpec = state.blueprint.stages
    .flatMap((stage) => stage.nodes)
    .find((spec) => spec.nodeId === node.nodeId)
  const rawSummary = cleanStructuredStreamText(exit.assistantSummary || exit.rawStderrTail).slice(
    0,
    32768
  )
  const summary =
    failed && nodeSpec?.nodeKind === 'ai'
      ? formatFriendlyWorkflowError(rawSummary, nodeSpec.cliId).message
      : rawSummary
  let manifest = collected?.manifest
  if (!manifest) {
    manifest = {
      manifestId: generateLowercaseId('mf'),
      runId: run.runId,
      nodeId: node.nodeId,
      attemptSeq: node.attemptSeq,
      baseCommitSha: run.baseCommitSha,
      summary,
      changedFiles: [],
      patchFilePath: null,
      patchTruncated: false,
      patchBytes: 0,
      artifacts: [],
      superseded: false,
      createdAt: now
    }
    engine.db.saveManifest(manifest)
    node.currentManifestId = manifest.manifestId
  }
  state.attempts.push({
    artifacts: manifest.artifacts,
    nodeId: node.nodeId,
    attemptSeq: node.attemptSeq,
    manifestId: manifest.manifestId,
    summary,
    durationMs: exit.usage.durationMs,
    inputTokens: exit.usage.inputTokens,
    outputTokens: exit.usage.outputTokens,
    createdAt: now
  })
  engine.db.blueprints.saveState(run.runId, state, now)
  if (exit.exitProof === 'unproven') {
    state.transitioning = true
    state.circuitBreaker = {
      nodeId: node.nodeId,
      reason: 'Process teardown could not be verified; cancel this run before retrying.',
      createdAt: now
    }
    node.status = 'WaitingApproval'
    node.pendingRunIntent = 'none'
    engine.recordStatusTransition(node, 'Running', 'blueprint_unverified_exit', now, events)
    saveBlueprintState(engine, run.runId, state, now, events)
    return true
  }
  const parsed =
    nodeSpec?.nodeKind === 'ai'
      ? parseReviewVerdict((exit.fullAssistantText ?? exit.assistantSummary ?? '').trim())
      : null
  if (!failed && parsed?.kind === 'NEEDS_INPUT') {
    engine.db.saveManifest(manifest)
    node.currentManifestId = manifest.manifestId
    suspendForNeedsInput(engine, run, node, nodeSpec, parsed.detail || summary, now, events)
    return true
  }
  const reason = failed
    ? exit.authMessage || summary || `Execution failed: ${exit.exitCode}`
    : parsed?.kind === 'REJECT'
      ? parsed.detail || 'Node rejected'
      : undefined
  if (!reason || !requestBlueprintReject(engine, run, node, reason, now, events)) {
    return false
  }
  engine.db.saveManifest(manifest)
  node.currentManifestId = manifest.manifestId
  engine.db.upsertNode(node, now)
  return true
}

const rejecting = new WeakMap<WorkflowEngine, Set<string>>()

export async function finishBlueprintRejection(
  engine: WorkflowEngine,
  runId: string,
  sourceNodeId?: string
): Promise<void> {
  const current = engine.db.getRun(runId)?.blueprintState
  if (!current || (!current.pendingReject && !current.circuitBreaker)) {
    return
  }
  let busy = rejecting.get(engine)
  if (!busy) {
    busy = new Set()
    rejecting.set(engine, busy)
  }
  if (busy.has(runId)) {
    return
  }
  busy.add(runId)
  try {
    const plan = await freezeRejection(engine, runId)
    if (!plan) {
      return
    }
    const proofs = await Promise.all(
      plan.active.map(async (entry) => {
        entry.interruptMode = 'retry'
        const proof = await entry.handle.terminate('retry').catch(() => 'unproven' as const)
        if (proof !== 'unproven') {
          await entry.settled
        }
        return proof
      })
    )
    if (!proofs.includes('unproven')) {
      await engine.waitForNodeLaunches(runId, sourceNodeId)
    }
    const events: WorkflowEventRecord[] = []
    await engine.withRunLock(runId, () =>
      engine.db.transaction(() => {
        const run = engine.db.getRun(runId)
        const state = run?.blueprintState
        if (!run || !state || run.state === 'Cancelled') {
          return
        }
        const now = new Date().toISOString()
        if (
          proofs.includes('unproven') ||
          state.circuitBreaker?.reason.startsWith('Process teardown')
        ) {
          state.circuitBreaker = {
            nodeId: state.pendingReject?.fromNodeId ?? state.circuitBreaker!.nodeId,
            reason: 'Process teardown could not be verified; cancel this run before retrying.',
            createdAt: now
          }
          const node = engine.db.getNode(runId, state.circuitBreaker.nodeId)!
          const previous = node.status
          node.status = 'WaitingApproval'
          node.pendingRunIntent = 'none'
          node.lastError = {
            code: 'PROCESS_TEARDOWN_TIMEOUT',
            message: state.circuitBreaker.reason,
            recoverable: false
          }
          engine.recordStatusTransition(
            node,
            previous,
            'blueprint_teardown_unverified',
            now,
            events
          )
          state.pendingReject = null
        } else if (state.pendingReject) {
          resetRejectedStages(engine, runId, state, now, events)
        }
        state.transitioning = false
        saveBlueprintState(engine, runId, state, now, events)
      })
    )
    engine.broadcastEvents(events)
  } finally {
    busy.delete(runId)
  }
  await engine.pumpScheduler(runId)
}

async function freezeRejection(engine: WorkflowEngine, runId: string) {
  const events: WorkflowEventRecord[] = []
  const plan = await engine.withRunLock(runId, () =>
    engine.db.transaction(() => {
      const run = engine.db.getRun(runId)
      const state = run?.blueprintState
      if (
        !run ||
        !state ||
        (!state.pendingReject && !state.circuitBreaker) ||
        run.state === 'Cancelled'
      ) {
        return null
      }
      const active = engine.db.listNodes(runId).flatMap((node) => {
        const entry = engine.getActiveExecution(runId, node.nodeId)
        if (node.status !== 'Running' && !entry) {
          return []
        }
        const prev = node.status
        node.activeExecutionId = null
        node.status = 'Idle'
        node.pendingRunIntent = 'none'
        engine.recordStatusTransition(
          node,
          prev,
          'blueprint_sibling_revoked',
          new Date().toISOString(),
          events
        )
        return entry ? [entry] : []
      })
      return { active }
    })
  )
  engine.broadcastEvents(events)
  return plan
}

function resetRejectedStages(
  engine: WorkflowEngine,
  runId: string,
  state: BlueprintRuntimeState,
  now: string,
  events: WorkflowEventRecord[]
): void {
  const rejection = state.pendingReject!
  const targetStage = state.blueprint.stages.findIndex((stage) =>
    stage.nodes.some((node) => node.nodeId === rejection.toNodeId)
  )
  const resetIds = new Set(
    state.blueprint.stages
      .slice(targetStage)
      .flatMap((stage) => stage.nodes.map((node) => node.nodeId))
  )
  for (const node of engine.db.listNodes(runId)) {
    if (!resetIds.has(node.nodeId)) {
      continue
    }
    if (node.currentManifestId) {
      engine.db.markManifestSuperseded(node.currentManifestId)
    }
    const prev = node.status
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
    engine.recordStatusTransition(node, prev, 'blueprint_rework_reset', now, events)
  }
  state.stageIndex = targetStage
  state.generation++
  state.rejectReasons[rejection.toNodeId] = rejection.reason
  state.pendingReject = null
}
