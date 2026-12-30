import type { AutonomousOptionIntent } from '../../../../../shared/workflow/workflow-phase5b-types'
import type {
  DistillSourcePointer,
  SoloThreadSnapshot,
  SoloUnifiedThreadListItem
} from '../../../../../shared/workflow/workflow-phase6d-types'
import type {
  ApprovalPolicy,
  BlueprintNode,
  BlueprintStage,
  CliRadarEntry,
  InjectionDeliveryMode,
  NodeMcpPolicy,
  OrchestrationMode,
  RunBoardEntryKind,
  WorkflowBlueprint,
  WorkflowBlueprintDefinition,
  WorkflowBlueprintGroup,
  WorkflowCliId,
  WorkflowEffort,
  WorkflowErrorCode,
  WorkflowMode,
  WorkflowNodeDetailResult,
  WorkflowNodeRole,
  WorkflowPlannerModelPref,
  WorkflowRunBoardResult,
  WorkflowRunListItem,
  WorkflowRunSnapshot,
  WorkflowSkillSummary,
  WorkflowTemplateRecord,
  WorkspacePolicy
} from '../../../../../shared/workflow/workflow-types'
import type { ResolvedWorkspaceBinding } from '../utils/workspace-probe'

export type WorkbenchMode = 'solo' | 'orchestrate'
export type SoloChatMode = 'autonomous' | 'direct'
export type BlueprintNodeDrawerTab = 'live' | 'config'
export type BlueprintAutoSaveStatus = 'idle' | 'saving' | 'saved' | 'error'

export type BlueprintEmptyStageSlot = {
  index: number
  stageId: string
  title: string
}

export type BlueprintAiPreview = {
  blueprintId: string
  instruction: string
  title: string
  rationale: string
  stages: BlueprintStage[]
}

export type PaneId = 'primary' | 'secondary'

export type SessionFilter = 'all' | 'attention' | 'single_chat' | 'dag_workflow'

export type DraftAttachment = {
  sourcePath: string
  displayName: string
}

export type StageEdgeTransferMode = 'summary_diff' | 'inherit_patch'

export type DraftNodeItem = {
  localId: string
  sourceNodeId?: string
  title: string
  cliId: WorkflowCliId
  model: string | null
  effort: WorkflowEffort
  role: WorkflowNodeRole
  prompt: string
  workspacePolicy?: WorkspacePolicy
  approvalPolicy: ApprovalPolicy
  mcpPolicy?: NodeMcpPolicy
  pinnedSkills?: string[]
}

export type DraftStage = {
  stageId: string
  edgeTransferMode: StageEdgeTransferMode
  nodes: DraftNodeItem[]
}

export type WorkspaceDraftConfig = {
  mode: WorkflowMode
  orchestrationMode: OrchestrationMode
  title: string
  draftGoal: string
  plannedNodeIds: string[]
  workspacePolicy: WorkspacePolicy
  workspaceLabel: string
  repoPath: string
  baseRef: string
  singleCliId: WorkflowCliId
  singleModel: string | null
  singleEffort: WorkflowEffort
  stages: DraftStage[]
}

export type SoloComposeError = {
  message: string
  detail: string | null
}

export type PaneState = {
  paneId: PaneId
  runId: string | null
  soloThreadId?: string | null
  draftSyncedFromRunId?: string | null
  soloSendError?: SoloComposeError | null
  draft: WorkspaceDraftConfig
}

export type LiveLogLine = {
  id: string
  nodeId: string
  stream: 'stdout' | 'stderr' | 'structured'
  chunk: string
  createdAt: string
  attemptSeq?: number
}

export type StageActivityItem = {
  id: string
  runId: string
  nodeId: string | null
  kind: 'lifecycle' | 'status' | 'artifact' | 'injection'
  title: string
  detail: string
  createdAt: string
}

export type InspectorTarget = {
  runId: string
  nodeId: string
}

