import type { StoreApi } from 'zustand'
import type { WorkflowCliId } from '../../../../../shared/workflow/workflow-types'
import { loadLastWorkspaceBinding, saveLastWorkspaceBinding } from '../utils/workspace-probe'
import {
  buildDraftFromSnapshot,
  createDefaultDraft,
  createDraftNode,
  normalizeStagesForAppend,
  removeDraftStageNode,
  reorderDraftStages,
  updateDraftStageNode
} from './orchestrator-draft-helpers'
import {
  appendNodeToStage,
  insertStageAtIndex,
  moveNodeAcrossStages,
  resolveDefaultModelForCli,
  splitNodeIntoNewStage,
  toggleIncomingStageEdgeMode
} from './orchestrator-stage-dnd'
import type {
  DraftStage,
  OrchestratorStore,
  PaneId,
  WorkspaceDraftConfig
} from './orchestrator-types'

function pruneDraftPlanMetadata(
  prevDraft: WorkspaceDraftConfig,
  nextStages: DraftStage[]
): Pick<WorkspaceDraftConfig, 'draftGoal' | 'title' | 'plannedNodeIds'> {
  const remainingIds = new Set(nextStages.flatMap((s) => s.nodes.map((n) => n.localId)))
  if (remainingIds.size === 0) {
    return { draftGoal: '', title: '', plannedNodeIds: [] }
  }
  const prevPlanned = prevDraft.plannedNodeIds
  if (prevPlanned.length > 0) {
    const keptPlanned = prevPlanned.filter((id) => remainingIds.has(id))
    if (keptPlanned.length === 0) {
      return { draftGoal: '', title: '', plannedNodeIds: [] }
    }
    return {
      draftGoal: prevDraft.draftGoal,
      title: prevDraft.title,
      plannedNodeIds: keptPlanned
    }
  }
  return {
    draftGoal: prevDraft.draftGoal,
    title: prevDraft.title,
    plannedNodeIds: prevPlanned
  }
}

type DraftActionDeps = {
  get: StoreApi<OrchestratorStore>['getState']
  set: StoreApi<OrchestratorStore>['setState']
  bumpPaneEpoch: (paneId: PaneId) => number
  releasePaneSendGuard: (paneId: PaneId) => void
  syncStreams: () => void
}

export function createDraftActions({
  get,
  set,
  bumpPaneEpoch,
  releasePaneSendGuard,
  syncStreams
}: DraftActionDeps): Pick<
  OrchestratorStore,
  | 'startNewDraftInPane'
  | 'syncPaneDraftFromSnapshot'
  | 'updatePaneDraft'
  | 'setRunTrackExpanded'
  | 'addCliToDraft'
  | 'insertDraftStageAt'
  | 'addNodeToDraftStage'
  | 'moveDraftNodeToStage'
  | 'splitDraftNodeToStage'
  | 'toggleStageEdgeTransfer'
  | 'updateDraftNode'
  | 'removeDraftNode'
  | 'clearDraftTrack'
  | 'moveDraftStage'
