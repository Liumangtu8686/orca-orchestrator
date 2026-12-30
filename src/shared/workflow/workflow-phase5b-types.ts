import type { TemplateEdgeTransferMode } from './workflow-phase4-types'
import type { WorkflowCliId, WorkflowEffort, WorkspacePolicy } from './workflow-types'

export type OrchestrationMode = 'plan' | 'autonomous'

export type AutonomousCoordinatorConfig = {
  cliId: WorkflowCliId
  model: string | null
  effort: WorkflowEffort
  goal: string
  workspacePolicy: WorkspacePolicy
}

export type AutonomousRoutingOverrideReason =
  | 'inherited_coordinator'
  | 'overrode_unrequested_cli'
  | 'overrode_unrequested_model'
  | 'overrode_unrequested_effort'
  | 'explicit_user_request_allowed'
  | 'explicit_cli_standard_default'
  | 'explicit_cli_unavailable_fallback'
  | 'allowed_profile_matched'
  | 'shell_builtin'

export type NodeRoutingReceipt = {
  requestedCliId: string
  requestedModel: string | null
  requestedEffort: WorkflowEffort
  effectiveCliId: WorkflowCliId
  effectiveModel: string | null
  effectiveEffort: WorkflowEffort
  overridden: boolean
  reason: AutonomousRoutingOverrideReason
  note: string
}

export type AutonomousAllowedProfile = {
  id: string
  cliId: WorkflowCliId
  model: string | null
  effort?: WorkflowEffort
  description?: string
}

export type AutonomousCircuitBreakerReason =
  | 'same_error_twice'
  | 'stagnant_two_steps'
  | 'silent_timeout'
  | 'permission_blocked'
  | 'safety_valve'

export type AutonomousOptionIntent = 'continue' | 'pause' | 'cancel'

export type AutonomousAskUserPrompt = {
  stepIndex: number
  title: string
  question: string
  options: string[]
  optionIntents?: AutonomousOptionIntent[]
  recommendedIndex: number
  breakerReason?: AutonomousCircuitBreakerReason | null
  createdAt: string
}

export type AutonomousUserReply = {
  selectedOption: string | null
  optionIntent?: AutonomousOptionIntent | null
  freeText: string | null
  repliedAt: string
}

export type AutonomousStepKind = 'dispatch' | 'ask_user' | 'breaker_pause' | 'finish' | 'fail'

export type AutonomousStepRecord = {
  stepIndex: number
  kind: AutonomousStepKind
  title: string
  rationale: string
  nodeIds: string[]
  edgeTransferMode?: TemplateEdgeTransferMode
  askPrompt?: AutonomousAskUserPrompt | null
  userReply?: AutonomousUserReply | null
  summary?: string | null
  errorMessage?: string | null
  createdAt: string
  completedAt: string | null
}

export type AutonomousStatus =
  | 'idle'
  | 'deciding'
  | 'executing_step'
  | 'waiting_user_reply'
  | 'paused'
  | 'finished'
  | 'failed'
  | 'cancelled'

export type AutonomousRuntimeState = {
  runId: string
  status: AutonomousStatus
  currentStepIndex: number
  steps: AutonomousStepRecord[]
  pendingQuestion: AutonomousAskUserPrompt | null
  finalSummary: string | null
  failureReason: string | null
  consecutiveErrorSignature: string | null
  consecutiveErrorCount: number
  consecutiveStagnantSteps: number
  lastKnownDiffFingerprint: string | null
  lastKnownConclusionHash: string | null
  safetyValveLimit: number
  /** One-shot instruction injected into the next coordinator decision. */
  coordinatorDirective?: string | null
  updatedAt: string
}
