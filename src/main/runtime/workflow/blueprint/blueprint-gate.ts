import { cleanStructuredStreamText } from '#shared/workflow/workflow-output-sanitizer'
import type {
  WorkflowGateDecideParams,
  WorkflowGateDecideResult
} from '#shared/workflow/workflow-phase6a-types'
import type {
  WorkflowEventRecord,
  WorkflowMutationResult,
  WorkflowRunRecord,
  NodeRuntimeRecord
} from '#shared/workflow/workflow-types'
import { generateLowercaseId } from '#shared/workflow/workflow-validation'
import { syncBoardMarkdownFile } from '../engine/workflow-run-board'
import type { WorkflowEngine } from '../engine/workflow-engine'
import { checkMutationHeaderGuards, failMutation } from '../engine/workflow-interventions'
import { finishBlueprintRejection } from './blueprint-settlement'
import { requestBlueprintReject, saveBlueprintState } from './blueprint-scheduler'

export async function decideBlueprintGate(
  engine: WorkflowEngine,
  params: WorkflowGateDecideParams
): Promise<WorkflowMutationResult<WorkflowGateDecideResult>> {
  const events: WorkflowEventRecord[] = []
  const result = await engine.withRunLock(params.runId, () =>
    engine.db.transaction((): WorkflowMutationResult<WorkflowGateDecideResult> => {
      const run = engine.db.getRun(params.runId)
      if (!run) {
        return failMutation('RUN_NOT_FOUND', 'Run not found')
      }
      const state = run.blueprintState
      const node = engine.db.getNode(params.runId, params.nodeId)
      if (!state || run.state === 'Cancelled' || state.pendingReject || state.transitioning) {
        return failMutation('INVALID_STATE_TRANSITION', 'Blueprint is cancelled or resetting')
      }
      if (!node) {
        return failMutation('NODE_NOT_FOUND', 'Node not found')
      }
      const guard = checkMutationHeaderGuards(params, node)
      if (guard) {
        return guard
      }
      if (node.status !== 'WaitingApproval') {
        return failMutation('INVALID_STATE_TRANSITION', 'Node is not waiting for approval')
      }
      const spec = state.blueprint.stages
        .flatMap((stage) => stage.nodes)
        .find((item) => item.nodeId === node.nodeId)!
      if (
        state.circuitBreaker &&
        (state.circuitBreaker.nodeId !== node.nodeId ||
          state.circuitBreaker.reason.startsWith('Process teardown'))
      ) {
        return failMutation(
          'INVALID_STATE_TRANSITION',
          'Process teardown is unverified or another node owns the circuit breaker; cancel this run'
        )
      }
      if (params.decision === 'reject' && state.circuitBreaker) {
        return failMutation(
          'INVALID_STATE_TRANSITION',
          'Reject limit reached. Approve to continue or use workflow.run.cancel, then start a new run.'
        )
      }
      if (params.decision === 'reject' && !spec.rejectPolicy) {
        return failMutation('SCHEMA_VALIDATION_FAILED', 'Gate has no upstream reject policy')
      }
      if (params.decision === 'reject' && !params.comment?.trim()) {
        return failMutation('SCHEMA_VALIDATION_FAILED', 'Rejection requires a comment')
      }
      const now = new Date().toISOString()
      const comment = cleanStructuredStreamText(params.comment ?? '').slice(0, 8192)
      if (params.decision === 'reject' && comment) {
        engine.db.insertBoardEntry({
          id: generateLowercaseId('brd'),
          runId: run.runId,
          kind: 'decision',
          authorNodeId: node.nodeId,
          authorLabel: '门禁批注',
          content: comment,
          artifactPath: null,
          artifactMime: null,
          pinned: true,
          createdAt: now
        })
      }
      state.gateDecisions.push({
        nodeId: node.nodeId,
        decision: params.decision,
        comment,
        createdAt: now
      })
      recordGateOutput(
        engine,
        run,
        node,
        params.decision,
        comment,
        now,
        spec.nodeKind === 'human_gate'
      )
      if (params.decision === 'reject') {
        requestBlueprintReject(engine, run, node, comment, now, events)
      } else {
        state.circuitBreaker = null
        node.status = 'Done'
        node.approvalPhase = null
        node.finishedAt = now
        engine.recordStatusTransition(
          node,
          'WaitingApproval',
          'blueprint_gate_approved',
          now,
          events
        )
        saveBlueprintState(engine, run.runId, state, now, events)
      }
      engine.updateRunLifecycleInTx({ ...run, blueprintState: state }, now, events)
      return { ok: true, node, data: { decision: params.decision, blueprintState: state } }
    })
  )
  engine.broadcastEvents(events)
  if (result.ok) {
    await syncBoardMarkdownFile(engine.db, engine.sandbox.getRunDataRoot(), params.runId).catch(
      () => {}
    )
    await finishBlueprintRejection(engine, params.runId)
    await engine.pumpScheduler(params.runId)
    if (params.decision === 'approve') {
      const persisted = engine.db.getNode(params.runId, params.nodeId)
      if (!persisted || persisted.status !== 'Done') {
        return failMutation(
          'INVALID_STATE_TRANSITION',
          '放行没有写入，这条历史已失效，请直接删除该记录。',
          true
        )
      }
    }
    const fresh = engine.db.getRun(params.runId)?.blueprintState
    if (fresh) {
      result.data.blueprintState = fresh
    }
  }
  return result
}

function recordGateOutput(
  engine: WorkflowEngine,
  run: WorkflowRunRecord,
  node: NodeRuntimeRecord,
  decision: 'approve' | 'reject',
  comment: string,
  now: string,
  isHumanGate: boolean
): void {
  if (isHumanGate) {
    node.usage.durationMs = node.attemptStartedAt
      ? Math.max(0, Date.parse(now) - Date.parse(node.attemptStartedAt))
      : 0
  }
  const manifest = {
    manifestId: generateLowercaseId('mf'),
    runId: run.runId,
    nodeId: node.nodeId,
    attemptSeq: node.attemptSeq,
    baseCommitSha: run.baseCommitSha,
    summary: `${decision === 'approve' ? 'Approved' : 'Rejected'}${comment ? `: ${comment}` : ''}`,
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
  run.blueprintState!.attempts.push({
    nodeId: node.nodeId,
    attemptSeq: node.attemptSeq,
    manifestId: manifest.manifestId,
    summary: manifest.summary,
    artifacts: [],
    ...node.usage,
    createdAt: now
  })
}