> {
  return {
    startNewDraftInPane: (paneId, mode = 'single_chat') => {
      bumpPaneEpoch(paneId)
      releasePaneSendGuard(paneId)
      void get().cancelPlanInPane(paneId)
      const onlineCli =
        (get().clis.find((c) => c.adapterRegistered && c.online)?.id as
          | WorkflowCliId
          | undefined) ?? 'codex'
      const defaultModel = resolveDefaultModelForCli(onlineCli, get().clis)
      const currentDraft = get().panes[paneId].draft
      const savedProject = loadLastWorkspaceBinding()
      const inheritedProject =
        savedProject ??
        (currentDraft.workspacePolicy !== 'none' && currentDraft.repoPath.trim()
          ? {
              workspacePolicy: currentDraft.workspacePolicy,
              workspaceLabel: currentDraft.workspaceLabel,
              repoPath: currentDraft.repoPath,
              baseRef: currentDraft.baseRef
            }
          : null)
      const fresh = createDefaultDraft(mode, onlineCli, defaultModel)
      set((state) => ({
        notice: null,
        activePaneId: paneId,
        panes: {
          ...state.panes,
          [paneId]: {
            paneId,
            runId: null,
            soloThreadId: null,
            draftSyncedFromRunId: null,
            draft: {
              ...fresh,
              ...inheritedProject
            }
          }
        }
      }))
      syncStreams()
    },

    syncPaneDraftFromSnapshot: (paneId, snapshot) =>
      set((state) => {
        const pane = state.panes[paneId]
        if (pane.draftSyncedFromRunId === snapshot.run.runId) {
          return state
        }
        return {
          panes: {
            ...state.panes,
            [paneId]: {
              ...pane,
              draftSyncedFromRunId: snapshot.run.runId,
              draft: buildDraftFromSnapshot(snapshot)
            }
          }
        }
      }),

    updatePaneDraft: (paneId, patch) => {
      void get().cancelPlanInPane(paneId)
      const prevDraft = get().panes[paneId].draft
      const nextPolicy = patch.workspacePolicy ?? prevDraft.workspacePolicy
      const nextRepoPath = patch.repoPath ?? prevDraft.repoPath
      if (
        (patch.repoPath !== undefined || patch.workspacePolicy !== undefined) &&
        nextPolicy !== 'none' &&
        nextRepoPath.trim()
      ) {
        saveLastWorkspaceBinding({
          workspacePolicy: nextPolicy,
          workspaceLabel: patch.workspaceLabel ?? prevDraft.workspaceLabel,
          repoPath: nextRepoPath,
          baseRef: patch.baseRef ?? prevDraft.baseRef
        })
      }
      set((state) => {
        const curDraft = state.panes[paneId].draft
        const pruned =
          patch.stages !== undefined && patch.draftGoal === undefined
            ? pruneDraftPlanMetadata(curDraft, patch.stages)
            : {}
        return {
          panes: {
            ...state.panes,
            [paneId]: {
              ...state.panes[paneId],
              draft: {
                ...curDraft,
                ...patch,
                ...pruned
              }
            }
          }
        }
      })
    },

    setRunTrackExpanded: (runId, expanded) =>
      set((state) => ({
        trackExpandedByRunId: { ...state.trackExpandedByRunId, [runId]: expanded }
      })),

    addCliToDraft: (paneId, cliId, placement = 'new_stage') => {
      bumpPaneEpoch(paneId)
      void get().cancelPlanInPane(paneId)
      const model = resolveDefaultModelForCli(cliId, get().clis)
      set((state) => {
        const pane = state.panes[paneId]
        return {
          panes: {
            ...state.panes,
            [paneId]: {
              ...pane,
              runId: null,
              draft: {
                ...pane.draft,
                mode: 'dag_workflow',
                orchestrationMode: 'plan',
                stages: normalizeStagesForAppend(pane.draft.stages, cliId, placement, model)
              }
            }
          }
        }
      })
      syncStreams()
    },

    insertDraftStageAt: (paneId, slotIndex, cliId) => {
      void get().cancelPlanInPane(paneId)
      const model = resolveDefaultModelForCli(cliId, get().clis)
      const node = createDraftNode(cliId, { model })
      set((state) => {
        const pane = state.panes[paneId]
        return {
          panes: {
            ...state.panes,
            [paneId]: {
              ...pane,
              draft: {
                ...pane.draft,
                mode: 'dag_workflow',
                orchestrationMode: 'plan',
                stages: insertStageAtIndex(pane.draft.stages, slotIndex, node)
              }
            }
          }
        }
      })
    },

    addNodeToDraftStage: (paneId, stageId, cliId) => {
      void get().cancelPlanInPane(paneId)
      const model = resolveDefaultModelForCli(cliId, get().clis)
      const node = createDraftNode(cliId, { model })
      set((state) => {
        const pane = state.panes[paneId]
        return {
          panes: {
            ...state.panes,
            [paneId]: {
              ...pane,
              draft: {
                ...pane.draft,
                mode: 'dag_workflow',
                orchestrationMode: 'plan',
                stages: appendNodeToStage(pane.draft.stages, stageId, node)
              }
            }
          }
        }
      })
    },

    moveDraftNodeToStage: (paneId, fromStageId, localId, toStageId) => {
      void get().cancelPlanInPane(paneId)
      set((state) => {
        const pane = state.panes[paneId]
        return {
          panes: {
            ...state.panes,
            [paneId]: {
              ...pane,
              draft: {
                ...pane.draft,
                stages: moveNodeAcrossStages(pane.draft.stages, fromStageId, localId, toStageId)
              }
            }
          }
        }
      })
    },

    splitDraftNodeToStage: (paneId, fromStageId, localId, slotIndex) => {
      void get().cancelPlanInPane(paneId)
      set((state) => {
        const pane = state.panes[paneId]
        return {
          panes: {
            ...state.panes,
            [paneId]: {
              ...pane,
              draft: {
                ...pane.draft,
                stages: splitNodeIntoNewStage(pane.draft.stages, fromStageId, localId, slotIndex)
              }
            }
          }
        }
      })
    },

    toggleStageEdgeTransfer: (paneId, stageId) => {
      void get().cancelPlanInPane(paneId)
      set((state) => {
        const pane = state.panes[paneId]
        return {
          panes: {
            ...state.panes,
            [paneId]: {
              ...pane,
              draft: {
                ...pane.draft,
                stages: toggleIncomingStageEdgeMode(pane.draft.stages, stageId)
              }
            }
          }
        }
      })
    },

    updateDraftNode: (paneId, stageId, localId, patch) => {
      void get().cancelPlanInPane(paneId)
      set((state) => {
        const pane = state.panes[paneId]
        return {
          panes: {
            ...state.panes,
            [paneId]: {
              ...pane,
              draft: {
                ...pane.draft,
                stages: updateDraftStageNode(pane.draft.stages, stageId, localId, patch)
              }
            }
          }
        }
      })
    },

    removeDraftNode: (paneId, stageId, localId) => {
      void get().cancelPlanInPane(paneId)
      set((state) => {
        const pane = state.panes[paneId]
        const nextStages = removeDraftStageNode(pane.draft.stages, stageId, localId)
        const pruned = pruneDraftPlanMetadata(pane.draft, nextStages)
        return {
          panes: {
            ...state.panes,
            [paneId]: {
              ...pane,
              draft: {
                ...pane.draft,
                ...pruned,
                stages: nextStages
              }
            }
          }
        }
      })
    },

    clearDraftTrack: (paneId) => {
      void get().cancelPlanInPane(paneId)
      set((state) => {
        const pane = state.panes[paneId]
        return {
          panes: {
            ...state.panes,
            [paneId]: {
              ...pane,
              draft: {
                ...pane.draft,
                title: '',
                draftGoal: '',
                plannedNodeIds: [],
                stages: []
              }
            }
          }
        }
      })
    },

    moveDraftStage: (paneId, stageId, direction) => {
      void get().cancelPlanInPane(paneId)
      set((state) => {
        const pane = state.panes[paneId]
        return {
          panes: {
            ...state.panes,
            [paneId]: {
              ...pane,
              draft: {
                ...pane.draft,
                stages: reorderDraftStages(pane.draft.stages, stageId, direction)
              }
            }
          }
        }
      })
    }
  }
}
