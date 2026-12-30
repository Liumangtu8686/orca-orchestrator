import { create } from 'zustand'
import type { WorkflowErrorCode } from '../../../../../shared/workflow/workflow-types'
import { workflowRpcClient } from '../rpc/workflow-rpc-client'
import {
  clearBlueprintWorkspaceBinding,
  clearLastWorkspaceBinding,
  loadBlueprintWorkspaceBinding,
  loadLastWorkspaceBinding
} from '../utils/workspace-probe'
import { pickDefaultAiTarget } from '../utils/blueprint-distill'
import { createDefaultDraft, groupRunNodesIntoStages } from './orchestrator-draft-helpers'
import { createOrchestratorActionGuard } from './orchestrator-action-guard'
import { createAutonomousActions } from './orchestrator-autonomous-actions'
import {
  createBlueprintActions,
  resetBlueprintActionQueues
} from './orchestrator-blueprint-actions'
import { createBoardActions } from './orchestrator-board-actions'
import { createDraftActions } from './orchestrator-draft-actions'
import {
  createNodeActions,
  nodeDetailKey,
  resetNodeDetailGenerations
} from './orchestrator-node-actions'
import { createPlanTemplateActions } from './orchestrator-plan-template-actions'
import { omitPendingRunDeletes, resetOptimisticDeletes } from './orchestrator-optimistic-deletes'
import { createRunActions } from './orchestrator-run-actions'
import { createSoloActions, disposeAllSoloStreams } from './orchestrator-solo-actions'
import { syncPanesFromSnapshotDiff } from './orchestrator-run-helpers'
import { disposeAllRunStreams, syncDesiredRunStreams } from './orchestrator-subscriptions'
import type {
  OrchestratorNotice,
  OrchestratorStore,
  OrchestratorStoreData,
  PaneId
} from './orchestrator-types'

export { nodeDetailKey, withInitialAttachmentRefs }
export type { OrchestratorStore }

let noticeCounter = 0
const snapshotReqGenByRunId = new Map<string, number>()
const paneEpochByPaneId: Record<PaneId, number> = { primary: 0, secondary: 0 }

function bumpPaneEpoch(paneId: PaneId): number {
  paneEpochByPaneId[paneId] += 1
  return paneEpochByPaneId[paneId]
}

function withInitialAttachmentRefs(
  text: string,
  attachments: { sourcePath: string; displayName: string }[]
): string {
  if (attachments.length === 0) {
    return text
  }
  const refs = attachments.map((a) => `- ${a.displayName} (${a.sourcePath})`).join('\n')
  return `${text}\n\n[附带参考文件]\n${refs}`
}

function makeNotice(
  tone: OrchestratorNotice['tone'],
  text: string,
  code?: WorkflowErrorCode
): OrchestratorNotice {
  noticeCounter += 1
  return { id: `notice_${noticeCounter}`, tone, text, code }
}

function buildInitialState(): OrchestratorStoreData {
  const savedProject = loadLastWorkspaceBinding()
  const savedBlueprintWorkspace = loadBlueprintWorkspaceBinding() ?? {
    workspacePolicy: 'none' as const,
    workspaceLabel: '',
    repoPath: '',
    baseRef: 'HEAD'
  }
  const seedDraft = () => ({
    ...createDefaultDraft('single_chat', 'codex'),
    ...savedProject
  })
  return {
    consoleOpen: true,
    workbenchMode: 'solo',
    soloChatMode: 'autonomous',
    soloChatSearch: '',
    splitView: false,
    activePaneId: 'primary',
    panes: {
      primary: {
        paneId: 'primary',
        runId: null,
        soloThreadId: null,
        draftSyncedFromRunId: null,
        draft: seedDraft()
      },
      secondary: {
        paneId: 'secondary',
        runId: null,
        soloThreadId: null,
        draftSyncedFromRunId: null,
        draft: seedDraft()
      }
    },
    sessionFilter: 'all',
    soloThreads: [],
    soloThreadsLoading: false,
    soloSnapshotsByThreadId: {},
    soloLastSeqByThreadId: {},
    runs: [],
    runsTotal: 0,
    runsLoading: false,
    blueprintGroups: [],
    blueprints: [],
    builtinExamplesRemoved: false,
    blueprintsLoading: false,
    draftBlueprint: null,
    selectedBlueprintId: null,
    blueprintWorkspaceBinding: savedBlueprintWorkspace,
    blueprintEmptyStagesById: {},
    blueprintAiPlanning: null,
    blueprintAiPreview: null,
    blueprintAutoSaveStatus: 'idle',
    activeBlueprintRunIdByBlueprintId: {},
    blueprintRunsByBlueprintId: {},
    blueprintRunHistoryOpen: false,
    selectedBlueprintNodeId: null,
    blueprintNodeDrawerTab: 'config',
    clis: [],
    clisLoading: false,
    clisDetectedAt: null,
    templates: [],
    templatesLoading: false,
    plannerModelPref: null,
    plannerModelEffective: null,
    plannerModelFallbackUsed: false,
    skillsByCwdKey: {},
    skillsLoading: false,
    planningByPaneId: { primary: null, secondary: null },
    snapshotsByRunId: {},
    boardByRunId: {},
    boardDrawerRunId: null,
    trackExpandedByRunId: {},
    nodeDetailsByKey: {},
    nodeDetailLoadingKey: null,
    inspectorTarget: null,
    safetyPrompt: null,
    applyModalTarget: null,
    inFlightActions: {},
    notice: null
  }
}

