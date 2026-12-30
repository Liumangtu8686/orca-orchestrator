import {
  deriveSessionPhase,
  latestTurn,
  sessionCanvasMode,
  sessionCommandModel,
  type SessionCommandModel,
  type SessionPhase,
  type SessionTurnRef
} from '../../../../../shared/workflow/session-model'
import type {
  WorkflowBlueprint,
  WorkflowRunListItem,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import type { BlueprintCanvasViewMode } from './blueprint-canvas-layout'

export function sessionTurnsFor(
  snapshot: WorkflowRunSnapshot | null,
  runs: readonly WorkflowRunListItem[]
): SessionTurnRef[] {
  if (!snapshot) {
    return []
  }
  const threadId = snapshot.run.threadId || snapshot.run.runId
  const related = runs.filter((run) => (run.threadId || run.runId) === threadId)
  const source = related.length > 0 ? related : [snapshot.run]
  return source
    .map((run) => ({ runId: run.runId, roundIndex: run.roundIndex || 1 }))
    .sort((a, b) => a.roundIndex - b.roundIndex)
}

export function sessionViewMode(
  snapshot: WorkflowRunSnapshot | null,
  turns: readonly SessionTurnRef[]
): BlueprintCanvasViewMode {
  if (!snapshot) {
    return 'edit'
  }
  return sessionCanvasMode({ selectedRunId: snapshot.run.runId, turns }) === 'snapshot'
    ? 'run_history'
    : 'run_live'
}

export function sessionPhaseFor(
  snapshot: WorkflowRunSnapshot,
  waitingGateCount: number
): SessionPhase {
  return deriveSessionPhase({
    state: snapshot.run.state,
    waitingGateCount,
    waitingUserReply: Boolean(snapshot.blueprintState?.pendingInput)
  })
}

export function sessionCommandFor(args: {
  snapshot: WorkflowRunSnapshot
  turns: readonly SessionTurnRef[]
  phase: SessionPhase
}): SessionCommandModel {
  const viewingSnapshot =
    sessionCanvasMode({ selectedRunId: args.snapshot.run.runId, turns: args.turns }) === 'snapshot'
  return sessionCommandModel({
    phase: args.phase,
    viewingSnapshot,
    roundIndex: args.snapshot.run.roundIndex || 1,
    prompt: viewingSnapshot ? null : (args.snapshot.blueprintState?.pendingInput?.question ?? null)
  })
}

export function latestSessionRunId(turns: readonly SessionTurnRef[]): string | null {
  return latestTurn(turns)?.runId ?? null
}

export function isLiveSessionRun(item: WorkflowRunListItem): boolean {
  const phase = deriveSessionPhase(item)
  return (
    phase === 'RUNNING' ||
    phase === 'WAITING_INPUT' ||
    phase === 'WAITING_GATE' ||
    phase === 'BLOCKED' ||
    phase === 'FAILED'
  )
}

export type SessionFollowUp =
  | { kind: 'ignore' }
  | { kind: 'gate_reject'; runId: string; nodeId: string; comment: string }
  | {
      kind: 'run'
      blueprintId: string
      inputs: Record<string, string>
      repoPath: string | null
      session: { replyToRunId: string } | { continueFromRunId: string }
    }

export function sessionFollowUp(args: {
  snapshot: WorkflowRunSnapshot
  turns: readonly SessionTurnRef[]
  phase: SessionPhase
  blueprint: WorkflowBlueprint
  text: string
  gateNodeId: string | null
}): SessionFollowUp {
  const command = sessionCommandFor(args)
  if (command.submitAction === 'gate_reject') {
    if (!args.gateNodeId) {
      return { kind: 'ignore' }
    }
    return {
      kind: 'gate_reject',
      runId: args.snapshot.run.runId,
      nodeId: args.gateNodeId,
      comment: args.text
    }
  }
  const repo = args.snapshot.run.repoPath
  const inputs: Record<string, string> = { ...args.snapshot.blueprintState?.inputs }
  const primary =
    args.blueprint.inputs.find((field) => field.key === 'goal') ??
    args.blueprint.inputs.find((field) => field.kind !== 'directory')
  if (primary) {
    inputs[primary.key] = args.text
  }
  for (const field of args.blueprint.inputs) {
    if (field.kind === 'directory') {
      inputs[field.key] = repo ?? inputs[field.key] ?? ''
    }
  }
  return {
    kind: 'run',
    blueprintId: args.blueprint.blueprintId,
    inputs,
    repoPath: repo,
    session:
      command.submitAction === 'reply'
        ? { replyToRunId: args.snapshot.run.runId }
        : { continueFromRunId: args.snapshot.run.runId }
  }
}