export type SafetyPromptState =
  | {
      kind: 'downstream_already_started'
      action: 'retry' | 'forceExecute'
      runId: string
      nodeId: string
      affectedDownstreamIds: string[]
      affectedDownstreamTitles: string[]
      message: string
      retryParams?: { abortIfRunning?: boolean; overridePrompt?: string }
      forceParams?: { reason?: string; ignoreUpstreamErrors?: boolean }
    }
  | {
      kind: 'workspace_unverified'
      action: 'resume' | 'injectPrompt'
      runId: string
      nodeId: string
      message: string
      injectParams?: {
        instruction: string
        attachments?: DraftAttachment[]
        deliveryMode: InjectionDeliveryMode
        autoResume?: boolean
        autoResumeOnInterrupted?: boolean
      }
    }

export type ApplyModalTarget = {
  runId: string
  nodeId: string
}

export type OrchestratorNotice = {
  id: string
  tone: 'info' | 'success' | 'warning' | 'error'
  text: string
  code?: WorkflowErrorCode
}

export type OrchestratorSnapshotBundle = {
  snapshot: WorkflowRunSnapshot
  lastSeq: number
  liveLogsByNode: Record<string, LiveLogLine[]>
  activities: StageActivityItem[]
}

export type OrchestratorStoreData = {
  consoleOpen: boolean
  workbenchMode: WorkbenchMode
  soloChatMode: SoloChatMode
  soloChatSearch: string
  splitView: boolean
  activePaneId: PaneId
  panes: Record<PaneId, PaneState>
  sessionFilter: SessionFilter
  soloThreads: SoloUnifiedThreadListItem[]
  soloThreadsLoading: boolean
  soloSnapshotsByThreadId: Record<string, SoloThreadSnapshot>
  soloLastSeqByThreadId: Record<string, number>
  runs: WorkflowRunListItem[]
  runsTotal: number
  runsLoading: boolean
  blueprintGroups: WorkflowBlueprintGroup[]
  blueprints: WorkflowBlueprint[]
  builtinExamplesRemoved: boolean
  blueprintsLoading: boolean
  draftBlueprint: WorkflowBlueprint | null
  selectedBlueprintId: string | null
  blueprintWorkspaceBinding: ResolvedWorkspaceBinding
  blueprintEmptyStagesById: Record<string, BlueprintEmptyStageSlot[]>
  blueprintAiPlanning: { blueprintId: string; requestId: string; kind: 'draft' | 'adjust' } | null
  blueprintAiPreview: BlueprintAiPreview | null
  blueprintAutoSaveStatus: BlueprintAutoSaveStatus
  activeBlueprintRunIdByBlueprintId: Record<string, string | null>
  blueprintRunsByBlueprintId: Record<string, WorkflowRunListItem[]>
  blueprintRunHistoryOpen: boolean
  selectedBlueprintNodeId: string | null
  blueprintNodeDrawerTab: BlueprintNodeDrawerTab
  clis: CliRadarEntry[]
  clisLoading: boolean
  clisDetectedAt: string | null
  templates: WorkflowTemplateRecord[]
  templatesLoading: boolean
  plannerModelPref: WorkflowPlannerModelPref | null
  plannerModelEffective: WorkflowPlannerModelPref | null
  plannerModelFallbackUsed: boolean
  skillsByCwdKey: Record<string, WorkflowSkillSummary[]>
  skillsLoading: boolean
  planningByPaneId: Record<PaneId, { requestId: string; startedAt: number } | null>
  snapshotsByRunId: Record<string, OrchestratorSnapshotBundle>
  boardByRunId: Record<string, WorkflowRunBoardResult>
  boardDrawerRunId: string | null
  trackExpandedByRunId: Record<string, boolean>
  nodeDetailsByKey: Record<string, WorkflowNodeDetailResult>
  nodeDetailLoadingKey: string | null
  inspectorTarget: InspectorTarget | null
  safetyPrompt: SafetyPromptState | null
  applyModalTarget: ApplyModalTarget | null
  inFlightActions: Record<string, boolean>
  notice: OrchestratorNotice | null
}

export type NodeDetailLoadOptions = {
  diffOffsetBytes?: number
  diffLimitBytes?: number
  artifactName?: string
  logOffset?: number
  logLimit?: number
  appendDiff?: boolean
  appendLogs?: boolean
}