export const useWorkflowOrchestratorStore = create<OrchestratorStore>((set, get) => {
  const { releaseActionGuard, withActionGuard } = createOrchestratorActionGuard(get, set)

  const subscriptionBridge = {
    getState: () => get(),
    setBundle: (runId: string, bundle: OrchestratorStoreData['snapshotsByRunId'][string]) =>
      set((state) => ({
        panes: syncPanesFromSnapshotDiff(
          state.panes,
          runId,
          state.snapshotsByRunId[runId]?.snapshot,
          bundle.snapshot
        ),
        snapshotsByRunId: { ...state.snapshotsByRunId, [runId]: bundle }
      })),
    loadRunSnapshot: (runId: string, opts?: { forceAuthoritative?: boolean }) =>
      get().loadRunSnapshot(runId, opts),
    refreshRuns: () => get().refreshRuns(),
    loadNodeDetail: (runId: string, nodeId: string) => get().loadNodeDetail(runId, nodeId),
    loadRunBoard: (runId: string) => get().loadRunBoard(runId)
  }

  const nodeActions = createNodeActions({ get, set, withActionGuard, makeNotice })
  const planTemplateActions = createPlanTemplateActions({ get, set, makeNotice })
  const boardActions = createBoardActions({ get, set, withActionGuard, makeNotice })
  const autonomousActions = createAutonomousActions({
    get,
    set,
    withActionGuard,
    makeNotice,
    getPaneEpoch: (paneId) => paneEpochByPaneId[paneId],
    syncStreams: () => syncDesiredRunStreams(subscriptionBridge),
    withInitialAttachmentRefs
  })
  const draftActions = createDraftActions({
    get,
    set,
    bumpPaneEpoch,
    releasePaneSendGuard: (paneId) => {
      releaseActionGuard(`send_solo:${paneId}`)
      releaseActionGuard(`send_chat:${paneId}`)
    },
    syncStreams: () => syncDesiredRunStreams(subscriptionBridge)
  })
  const blueprintActions = createBlueprintActions({
    get,
    set,
    withActionGuard,
    makeNotice,
    syncStreams: () => syncDesiredRunStreams(subscriptionBridge)
  })
  const runActions = createRunActions({
    get,
    set,
    withActionGuard,
    makeNotice,
    getPaneEpoch: (paneId) => paneEpochByPaneId[paneId],
    syncStreams: () => syncDesiredRunStreams(subscriptionBridge),
    withInitialAttachmentRefs
  })
  const soloActions = createSoloActions({
    get,
    set,
    withActionGuard,
    makeNotice,
    bumpPaneEpoch,
    getPaneEpoch: (paneId) => paneEpochByPaneId[paneId],
    releasePaneSendGuard: (paneId) => {
      releaseActionGuard(`send_solo:${paneId}`)
      releaseActionGuard(`send_chat:${paneId}`)
    },
    syncStreams: () => syncDesiredRunStreams(subscriptionBridge)
  })

  return {
    ...buildInitialState(),
    ...nodeActions,
    ...planTemplateActions,
    ...boardActions,
    ...autonomousActions,
    ...draftActions,
    ...blueprintActions,
    ...runActions,
    ...soloActions,

    setConsoleOpen: (open) => {
      set({ consoleOpen: open })
      if (!open) {
        disposeAllRunStreams()
        disposeAllSoloStreams()
      } else {
        void get().refreshRuns()
        void get().refreshSoloThreads()
        void get().refreshClis(false)
        void get().refreshTemplates()
        void get().refreshPlannerModelPref()
        syncDesiredRunStreams(subscriptionBridge)
      }
    },

    toggleConsoleOpen: () => get().setConsoleOpen(!get().consoleOpen),

    setSplitView: (enabled) => {
      set((state) => ({
        splitView: enabled,
        activePaneId: enabled ? state.activePaneId : 'primary'
      }))
      syncDesiredRunStreams(subscriptionBridge)
    },

    setActivePaneId: (paneId) => set({ activePaneId: paneId }),
    setSessionFilter: (filter) => set({ sessionFilter: filter }),
    clearNotice: () => set({ notice: null }),
    setNotice: (notice) => set({ notice: makeNotice(notice.tone, notice.text, notice.code) }),

    refreshRuns: async () => {
      set({ runsLoading: true })
      try {
        const res = await workflowRpcClient.listRuns({ limit: 100, offset: 0 })
        const runs = omitPendingRunDeletes(res.runs)
        set({
          runs,
          runsTotal: Math.max(0, res.total - (res.runs.length - runs.length)),
          runsLoading: false
        })
        void get().refreshSoloThreads()
      } catch (err) {
        set({ runsLoading: false, notice: makeNotice('error', `加载会话列表失败：${String(err)}`) })
      }
    },

    refreshClis: async (forceRefresh = false) => {
      set({ clisLoading: true })
      try {
        const res = await workflowRpcClient.listClis({ refresh: forceRefresh })
        set((state) => {
          const installed = res.clis.filter(
            (c) => c.adapterRegistered && c.installed && c.id !== 'shell' && c.id !== 'custom'
          )
          const cliById = new Map(res.clis.map((c) => [c.id, c]))
          let nextPanes = state.panes
          if (installed.length > 0) {
            const fallback = pickDefaultAiTarget(res.clis)
            const secondaryEntry = installed.find((c) => c.id !== fallback.cliId) ?? installed[0]
            const secondaryTarget = {
              cliId: secondaryEntry.id as typeof fallback.cliId,
              model: secondaryEntry.defaultModel ?? secondaryEntry.availableModels[0]?.id ?? null,
              effort: secondaryEntry.supportedEfforts.includes('medium')
                ? ('medium' as const)
                : (secondaryEntry.supportedEfforts[0] ?? null)
            }
            for (const paneId of Object.keys(state.panes) as PaneId[]) {
              const pane = state.panes[paneId]
              if (pane.runId) {
                continue
              }
              const currentEntry = cliById.get(pane.draft.singleCliId)
              const needSingleFix = Boolean(currentEntry && !currentEntry.installed)
              const isUntouchedDefaultStages =
                !pane.draft.title.trim() && !pane.draft.draftGoal.trim()
              let stagesChanged = false
              const nextStages = isUntouchedDefaultStages
                ? pane.draft.stages.map((stage, sIdx) => ({
                    ...stage,
                    nodes: stage.nodes.map((node) => {
                      if (node.cliId === 'shell' || node.cliId === 'custom') {
                        return node
                      }
                      const nodeEntry = cliById.get(node.cliId)
                      if (!nodeEntry || nodeEntry.installed) {
                        return node
                      }
                      stagesChanged = true
                      const target = sIdx === 0 ? fallback : secondaryTarget
                      return {
                        ...node,
                        cliId: target.cliId,
                        model: target.model,
                        effort: target.effort
                      }
                    })
                  }))
                : pane.draft.stages
              if (needSingleFix || stagesChanged) {
                nextPanes = {
                  ...nextPanes,
                  [paneId]: {
                    ...pane,
                    draft: {
                      ...pane.draft,
                      ...(needSingleFix
                        ? {
                            singleCliId: fallback.cliId,
                            singleModel: fallback.model,
                            singleEffort: fallback.effort
                          }
                        : {}),
                      ...(stagesChanged ? { stages: nextStages } : {})
                    }
                  }
                }
              }
            }
          }
          return {
            clis: res.clis,
            clisDetectedAt: res.detectedAt,
            clisLoading: false,
            panes: nextPanes
          }
        })
        void get().refreshPlannerModelPref()
      } catch (err) {
        set({
          clisLoading: false,
          notice: makeNotice('error', `刷新本地 CLI 雷达失败：${String(err)}`)
        })
      }
    },

    loadRunSnapshot: async (runId, opts = {}) => {
      const nextGen = (snapshotReqGenByRunId.get(runId) ?? 0) + 1
      snapshotReqGenByRunId.set(runId, nextGen)
      try {
        const snapshot = await workflowRpcClient.readSnapshot({ runId })
        if (!snapshot || snapshotReqGenByRunId.get(runId) !== nextGen) {
          return null
        }
        set((state) => {
          const prev = state.snapshotsByRunId[runId]
          if (prev && !opts.forceAuthoritative && snapshot.latestSeq < prev.lastSeq) {
            return state
          }
          return {
            snapshotsByRunId: {
              ...state.snapshotsByRunId,
              [runId]: {
                snapshot,
                lastSeq: snapshot.latestSeq,
                liveLogsByNode: prev?.liveLogsByNode ?? {},
                activities: prev?.activities ?? []
              }
            }
          }
        })
        return snapshot
      } catch (err) {
        if (snapshotReqGenByRunId.get(runId) === nextGen) {
          set({ notice: makeNotice('error', `读取会话快照失败：${String(err)}`) })
        }
        return null
      }
    },

    selectRunInPane: async (paneId, runId) => {
      const epoch = bumpPaneEpoch(paneId)
      void get().cancelPlanInPane(paneId)
      set((state) => {
        const currentPane = state.panes[paneId]
        const keepingSameRun = currentPane.runId === runId
        return {
          notice: null,
          activePaneId: paneId,
          panes: {
            ...state.panes,
            [paneId]: {
              ...currentPane,
              runId,
              soloThreadId: null,
              draftSyncedFromRunId: keepingSameRun ? currentPane.draftSyncedFromRunId : null
            }
          }
        }
      })
      const hydrateRunDetails = async (
        snap: NonNullable<Awaited<ReturnType<OrchestratorStore['loadRunSnapshot']>>>
      ): Promise<void> => {
        if (snap.run.mode === 'single_chat' && snap.nodes[0]) {
          await get().loadNodeDetail(snap.run.runId, snap.nodes[0].nodeId)
        } else if (snap.run.mode === 'dag_workflow') {
          const runtimeById = new Map(snap.nodes.map((n) => [n.nodeId, n]))
          const startedIds = groupRunNodesIntoStages(snap)
            .flat()
            .filter((id) => {
              const status = runtimeById.get(id)?.status
              return status !== undefined && status !== 'Idle'
            })
            .slice(-8)
          await Promise.all(
            startedIds.map((nodeId) => get().loadNodeDetail(snap.run.runId, nodeId))
          )
        }
      }
      const snapshot = await get().loadRunSnapshot(runId, { forceAuthoritative: true })
      if (snapshot && paneEpochByPaneId[paneId] === epoch) {
        if (snapshot.run.mode === 'dag_workflow') {
          get().syncPaneDraftFromSnapshot(paneId, snapshot)
          void get().loadRunBoard(snapshot.run.runId)
        }
        syncDesiredRunStreams(subscriptionBridge)
        await hydrateRunDetails(snapshot)
        const threadId = snapshot.run.threadId || snapshot.run.runId
        const siblingIds = get()
          .runs.filter((r) => (r.threadId || r.runId) === threadId && r.runId !== runId)
          .map((r) => r.runId)
        await Promise.all(
          siblingIds.map(async (sibId) => {
            const sibSnap = await get().loadRunSnapshot(sibId)
            if (sibSnap && paneEpochByPaneId[paneId] === epoch) {
              await hydrateRunDetails(sibSnap)
            }
          })
        )
      }
    },

    syncSubscriptions: () => syncDesiredRunStreams(subscriptionBridge),
    disposeAllSubscriptions: () => {
      disposeAllRunStreams()
      disposeAllSoloStreams()
    },

    openInspector: (target) => {
      set({ inspectorTarget: target })
      syncDesiredRunStreams(subscriptionBridge)
      void get().loadNodeDetail(target.runId, target.nodeId)
    },

    closeInspector: () => {
      set({ inspectorTarget: null })
      syncDesiredRunStreams(subscriptionBridge)
    },

    dismissSafetyPrompt: () => set({ safetyPrompt: null }),
    openApplyModal: (target) => set({ applyModalTarget: target }),
    closeApplyModal: () => set({ applyModalTarget: null }),

    resetForTests: () => {
      disposeAllRunStreams()
      snapshotReqGenByRunId.clear()
      resetNodeDetailGenerations()
      resetBlueprintActionQueues()
      resetOptimisticDeletes()
      paneEpochByPaneId.primary = 0
      paneEpochByPaneId.secondary = 0
      clearLastWorkspaceBinding()
      clearBlueprintWorkspaceBinding()
      set(buildInitialState())
    }
  }
})
