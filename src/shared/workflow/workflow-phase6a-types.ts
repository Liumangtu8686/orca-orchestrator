import type {
  ArtifactSnapshotEntry,
  ExpectedArtifactSpec,
  WorkflowCliId,
  WorkflowEffort,
  WorkspacePolicy
} from './workflow-types'

export const UNGROUPED_BLUEPRINT_GROUP_ID = 'group_ungrouped' as const

export type WorkflowRunScope = 'solo_chat' | 'blueprint' | 'all'
export type BlueprintInput = {
  key: string
  label: string
  kind: 'text' | 'textarea' | 'directory'
  required: boolean
  placeholder?: string
  defaultValue?: string
}
export type BlueprintRejectPolicy = { targetNodeId: string; maxLoops: number }
type BlueprintNodeBase = {
  expectedArtifacts?: ExpectedArtifactSpec[]
  expectedInputs?: string[]
  nodeId: string
  title: string
  rejectPolicy?: BlueprintRejectPolicy | null
}
export type BlueprintNode = BlueprintNodeBase &
  (
    | {
        nodeKind: 'ai'
        cliId: Exclude<WorkflowCliId, 'shell'>
        customCommandRef?: string | null
        model: string | null
        effort: WorkflowEffort
        prompt: string
        readonly: boolean
        workspacePolicy?: WorkspacePolicy
      }
    | {
        nodeKind: 'shell'
        command: string
        workspacePolicy?: Exclude<WorkspacePolicy, 'readonly_base'>
      }
    | { nodeKind: 'human_gate'; instructions?: string }
  )
export type BlueprintStage = { stageId: string; title: string; nodes: BlueprintNode[] }
export type WorkflowBlueprintGroup = {
  groupId: string
  name: string
  description: string
  isBuiltin: boolean
  sortOrder: number
  createdAt: string
  updatedAt: string
}
export type WorkflowBlueprintDefinition = {
  groupId: string
  name: string
  description: string
  inputs: BlueprintInput[]
  stages: BlueprintStage[]
  sortOrder: number
}
export type WorkflowBlueprint = WorkflowBlueprintDefinition & {
  blueprintId: string
  isBuiltin: boolean
  revision: number
  createdAt: string
  updatedAt: string
}
export type BlueprintRejectHistory = {
  loopIndex: number
  fromNodeId: string
  toNodeId: string
  reason: string
  triggeredBy: 'shell' | 'ai_review' | 'human_gate'
  createdAt: string
}
export type BlueprintCircuitBreaker = {
  nodeId: string
  reason: string
  createdAt: string
}
export type BlueprintGateDecision = {
  nodeId: string
  decision: 'approve' | 'reject'
  comment: string
  createdAt: string
}
export type BlueprintNodeAttempt = {
  artifacts: ArtifactSnapshotEntry[]
  nodeId: string
  attemptSeq: number
  manifestId: string | null
  summary: string
  durationMs: number
  inputTokens: number | null
  outputTokens: number | null
  createdAt: string
}
export type BlueprintOutputPromotion = {
  targetDir: string
  copied: string[]
  conflicts: string[]
  copiedCount: number
  retainedSandboxes?: string[]
}
export type BlueprintPendingInput = {
  nodeId: string
  targetNodeId: string
  question: string
  createdAt: string
}
export type BlueprintRuntimeState = {
  transitioning: boolean
  blueprintId: string
  blueprint: WorkflowBlueprint
  inputs: Record<string, string>
  stageIndex: number
  generation: number
  rejectCounts: Record<string, number>
  rejectHistory: BlueprintRejectHistory[]
  activeRejectEdge: BlueprintRejectHistory | null
  rejectReasons: Record<string, string>
  pendingReject: BlueprintRejectHistory | null
  circuitBreaker: BlueprintCircuitBreaker | null
  gateDecisions: BlueprintGateDecision[]
  attempts: BlueprintNodeAttempt[]
  workspaceTrack?: 'isolated' | 'direct'
  outputPromotion?: BlueprintOutputPromotion
  pendingInput?: BlueprintPendingInput | null
  sessionHold?: 'blocked' | null
  blockedIntent?: string | null
  rollingContext?: string | null
}
export type WorkflowBlueprintRunParams = {
  blueprintId: string
  inputs: Record<string, string>
  repoPath?: string | null
  title?: string
  idempotencyKey: string
  continueFromRunId?: string
  replyToRunId?: string
}
export type WorkflowGateDecideParams = {
  runId: string
  nodeId: string
  decision: 'approve' | 'reject'
  comment?: string
  idempotencyKey: string
  expectedRevision?: number
  expectedAttemptSeq?: number
}
export type WorkflowGateDecideResult = {
  decision: 'approve' | 'reject'
  blueprintState: BlueprintRuntimeState
}
