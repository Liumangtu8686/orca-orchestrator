import type {
  NodeMcpPolicy,
  WorkflowCliId,
  WorkflowEffort,
  WorkflowMode,
  WorkspacePolicy
} from '../../../../shared/workflow/workflow-types'

export type ProcessExitProof =
  | 'verified_job'
  | 'verified_tree_taskkill'
  | 'verified_root_only'
  | 'unproven'

export type CliCommandSpec = {
  command: string
  args: string[]
  stdinText?: string
  env?: Record<string, string>
  cleanup?: () => Promise<void>
  decodeChunk?: (buf: Buffer) => string
  zeroTokenUsage?: boolean
}

export type CliAdapterRunRequest = {
  executionId: string
  mode: WorkflowMode
  cliId: WorkflowCliId
  customCommandRef: string | null
  model: string | null
  effort: WorkflowEffort
  workspacePolicy: WorkspacePolicy
  mcpPolicy?: NodeMcpPolicy
  codexMcpArgs?: string[]
  cwd: string
  readonlyDirs?: string[]
  promptText: string
  nativeSessionId?: string | null
  isFollowUpTurn?: boolean
  plannerMode?: boolean
  maxSummaryChars?: number
  extraEnv?: Record<string, string>
  onCleanup?: () => Promise<void>
  turnTimeoutMs: number
  silentTimeoutMs?: number
  /** False skips the turn timer. A live node is not killed because work passed 5 minutes. */
  armTurnTimeout?: boolean
  hardDeadlineMs: number
  onLogChunk: (stream: 'stdout' | 'stderr' | 'structured', chunk: string) => void
}

export type CliExecutionUsage = {
  inputTokens: number | null
  outputTokens: number | null
  cachedInputTokens?: number | null
  contextUsedTokens?: number | null
  contextWindowTokens?: number | null
  durationMs: number
}

export type CliExecutionExitResult = {
  exitCode: number | null
  timedOut: boolean
  silentTimedOut?: boolean
  cancelled: boolean
  authBlocked: boolean
  authMessage?: string
  exitProof: ProcessExitProof
  assistantSummary: string
  fullAssistantText?: string
  rawStdoutTail: string
  rawStderrTail: string
  nativeSessionId: string | null
  usedNativeSession: boolean
  usage: CliExecutionUsage
}

export type CliExecutionHandle = {
  readonly executionId: string
  readonly pid: number | null
  readonly containment: 'windows_job' | 'best_effort'
  readonly spawned: Promise<boolean>
  readonly done: Promise<CliExecutionExitResult>
  terminate(
    reason: 'pause' | 'skip' | 'retry' | 'cancel' | 'inject_interrupt' | 'timeout'
  ): Promise<ProcessExitProof>
}

export type CliAdapterParsedLine = {
  isProtocolEvent?: boolean
  assistantText?: string
  /** Incremental assistant chunk. A later whole message replaces these deltas. */
  assistantPartial?: boolean
  fallbackAssistantText?: string
  protocolError?: string
  deniedActions?: string[]
  authBlocked?: string
  sessionId?: string
  usage?: {
    inputTokens?: number | null
    outputTokens?: number | null
    cachedInputTokens?: number | null
    contextUsedTokens?: number | null
    contextWindowTokens?: number | null
  }
}

export type CliAdapter = {
  readonly id: WorkflowCliId
  readonly customRef?: string
  readonly supportsReadonly: boolean
  readonly supportsStructuredStream: boolean
  readonly supportsNativeSession?: boolean
  prepareCommand?(req: CliAdapterRunRequest): Promise<CliCommandSpec>
  buildCommand(req: CliAdapterRunRequest): CliCommandSpec
  parseLine?(stream: 'stdout' | 'stderr', line: string): CliAdapterParsedLine | null
}
