import type {
  NodeRoutingReceipt,
  OrchestrationMode,
  AutonomousCoordinatorConfig,
  AutonomousRuntimeState
} from './workflow-phase5b-types'
import type { NodeHandoffMetadata } from './workflow-phase5-types'
import type { BlueprintRuntimeState } from './workflow-phase6a-types'
export const WORKFLOW_SCHEMA_VERSION = '1.1.0' as const

export type WorkflowMode = 'single_chat' | 'dag_workflow'
export type WorkflowCliId =
  | 'agy'
  | 'codex'
  | 'gemini'
  | 'claude'
  | 'kiro'
  | 'cursor'
  | 'grok'
  | 'shell'
  | 'custom'
export type WorkflowEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null
export type WorkflowNodeRole = 'executor' | 'reviewer' | 'aggregator'
export type WorkspacePolicy = 'isolated_worktree' | 'readonly_base' | 'ephemeral_dir' | 'none'
export type ApprovalPolicy = 'auto' | 'before_run' | 'after_run' | 'both'
export type NodeMcpPolicy = 'inherit' | 'disabled'
export type EdgeKind = 'data_and_order' | 'order_only'

export type NodeStatus =
  | 'Idle'
  | 'Running'
  | 'Paused'
  | 'WaitingApproval'
  | 'Done'
  | 'Error'
  | 'Skipped'

export type WorkflowRunState =
  | 'Created'
  | 'Running'
  | 'WaitingUserReply'
  | 'Paused'
  | 'Blocked'
  | 'Completed'
  | 'Failed'
  | 'Cancelled'
export type ApprovalPhase = 'pre_run' | 'post_run' | null
export type PendingRunIntent = 'none' | 'queued_start' | 'queued_resume' | 'queued_inject'
export type WorkspaceIntegrity =
  | 'clean'
  | 'modified_clean_exit'
  | 'unverified_interrupted'
  | 'isolated_dirty'

export type InjectionDeliveryMode = 'graceful_turn_boundary' | 'interrupt_and_resume'
export type InjectionStatus =
  | 'queued'
  | 'dispatched'
  | 'acknowledged'
  | 'cancelled'
  | 'interrupted_unconfirmed'

export type WorkflowErrorCode =
  | 'SCHEMA_VALIDATION_FAILED'
  | 'IDEMPOTENCY_CONFLICT'
  | 'REVISION_CONFLICT'
  | 'ATTEMPT_MISMATCH'
  | 'MANIFEST_SUPERSEDED'
  | 'INVALID_STATE_TRANSITION'
  | 'DOWNSTREAM_ALREADY_STARTED'
  | 'WORKSPACE_UNVERIFIED'
  | 'PROCESS_TEARDOWN_TIMEOUT'
  | 'WORKTREE_LOCKED'
  | 'PATCH_APPLY_CONFLICT'
  | 'PATCH_TRUNCATED_UNAPPLIABLE'
  | 'CONTEXT_BUDGET_EXCEEDED'
  | 'ATTACHMENT_INVALID'
  | 'READONLY_UNSUPPORTED'
  | 'CLI_UNAVAILABLE'
  | 'RUN_NOT_FOUND'
  | 'NODE_NOT_FOUND'
  | 'CURSOR_EXPIRED'
  | 'RUNTIME_RESTART_INTERRUPTED'
  | 'SANDBOX_CORRUPTED'
  | 'TURN_ALREADY_RUNNING'
  | 'INTERNAL_ERROR'

export type ExpectedArtifactSpec = {
  name: string
  path: string
  required: boolean
}

export type RetryPolicySpec = {
  maxAutoRetries: number
  backoffMs: number
}

export type WorkflowNodeSpec = {
  nodeId: string
  title: string
  cliId: WorkflowCliId
  customCommandRef: string | null
  model: string | null
  effort: WorkflowEffort
  prompt: string
  role: WorkflowNodeRole
  workspacePolicy: WorkspacePolicy
  approvalPolicy: ApprovalPolicy
  mcpPolicy?: NodeMcpPolicy
  pinnedSkills?: string[]
  turnTimeoutMs: number
  hardTimeoutMs: number
  retryPolicy: RetryPolicySpec
  expectedArtifacts: ExpectedArtifactSpec[]
  contextBudgetBytes: number
  cleanPrompt?: string | null
  replacesNodeId?: string | null
  routingReceipt?: NodeRoutingReceipt | null
}

export type EdgeTransferSpec = {
  includeGitDiff: boolean
  applyPatchToWorkspace: boolean
  includeSummary: boolean
  artifactNames: string[]
  maxDiffBytes: number
}

export type WorkflowEdgeSpec = {
  edgeId: string
  from: string
  to: string
  kind: EdgeKind
  transfer: EdgeTransferSpec
}

