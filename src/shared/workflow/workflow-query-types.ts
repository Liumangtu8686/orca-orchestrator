import type {
  OrchestrationMode,
  BlueprintNodeAttempt,
  BlueprintRejectHistory,
  WorkflowCliId,
  WorkflowEffort,
  WorkflowMode,
  WorkflowRunState,
  NodeRuntimeRecord,
  ArtifactManifest,
  WorkflowNodeLogEntry,
  WorkflowChatTurnRecord,
  ChangedFileEntry
} from './workflow-types'

export type WorkflowRunListItem = {
  blueprintId?: string | null
  pinned?: boolean
  primaryCliId?: WorkflowCliId | null
  primaryModel?: string | null
  primaryEffort?: WorkflowEffort
  waitingGateCount?: number
  summaryPreview?: string
  runId: string
  sessionId: string
  threadId: string
  roundIndex: number
  title: string
  mode: WorkflowMode
  orchestrationMode?: OrchestrationMode
  repoPath: string | null
  state: WorkflowRunState
  nodeCount: number
  doneNodeCount: number
  runningNodeCount: number
  errorNodeCount: number
  waitingApprovalCount: number
  pausedNodeCount: number
  waitingUserReply?: boolean
  needsAttention: boolean
  hasError: boolean
  createdAt: string
  updatedAt: string
}

export type WorkflowRunListResult = {
  runs: WorkflowRunListItem[]
  total: number
  limit: number
  offset: number
}

export type CliRadarStatus =
  | 'online'
  | 'unauthenticated'
  | 'installed_unverified'
  | 'offline'
  | 'error'

export type CliEffortSupport = 'full' | 'model_dependent' | 'none'

export type CliModelDescriptor = {
  id: string
  label: string
  note?: string
  defaultEffort?: WorkflowEffort
  supportedEfforts?: Exclude<WorkflowEffort, null>[]
}

export type CliRadarEntry = {
  id: string
  name: string
  primary: boolean
  installed: boolean
  online: boolean
  status: CliRadarStatus
  command: string | null
  executable: string | null
  version: string | null
  authDetail: string | null
  capabilitiesSource: 'live_verified' | 'declared_profile'
  capabilities: {
    nonInteractive: boolean
    streamingJson: boolean
    readonlySupported: boolean
    interruptVerified: boolean
  }
  adapterRegistered: boolean
  latencyMs: number
  availableModels: CliModelDescriptor[]
  defaultModel: string | null
  supportedEfforts: Exclude<WorkflowEffort, null>[]
  effortSupport: CliEffortSupport
}

export type WorkflowCliListResult = {
  schemaVersion: string
  detectedAt: string
  cached: boolean
  platform: string
  clis: CliRadarEntry[]
}

export type WorkflowNodeDetailResult = {
  rejectHistory?: BlueprintRejectHistory[]
  blueprintAttempts?: BlueprintNodeAttempt[]
  runId: string
  nodeId: string
  node: NodeRuntimeRecord
  manifest: ArtifactManifest | null
  diff: {
    available: boolean
    totalBytes: number
    offsetBytes: number
    limitBytes: number
    content: string
    hasMore: boolean
  }
  artifactPreviews: {
    name: string
    relativePath: string
    sizeBytes: number
    isBinary: boolean
    previewText: string | null
    truncated: boolean
  }[]
  logs: {
    total: number
    offset: number
    limit: number
    hasMore: boolean
    entries: WorkflowNodeLogEntry[]
  }
  chatTurns: WorkflowChatTurnRecord[]
}

export type WorkflowApplyMode = 'preview' | 'apply_to_working_tree' | 'create_branch'

export type WorkflowApplyResultData =
  | {
      mode: 'preview'
      manifestId: string
      baseCommitSha: string | null
      summary: string
      changedFiles: ChangedFileEntry[]
      patchBytes: number
      diffPreview: string
      diffPreviewTruncated: boolean
      canApplyCleanly: boolean
      conflictDetails: string | null
      workingTreeDirty: boolean
    }
  | {
      mode: 'apply_to_working_tree'
      manifestId: string
      applied: boolean
      changedFiles: ChangedFileEntry[]
    }
  | {
      mode: 'create_branch'
      manifestId: string
      branchName: string
      commitSha: string
      changedFiles: ChangedFileEntry[]
    }
