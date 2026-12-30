import { appendNodeProtocol, withRollingContext } from '#shared/workflow/session-model'
import { cleanStructuredStreamText } from '#shared/workflow/workflow-output-sanitizer'
import type { BlueprintRuntimeState } from '#shared/workflow/workflow-phase6a-types'
import type {
  NodeRuntimeRecord,
  WorkflowEventRecord,
  WorkflowRunRecord
} from '#shared/workflow/workflow-types'
import { generateLowercaseId } from '#shared/workflow/workflow-validation'
import type { WorkflowEngine } from '../engine/workflow-engine'
import { sealComplianceBlock } from '../session/session-lifecycle'
import { interpolateBlueprint } from './blueprint-instantiation'

export function saveBlueprintState(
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

export function prepareBlueprintStage(
  engine: WorkflowEngine,
  run: WorkflowRunRecord,
  nodes: NodeRuntimeRecord[],
  now: string,
  events: WorkflowEventRecord[]
): boolean {
  const state = run.blueprintState
  if (!state) {
    return true
  }
  if (state.transitioning || state.pendingReject || state.circuitBreaker || state.pendingInput) {
    return false
  }
  const previous = state.stageIndex
  while (state.stageIndex < state.blueprint.stages.length) {
    const stage = state.blueprint.stages[state.stageIndex]
    if (
      !stage.nodes.every(
        (spec) => nodes.find((node) => node.nodeId === spec.nodeId)?.status === 'Done'
      )
    ) {
      break
    }
    state.stageIndex++
  }
  if (previous !== state.stageIndex) {
    saveBlueprintState(engine, run.runId, state, now, events)
  }
  const stage = state.blueprint.stages[state.stageIndex]
  if (!stage) {
    return true
  }
  const previousIds = new Set(
    state.blueprint.stages[state.stageIndex - 1]?.nodes.map((node) => node.nodeId) ?? []
  )
  const summary = nodes
    .filter((node) => previousIds.has(node.nodeId) && node.currentManifestId)
    .map((node) => engine.db.getManifest(node.currentManifestId!)?.summary ?? '')
    .join('\n\n')
  for (const spec of stage.nodes) {
    const node = nodes.find((candidate) => candidate.nodeId === spec.nodeId)!
    if (node.status !== 'Idle' || node.pendingRunIntent !== 'none') {
      continue
    }
    if (spec.nodeKind === 'human_gate') {
      node.status = 'WaitingApproval'
      node.approvalPhase = null
      node.attemptSeq++
      node.attemptId = generateLowercaseId('att')
      node.attemptStartedAt = now
      node.usage = {
        inputTokens: 0,
        outputTokens: 0,
        durationMs: 0,
        retryCount: Math.max(0, node.attemptSeq - 1)
      }
      engine.recordStatusTransition(node, 'Idle', 'blueprint_human_gate', now, events)
    } else {
      try {
        node.promptOverride = interpolateBlueprint(
          spec.nodeKind === 'shell' ? spec.command : spec.prompt,
          state,
          spec.nodeId,
          summary,
          spec.nodeKind === 'shell'
        )
        if (spec.nodeKind === 'ai' && state.rejectReasons[spec.nodeId]) {
          node.promptOverride += `\nRework required: ${state.rejectReasons[spec.nodeId]}`
        }
        node.promptOverride = appendNodeProtocol(node.promptOverride, spec, state.stageIndex)
        if (spec.nodeKind === 'ai' && state.stageIndex === 0) {
          node.promptOverride = withRollingContext(node.promptOverride, state.rollingContext)
        }
        engine.db.upsertNode(node, now)
      } catch (error) {
        node.status = 'Error'
        node.lastError = {
          code: 'SCHEMA_VALIDATION_FAILED',
          message: String(error),
          recoverable: true
        }
        engine.recordStatusTransition(node, 'Idle', 'blueprint_template_invalid', now, events)
      }
    }
  }
  return true
}

export function blueprintNodeAdmissible(run: WorkflowRunRecord, nodeId: string): boolean {
  const state = run.blueprintState
  return (
    !state ||
    Boolean(
      !state.transitioning &&
      !state.pendingReject &&
      !state.pendingInput &&
      !state.circuitBreaker &&
      state.blueprint.stages[state.stageIndex]?.nodes.some(
        (node) => node.nodeId === nodeId && node.nodeKind !== 'human_gate'
      )
    )
  )
}

export function requestBlueprintReject(
  engine: WorkflowEngine,
  run: WorkflowRunRecord,
  node: NodeRuntimeRecord,
  reason: string,
  now: string,
  events: WorkflowEventRecord[]
): boolean {
  const state = run.blueprintState
  const spec = state?.blueprint.stages
    .flatMap((stage) => stage.nodes)
    .find((candidate) => candidate.nodeId === node.nodeId)
  if (
    !state ||
    !spec?.rejectPolicy ||
    state.pendingReject ||
    state.circuitBreaker ||
    run.state === 'Cancelled'
  ) {
    return false
  }
  const key = `${node.nodeId}:${spec.rejectPolicy.targetNodeId}`
  const count = state.rejectCounts[key] ?? 0
  const previousStatus = node.status
  const cleanedReason = cleanStructuredStreamText(reason).slice(0, 8192) || 'Node rejected'
  if (count >= spec.rejectPolicy.maxLoops && spec.nodeKind !== 'human_gate') {
    sealComplianceBlock(engine, run, node, cleanedReason, spec.rejectPolicy.maxLoops, now, events)
    return true
  }
  state.transitioning = true
  if (count >= spec.rejectPolicy.maxLoops) {
    state.circuitBreaker = {
      nodeId: node.nodeId,
      reason: `Reject limit (${spec.rejectPolicy.maxLoops}) reached: ${cleanedReason}`,
      createdAt: now
    }
    node.status = 'WaitingApproval'
    node.approvalPhase = null
  } else {
    state.rejectCounts[key] = count + 1
    const rejection = {
      loopIndex: count + 1,
      fromNodeId: node.nodeId,
      toNodeId: spec.rejectPolicy.targetNodeId,
      reason: cleanedReason,
      triggeredBy:
        spec.nodeKind === 'shell'
          ? ('shell' as const)
          : spec.nodeKind === 'ai'
            ? ('ai_review' as const)
            : ('human_gate' as const),
      createdAt: now
    }
    state.rejectHistory.push(rejection)
    state.pendingReject = rejection
    state.activeRejectEdge = rejection
    node.status = 'Paused'
  }
  node.pendingRunIntent = 'none'
  engine.recordStatusTransition(node, previousStatus, 'blueprint_rejected', now, events)
  saveBlueprintState(engine, run.runId, state, now, events)
  return true
}