export type WorkflowSessionSpec = {
  schemaVersion: typeof WORKFLOW_SCHEMA_VERSION
  sessionId: string
  runId: string
  threadId?: string
  roundIndex?: number
  title: string
  mode: WorkflowMode
  orchestrationMode?: OrchestrationMode
  autonomousConfig?: AutonomousCoordinatorConfig | null
  repoPath: string | null
  baseRef: string | null
  baseCommitSha?: string | null
  concurrencyLimit: number
  globalConstraints: string[]
  nodes: WorkflowNodeSpec[]
  edges: WorkflowEdgeSpec[]
}

export type ConsumedInputRef = {
  fromNodeId: string
  attemptSeq: number
  manifestId: string | null
}

export type NodeErrorRecord = {
  code: WorkflowErrorCode
  message: string
  recoverable: boolean
}

export type NodeUsageMetrics = {
  inputTokens: number | null
  outputTokens: number | null
  cachedInputTokens?: number | null
  contextUsedTokens?: number | null
  contextWindowTokens?: number | null
  durationMs: number
  retryCount: number
}

export type NodeRuntimeRecord = {
  runId: string
  nodeId: string
  status: NodeStatus
  approvalPhase: ApprovalPhase
  revision: number
  attemptSeq: number
  attemptId: string | null
  activeExecutionId: string | null
  subTurnSeq: number
  pendingRunIntent: PendingRunIntent
  worktreePath: string | null
  worktreeBranch: string | null
  workspaceIntegrity: WorkspaceIntegrity
  forced: boolean
  consumedInputs: ConsumedInputRef[]
  currentManifestId: string | null
  pendingApprovalManifestId: string | null
  changedFileCount?: number | null
  promptOverride: string | null
  nativeSessionId: string | null
  usage: NodeUsageMetrics
  handoff?: NodeHandoffMetadata | null
  lastError: NodeErrorRecord | null
  attemptStartedAt: string | null
  finishedAt: string | null
}

export type WorkflowRunRecord = {
  blueprintId?: string | null
  pinned?: boolean
  blueprintState?: BlueprintRuntimeState | null
  runId: string
  sessionId: string
  threadId: string
  roundIndex: number
  title: string
  mode: WorkflowMode
  repoPath: string | null
  baseRef: string | null
  baseCommitSha: string | null
  concurrencyLimit: number
  state: WorkflowRunState
  spec: WorkflowSessionSpec
  createdAt: string
  updatedAt: string
}

export type WorkflowOperationKind =
  | 'launch'
  | 'pause'
  | 'teardown_process'
  | 'cleanup_sandbox'
  | 'publish_manifest'
  | 'reset_subgraph'

export type WorkflowOperationPhase =
  | 'intent_logged'
  | 'executing'
  | 'verified'
  | 'failed'
  | 'compensated'

export type WorkflowOperationRecord = {
  opId: string
  runId: string
  nodeId: string
  kind: WorkflowOperationKind
  targetAttemptId: string | null
  targetExecutionId: string | null
  phase: WorkflowOperationPhase
  ownedWorktreePath: string | null
  ownedTrashPath: string | null
  detail: string | null
  createdAt: string
  updatedAt: string
}

export type MountedAttachmentRecord = {
  displayName: string
  snapshotPath: string
  sha256: string
  sizeBytes: number
  isBinary: boolean
}

export type WorkflowInjectionRecord = {
  injectionId: string
  runId: string
  nodeId: string
  attemptSeq: number
  instruction: string
  mountedFiles: MountedAttachmentRecord[]
  deliveryMode: InjectionDeliveryMode
  autoResume: boolean
  autoResumeOnInterrupted: boolean
  status: InjectionStatus
  createdAt: string
  updatedAt: string
}

export type ChangedFileEntry = {
  path: string
  status: 'A' | 'M' | 'D' | 'R' | 'U'
  isBinary: boolean
  sizeBytes?: number
  sha256?: string
}

export type ArtifactSnapshotEntry = {
  name: string
  relativePath: string
  snapshotPath: string
  sha256: string
  sizeBytes: number
  isBinary: boolean
}

export type ArtifactManifest = {
  manifestId: string
  runId: string
  nodeId: string
  attemptSeq: number
  baseCommitSha: string | null
  summary: string
  fullSummaryPath?: string | null
  summaryOriginalBytes?: number
  changedFiles: ChangedFileEntry[]
  patchFilePath: string | null
  patchTruncated: boolean
  patchBytes: number
  artifacts: ArtifactSnapshotEntry[]
  superseded: boolean
  createdAt: string
}

export type UpstreamInputEnvelope = {
  fromNodeId: string
  edgeId: string
  status: 'Done' | 'Skipped'
  manifestId: string | null
  summary: string
  fullSummaryPath?: string | null
  summaryOriginalBytes?: number
  gitDiff?: {
    baseCommitSha: string | null
    changedFiles: ChangedFileEntry[]
    patchFilePath: string
    inlinePatch: string
    truncated: boolean
  }
  artifacts: ArtifactSnapshotEntry[]
}