export type OrchestratorStore = OrchestratorStoreData & {
  setConsoleOpen: (open: boolean) => void
  toggleConsoleOpen: () => void
  setSplitView: (enabled: boolean) => void
  setActivePaneId: (paneId: PaneId) => void
  setSessionFilter: (filter: SessionFilter) => void
  clearNotice: () => void
  setNotice: (notice: Omit<OrchestratorNotice, 'id'>) => void
  startNewDraftInPane: (paneId: PaneId, mode?: WorkflowMode) => void
  updatePaneDraft: (paneId: PaneId, patch: Partial<WorkspaceDraftConfig>) => void
  setRunTrackExpanded: (runId: string, expanded: boolean) => void
  addCliToDraft: (
    paneId: PaneId,
    cliId: WorkflowCliId,
    placement?: 'new_stage' | 'parallel_last'
  ) => void
  insertDraftStageAt: (paneId: PaneId, slotIndex: number, cliId: WorkflowCliId) => void
  addNodeToDraftStage: (paneId: PaneId, stageId: string, cliId: WorkflowCliId) => void
  moveDraftNodeToStage: (
    paneId: PaneId,
    fromStageId: string,
    localId: string,
    toStageId: string
  ) => void
  splitDraftNodeToStage: (
    paneId: PaneId,
    fromStageId: string,
    localId: string,
    slotIndex: number
  ) => void
  toggleStageEdgeTransfer: (paneId: PaneId, stageId: string) => void
  updateDraftNode: (
    paneId: PaneId,
    stageId: string,
    localId: string,
    patch: Partial<DraftNodeItem>
  ) => void
  removeDraftNode: (paneId: PaneId, stageId: string, localId: string) => void
  clearDraftTrack: (paneId: PaneId) => void
  moveDraftStage: (paneId: PaneId, stageId: string, direction: -1 | 1) => void
  refreshRuns: () => Promise<void>
  refreshClis: (forceRefresh?: boolean) => Promise<void>
  refreshTemplates: () => Promise<void>
  refreshPlannerModelPref: () => Promise<void>
  setPlannerModelPref: (pref: WorkflowPlannerModelPref) => Promise<boolean>
  refreshSkills: (cwd?: string | null, forceRefresh?: boolean) => Promise<void>
  applyTemplateToPane: (paneId: PaneId, template: WorkflowTemplateRecord) => void
  saveCurrentTrackAsTemplate: (
    paneId: PaneId,
    name: string,
    description?: string
  ) => Promise<boolean>
  deleteTemplate: (templateId: string) => Promise<boolean>
  generatePlanInPane: (
    paneId: PaneId,
    prompt: string,
    opts?: { previousRoundSummary?: string | null; expandRunId?: string | null }
  ) => Promise<boolean>
  cancelPlanInPane: (paneId: PaneId) => Promise<void>
  selectRunInPane: (paneId: PaneId, runId: string) => Promise<void>
  loadRunSnapshot: (
    runId: string,
    opts?: { forceAuthoritative?: boolean }
  ) => Promise<WorkflowRunSnapshot | null>
  syncSubscriptions: () => void
  disposeAllSubscriptions: () => void
  sendSingleChatMessage: (
    paneId: PaneId,
    message: string,
    attachments?: DraftAttachment[]
  ) => Promise<boolean>
  launchDagWorkflow: (
    paneId: PaneId,
    dispatchMessage: string,
    attachments?: DraftAttachment[]
  ) => Promise<boolean>
  launchNextDagRound: (
    paneId: PaneId,
    currentRunId: string,
    dispatchMessage: string,
    attachments?: DraftAttachment[]
  ) => Promise<boolean>
  launchAutonomousWorkflow: (
    paneId: PaneId,
    goal: string,
    attachments?: DraftAttachment[]
  ) => Promise<boolean>
  replyAutonomousQuestion: (
    runId: string,
    selectedOption: string | null,
    freeText: string | null,
    optionIntent?: AutonomousOptionIntent | null
  ) => Promise<boolean>
  resumeAutonomousRun: (
    runId: string,
    override?: { cliId: WorkflowCliId; model: string | null; effort: WorkflowEffort }
  ) => Promise<boolean>
  continueAutonomousRun: (runId: string, message: string) => Promise<boolean>
  retryAutonomousRun: (
    runId: string,
    override?: { cliId: WorkflowCliId; model: string | null; effort: WorkflowEffort }
  ) => Promise<boolean>
  refreshSoloThreads: () => Promise<void>
  loadSoloThread: (threadId: string) => Promise<SoloThreadSnapshot | null>
  selectSoloThreadInPane: (paneId: PaneId, threadId: string) => Promise<void>
  sendSoloNativeMessage: (
    paneId: PaneId,
    message: string,
    attachments?: DraftAttachment[],
    opts?: {
      fromLegacyRunId?: string | null
      overrideModel?: { cliId: WorkflowCliId; model: string | null; effort: WorkflowEffort }
    }
  ) => Promise<boolean>
  cancelSoloThreadTurn: (threadId: string) => Promise<boolean>
  resolveSoloThreadApproval: (
    threadId: string,
    approvalId: string,
    decision: 'allow_once' | 'reject_once' | 'cancel' | 'select_option',
    optionId?: string
  ) => Promise<boolean>
  updateSoloThreadModel: (
    threadId: string,
    patch: { cliId: WorkflowCliId; model: string | null; effort: WorkflowEffort }
  ) => Promise<boolean>
  toggleSoloThreadPinned: (threadId: string, pinned: boolean) => Promise<boolean>
  deleteSoloThread: (threadId: string) => Promise<boolean>
  distillSoloSourceToBlueprint: (source: DistillSourcePointer) => Promise<boolean>
  saveAutonomousRunAsTemplate: (
    runId: string,
    name: string
  ) => Promise<WorkflowTemplateRecord | null>
  openTemplateInPlanMode: (paneId: PaneId, template: WorkflowTemplateRecord) => void
  syncPaneDraftFromSnapshot: (paneId: PaneId, snapshot: WorkflowRunSnapshot) => void
  cancelRun: (runId: string) => Promise<boolean>
  deleteRunThread: (runId: string, includeThread?: boolean) => Promise<boolean>
  openInspector: (target: InspectorTarget) => void
  closeInspector: () => void
  loadNodeDetail: (
    runId: string,
    nodeId: string,
    opts?: NodeDetailLoadOptions
  ) => Promise<WorkflowNodeDetailResult | null>
  approveNode: (runId: string, nodeId: string) => Promise<boolean>
  pauseNode: (runId: string, nodeId: string, reason?: string) => Promise<boolean>
  resumeNode: (
    runId: string,
    nodeId: string,
    opts?: { acknowledgeUnverifiedWorkspace?: boolean }
  ) => Promise<boolean>
  forceExecuteNode: (
    runId: string,
    nodeId: string,
    opts?: { reason?: string; ignoreUpstreamErrors?: boolean; resetDownstream?: boolean }
  ) => Promise<boolean>
  skipNode: (runId: string, nodeId: string, reason?: string) => Promise<boolean>
  retryNode: (
    runId: string,
    nodeId: string,
    opts?: { abortIfRunning?: boolean; overridePrompt?: string; resetDownstream?: boolean }
  ) => Promise<boolean>
  updateNodeConfig: (
    runId: string,
    nodeId: string,
    patch: {
      cliId: WorkflowCliId
      customCommandRef?: string | null
      model: string | null
      effort: WorkflowEffort
      prompt?: string
      mcpPolicy?: NodeMcpPolicy
      pinnedSkills?: string[]
    }
  ) => Promise<boolean>
  injectNodePrompt: (
    runId: string,
    nodeId: string,
    opts: {
      instruction: string
      attachments?: DraftAttachment[]
      deliveryMode: InjectionDeliveryMode
      autoResume?: boolean
      autoResumeOnInterrupted?: boolean
      acknowledgeUnverifiedWorkspace?: boolean
    }
  ) => Promise<boolean>
  dismissSafetyPrompt: () => void
  openApplyModal: (target: ApplyModalTarget) => void
  closeApplyModal: () => void
  openBoardDrawer: (runId: string) => void
  closeBoardDrawer: () => void
  loadRunBoard: (runId: string) => Promise<WorkflowRunBoardResult | null>
  appendBoardEntry: (params: {
    runId: string
    kind: RunBoardEntryKind
    content: string
    pinned?: boolean
  }) => Promise<boolean>
  updateBoardEntry: (params: {
    runId: string
    entryId: string
    pinned?: boolean
    delete?: boolean
  }) => Promise<boolean>
  compactChatContext: (runId: string) => Promise<boolean>
  setWorkbenchMode: (mode: WorkbenchMode) => void
  setSoloChatSearch: (query: string) => void
  setSoloChatMode: (mode: SoloChatMode) => void
  toggleRunPinned: (runId: string, pinned: boolean) => Promise<boolean>
  refreshBlueprintCatalog: () => Promise<void>
  selectBlueprint: (blueprintId: string) => Promise<void>
  startNewBlueprintDraft: (preferredGroupId?: string | null) => void
  discardEmptyBlueprintDraft: () => void
  setBlueprintWorkspaceBinding: (binding: ResolvedWorkspaceBinding) => void
  createBlueprintGroup: (name: string, description?: string) => Promise<boolean>
  updateBlueprintGroup: (
    groupId: string,
    patch: { name?: string; description?: string; sortOrder?: number }
  ) => Promise<boolean>
  deleteBlueprintGroup: (groupId: string) => Promise<boolean>
  createBlueprint: (definition: WorkflowBlueprintDefinition) => Promise<WorkflowBlueprint | null>
  renameBlueprint: (blueprintId: string, name: string) => Promise<boolean>
  moveBlueprintGroup: (blueprintId: string, groupId: string) => Promise<boolean>
  addBlueprintNode: (blueprintId: string, stageId: string) => Promise<boolean>
  addBlueprintStage: (blueprintId: string, insertIndex?: number) => Promise<boolean>
  renameBlueprintStage: (blueprintId: string, stageId: string, title: string) => Promise<boolean>
  removeBlueprintNode: (blueprintId: string, stageId: string, nodeId: string) => Promise<boolean>
  removeBlueprintEmptyStage: (blueprintId: string, stageId: string) => void
  draftBlueprintWithAi: (instruction: string) => Promise<boolean>
  previewAdjustBlueprintWithAi: (blueprintId: string, instruction: string) => Promise<boolean>
  applyBlueprintAiPreview: () => Promise<boolean>
  clearBlueprintAiPreview: () => void
  cancelBlueprintAiPlan: () => Promise<void>
  updateBlueprintNode: (blueprintId: string, node: BlueprintNode) => Promise<boolean>
  updateBlueprintDefinition: (
    blueprintId: string,
    definition: WorkflowBlueprintDefinition
  ) => Promise<boolean>
  deleteBlueprint: (blueprintId: string) => Promise<boolean>
  restoreBuiltinBlueprints: () => Promise<boolean>
  runBlueprint: (
    blueprintId: string,
    inputs: Record<string, string>,
    repoPath?: string | null,
    session?: { continueFromRunId?: string; replyToRunId?: string }
  ) => Promise<boolean>
  loadBlueprintRuns: (blueprintId: string) => Promise<void>
  selectBlueprintRun: (blueprintId: string, runId: string | null) => Promise<void>
  setBlueprintRunHistoryOpen: (open: boolean) => void
  openBlueprintNodeDrawer: (nodeId: string, tab?: BlueprintNodeDrawerTab) => void
  closeBlueprintNodeDrawer: () => void
  setBlueprintNodeDrawerTab: (tab: BlueprintNodeDrawerTab) => void
  decideBlueprintGate: (
    runId: string,
    nodeId: string,
    decision: 'approve' | 'reject',
    comment?: string
  ) => Promise<boolean>
  distillSoloRunToBlueprint: (runId: string) => Promise<boolean>
  resetForTests: () => void
}
