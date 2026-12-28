export type RunBoardEntryKind = 'decision' | 'contract' | 'risk' | 'artifact' | 'note'

export type RunBoardEntry = {
  id: string
  runId: string
  kind: RunBoardEntryKind
  authorNodeId: string | null
  authorLabel: string
  content: string
  artifactPath: string | null
  artifactMime: string | null
  pinned: boolean
  createdAt: string
}

export type WorkflowRunBoardResult = {
  runId: string
  boardPath: string
  artifactsDir: string
  entries: RunBoardEntry[]
}

export type NodeHandoffMetadata = {
  handoffTruncated: boolean
  handoffOriginalBytes: number
  handoffInjectedBytes: number
  handoffArtifactPaths: string[]
}

export type WorkflowChatCompactResult = {
  runId: string
  nodeId: string
  summary: string
  compactedTurnCount: number
  contextReset: true
}