export type ContextEnvelope = {
  schemaVersion: typeof WORKFLOW_SCHEMA_VERSION
  runId: string
  nodeId: string
  attemptSeq: number
  subTurnSeq: number
  nonce: string
  taskPrompt: string
  globalConstraints: string[]
  workspaceDeltaSummary: string | null
  upstreamInputs: UpstreamInputEnvelope[]
  localInjections: {
    injectionId: string
    createdAt: string
    instruction: string
    mountedFiles: MountedAttachmentRecord[]
  }[]
}

export type WorkflowEventType =
  | 'blueprint.state_changed'
  | 'node.status_changed'
  | 'node.config_updated'
  | 'node.injection_applied'
  | 'node.artifact_ready'
  | 'node.log_chunk'
  | 'run.lifecycle'
  | 'run.board_updated'
  | 'autonomous.state_changed'
  | 'stream.cursor_expired'

export type WorkflowEventRecord = {
  seq: number
  runId: string
  type: WorkflowEventType
  payload: Record<string, unknown>
  createdAt: string
}

export type PendingSandboxCleanupRecord = {
  cleanupId: string
  runId: string
  nodeId: string
  attemptSeq: number
  repoPath: string | null
  worktreePath: string | null
  trashPath: string | null
  branchName: string | null
  workspaceKind?: 'git_worktree' | 'ephemeral_dir'
  stage: 'pending_rename' | 'pending_admin_remove' | 'pending_trash_delete' | 'done'
  lastError: string | null
  retryCount: number
  createdAt: string
  updatedAt: string
}

export type WorkflowMutationHeader = {
  runId: string
  nodeId: string
  idempotencyKey: string
  expectedAttemptSeq?: number
  expectedRevision?: number
}

export type WorkflowMutationResult<T = Record<string, unknown>> =
  | { ok: true; node?: NodeRuntimeRecord; data: T }
  | {
      ok: false
      code: WorkflowErrorCode
      message: string
      /** Raw cause for a collapsible detail. The headline stays in `message`. */
      detail?: string | null
      retryable: boolean
      currentRevision?: number
      currentAttemptSeq?: number
    }

export type WorkflowRunSnapshot = {
  blueprintState?: BlueprintRuntimeState | null
  run: WorkflowRunRecord
  nodes: NodeRuntimeRecord[]
  pendingInjections: WorkflowInjectionRecord[]
  autonomous?: AutonomousRuntimeState | null
  latestSeq: number
}

export type WorkflowChatTurnRecord = {
  id: number
  runId: string
  nodeId: string
  attemptSeq: number
  subTurnSeq: number
  userMessage: string
  assistantSummary: string
  turnKind?: 'chat' | 'compact_summary'
  usage?: Partial<NodeUsageMetrics> | null
  createdAt: string
}

export type WorkflowNodeLogEntry = {
  id: number
  runId: string
  nodeId: string
  attemptSeq: number
  subTurnSeq: number
  stream: 'stdout' | 'stderr' | 'structured'
  chunk: string
  createdAt: string
}

export type {
  WorkflowRunListItem,
  WorkflowRunListResult,
  CliRadarStatus,
  CliEffortSupport,
  CliModelDescriptor,
  CliRadarEntry,
  WorkflowCliListResult,
  WorkflowNodeDetailResult,
  WorkflowApplyMode,
  WorkflowApplyResultData
} from './workflow-query-types'

export type {
  TemplateEdgeTransferMode,
  WorkflowDraftPlanResult,
  WorkflowPlannerModelPref,
  WorkflowPlannerPrefsResult,
  WorkflowSkillListResult,
  WorkflowSkillSummary,
  WorkflowTemplateListResult,
  WorkflowTemplateNodeSpec,
  WorkflowTemplateRecord,
  WorkflowTemplateStageSpec
} from './workflow-phase4-types'

export type {
  NodeHandoffMetadata,
  RunBoardEntry,
  RunBoardEntryKind,
  WorkflowChatCompactResult,
  WorkflowRunBoardResult
} from './workflow-phase5-types'

export type {
  AutonomousAllowedProfile,
  AutonomousAskUserPrompt,
  AutonomousCircuitBreakerReason,
  AutonomousCoordinatorConfig,
  AutonomousRoutingOverrideReason,
  AutonomousRuntimeState,
  AutonomousStatus,
  AutonomousStepKind,
  AutonomousStepRecord,
  AutonomousUserReply,
  NodeRoutingReceipt,
  OrchestrationMode
} from './workflow-phase5b-types'

export { UNGROUPED_BLUEPRINT_GROUP_ID } from './workflow-phase6a-types'
export type {
  BlueprintGateDecision,
  BlueprintInput,
  BlueprintNode,
  BlueprintNodeAttempt,
  BlueprintRejectHistory,
  BlueprintRejectPolicy,
  BlueprintRuntimeState,
  BlueprintStage,
  WorkflowBlueprint,
  WorkflowBlueprintDefinition,
  WorkflowBlueprintGroup,
  WorkflowBlueprintRunParams,
  WorkflowGateDecideParams,
  WorkflowGateDecideResult,
  WorkflowRunScope
} from './workflow-phase6a-types'
