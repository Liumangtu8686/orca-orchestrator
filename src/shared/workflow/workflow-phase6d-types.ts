import type { WorkflowCliId, WorkflowEffort } from './workflow-types'

export type SoloThreadKind =
  | 'structured_session'
  | 'native_acp'
  | 'workflow_autonomous'
  | 'legacy_workflow_solo'

export type SoloThreadPersistentStatus = 'idle' | 'error' | 'interrupted'

export type SoloThreadTransientStatus = 'connecting' | 'running' | 'waiting_approval'

export type SoloThreadStatus = SoloThreadPersistentStatus | SoloThreadTransientStatus

export type SoloThreadError = {
  code: string
  message: string
  detail?: string | null
  recoverable: boolean
}

export type SoloThreadSegmentRecord = {
  threadId: string
  seq: number
  nativeSessionId: string
  cliId: WorkflowCliId
  model: string | null
  effort: WorkflowEffort
  workspaceDir: string | null
  journalRelPath: string
  createdAt: string
}

export type SoloThreadHeaderRecord = {
  threadId: string
  kind: SoloThreadKind
  activeNativeSessionId: string | null
  runId: string | null
  supersededRunId: string | null
  title: string
  cliId: WorkflowCliId
  model: string | null
  effort: WorkflowEffort
  workspaceDir: string | null
  lastStatus: SoloThreadPersistentStatus
  lastError: SoloThreadError | null
  pinned: boolean
  createdAt: string
  updatedAt: string
}

export type SoloTurnAttachment = {
  sourcePath: string
  displayName?: string
}

export type SoloTurnUsage = {
  inputTokens: number | null
  outputTokens: number | null
  contextUsedTokens: number | null
  contextWindowTokens: number | null
}

export type SoloToolActionSummary = {
  toolCallId: string
  label: string
  status: 'running' | 'done' | 'failed'
}

export type SoloJournalTurnStatus = 'running' | 'done' | 'error' | 'cancelled' | 'interrupted'

export type SoloJournalTurnRecord = {
  turnId: string
  clientTurnId: string
  segmentSeq: number
  cliId: WorkflowCliId
  model: string | null
  effort: WorkflowEffort
  userMessage: string
  attachments: SoloTurnAttachment[]
  assistantText: string
  toolActions: SoloToolActionSummary[]
  usage: SoloTurnUsage
  durationMs: number
  status: SoloJournalTurnStatus
  error: SoloThreadError | null
  createdAt: string
  completedAt: string | null
  thinkingText?: string
  thinkingMs?: number
}

export type SoloPendingApprovalOption = {
  id: string
  label: string
  kind?: string
}

export type SoloPendingApproval = {
  approvalId: string
  threadId: string
  turnId: string
  kind: 'permission' | 'question'
  title: string
  detail: string
  options: SoloPendingApprovalOption[]
  createdAt: string
}

export type SoloActiveTurnSnapshot = {
  turnId: string
  clientTurnId: string
  segmentSeq: number
  cliId: WorkflowCliId
  model: string | null
  effort: WorkflowEffort
  userMessage: string
  attachments: SoloTurnAttachment[]
  assistantText: string
  toolActions: SoloToolActionSummary[]
  usage: SoloTurnUsage
  status: SoloThreadTransientStatus
  pendingApproval: SoloPendingApproval | null
  startedAt: string
  seq: number
  /** In-progress reasoning text. Grows as ACP appends land. */
  thinkingText?: string
  thinkingStartedAt?: string | null
  thinkingMs?: number
  /** Ephemeral turn activity, such as a retry or thinking status line. */
  activityText?: string | null
}

export type SoloThreadSnapshot = {
  thread: SoloThreadHeaderRecord
  segments: SoloThreadSegmentRecord[]
  turns: SoloJournalTurnRecord[]
  activeTurn: SoloActiveTurnSnapshot | null
  latestSeq: number
}

export type SoloUnifiedThreadListItem = {
  id: string
  kind: SoloThreadKind
  threadId: string | null
  runId: string | null
  title: string
  cliId: WorkflowCliId | null
  model: string | null
  effort: WorkflowEffort
  workspaceDir: string | null
  status: SoloThreadStatus | string
  hasError: boolean
  needsAttention: boolean
  waitingUserReply: boolean
  isPaused: boolean
  pinned: boolean
  summaryPreview: string
  createdAt: string
  updatedAt: string
}

export type SoloStreamEventBase = {
  threadId: string
  turnId: string
  seq: number
  createdAt: string
}

export type SoloStreamEvent =
  | (SoloStreamEventBase & {
      type: 'turn.started'
      segmentSeq: number
      cliId: WorkflowCliId
      model: string | null
      effort: WorkflowEffort
      userMessage: string
      status: SoloThreadTransientStatus
    })
  | (SoloStreamEventBase & {
      type: 'turn.delta'
      delta: string
      textLength: number
    })
  | (SoloStreamEventBase & {
      type: 'turn.tool_action'
      action: SoloToolActionSummary
    })
  | (SoloStreamEventBase & {
      type: 'turn.usage'
      usage: SoloTurnUsage
    })
  | (SoloStreamEventBase & {
      type: 'approval.requested'
      approval: SoloPendingApproval
    })
  | (SoloStreamEventBase & {
      type: 'approval.resolved'
      approvalId: string
      decision: string
    })
  | (SoloStreamEventBase & {
      type: 'turn.completed'
      turn: SoloJournalTurnRecord
    })
  | (SoloStreamEventBase & {
      type: 'turn.failed'
      turn: SoloJournalTurnRecord
      error: SoloThreadError
    })
  | (SoloStreamEventBase & {
      type: 'turn.cancelled'
      turn: SoloJournalTurnRecord
    })
  | (SoloStreamEventBase & {
      type: 'thread.updated'
      status: SoloThreadStatus
    })

export type DistillSourcePointer =
  | { kind: 'native_acp'; threadId: string }
  | { kind: 'workflow_run'; runId: string }

export type DistillTurn = {
  role: 'user' | 'assistant'
  text: string
  cliId?: string | null
  model?: string | null
  toolActions?: string[]
}
