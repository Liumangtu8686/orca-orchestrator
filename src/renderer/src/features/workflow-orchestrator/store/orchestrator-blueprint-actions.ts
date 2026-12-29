import type { StoreApi } from 'zustand'
import {
  UNGROUPED_BLUEPRINT_GROUP_ID,
  type WorkflowBlueprintDefinition,
  type WorkflowErrorCode
} from '../../../../../shared/workflow/workflow-types'
import { createIdempotencyKey, workflowRpcClient } from '../rpc/workflow-rpc-client'
import {
  createEmptyDraftBlueprint,
  distillRunSnapshotToBlueprint,
  DRAFT_BLUEPRINT_ID,
  pickUniqueBlueprintName
} from '../utils/blueprint-distill'
import {
  clearBlueprintWorkspaceBinding,
  saveBlueprintWorkspaceBinding
} from '../utils/workspace-probe'
import {
  createBlueprintEditActions,
  mergeStagesWithEmptySlots,
  resetBlueprintActionQueues
} from './orchestrator-blueprint-edit-actions'
import type { OrchestratorNotice, OrchestratorStore } from './orchestrator-types'

export { mergeStagesWithEmptySlots, resetBlueprintActionQueues }

type BlueprintActionDeps = {
  get: StoreApi<OrchestratorStore>['getState']
  set: StoreApi<OrchestratorStore>['setState']
  withActionGuard: (key: string, fn: () => Promise<boolean>) => Promise<boolean>
  makeNotice: (
    tone: OrchestratorNotice['tone'],
    text: string,
    code?: WorkflowErrorCode
  ) => OrchestratorNotice
  syncStreams: () => void
}

export function createBlueprintActions({
  get,
  set,
  withActionGuard,
  makeNotice,
  syncStreams
}: BlueprintActionDeps): ReturnType<typeof createBlueprintEditActions> &
  Pick<
    OrchestratorStore,
    | 'setWorkbenchMode'
    | 'setSoloChatSearch'
    | 'setSoloChatMode'
    | 'toggleRunPinned'
    | 'refreshBlueprintCatalog'
    | 'selectBlueprint'
    | 'startNewBlueprintDraft'
    | 'discardEmptyBlueprintDraft'
    | 'setBlueprintWorkspaceBinding'
    | 'createBlueprintGroup'
    | 'updateBlueprintGroup'
    | 'deleteBlueprintGroup'
    | 'createBlueprint'
    | 'deleteBlueprint'
    | 'runBlueprint'
    | 'loadBlueprintRuns'
    | 'selectBlueprintRun'
    | 'setBlueprintRunHistoryOpen'
    | 'openBlueprintNodeDrawer'
    | 'closeBlueprintNodeDrawer'
    | 'setBlueprintNodeDrawerTab'
    | 'decideBlueprintGate'
    | 'distillSoloRunToBlueprint'
  > {
  const editActions = createBlueprintEditActions({ get, set, makeNotice })

  return {
    ...editActions,

    setWorkbenchMode: (mode) => {
      if (mode === 'solo') {
        const state = get()
        if (state.blueprintAiPlanning) {
          void get().cancelBlueprintAiPlan()
        }
        const emptyDraft = Boolean(state.draftBlueprint && state.draftBlueprint.stages.length === 0)
        set((prev) => ({
          workbenchMode: mode,
          blueprintRunHistoryOpen: false,
          ...(emptyDraft
            ? {
                draftBlueprint: null,
                blueprintAiPreview: null,
                selectedBlueprintId:
                  prev.selectedBlueprintId === DRAFT_BLUEPRINT_ID
                    ? (prev.blueprints[0]?.blueprintId ?? null)
                    : prev.selectedBlueprintId
              }
            : {})
        }))
        syncStreams()
        return
      }
      set({ workbenchMode: mode })
      if (mode === 'orchestrate') {
        const state = get()
        if (state.blueprints.length === 0 && !state.blueprintsLoading && !state.draftBlueprint) {
          void get().refreshBlueprintCatalog()
        } else if (state.selectedBlueprintId && state.selectedBlueprintId !== DRAFT_BLUEPRINT_ID) {
          void get().loadBlueprintRuns(state.selectedBlueprintId)
        }
      }
      syncStreams()
    },

    setSoloChatSearch: (query) => set({ soloChatSearch: query }),
    setSoloChatMode: (mode) => set({ soloChatMode: mode }),

    toggleRunPinned: async (runId, pinned) =>
      await withActionGuard(`pin:${runId}`, async () => {
        const res = await workflowRpcClient.setRunPinned({ runId, pinned })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        set((state) => ({
          runs: state.runs.map((r) => (r.runId === runId ? { ...r, pinned } : r))
        }))
        void get().refreshRuns()
        return true
      }),

    refreshBlueprintCatalog: async () => {
      set({ blueprintsLoading: true })
      try {
        const [groupRes, bpRes] = await Promise.all([
          workflowRpcClient.listBlueprintGroups(),
          workflowRpcClient.listBlueprints({})
        ])
        const groups = groupRes.groups ?? []
        const fetchedBlueprints = bpRes.blueprints ?? []
        const state = get()
        const existingById = new Map(state.blueprints.map((b) => [b.blueprintId, b]))
        const blueprints = fetchedBlueprints.map((fetched) => {
          const local = existingById.get(fetched.blueprintId)
          return local && local.revision > fetched.revision ? local : fetched
        })
        const currentSelected = state.selectedBlueprintId
        const keepingDraft = currentSelected === DRAFT_BLUEPRINT_ID && Boolean(state.draftBlueprint)
        const stillExists = currentSelected
          ? blueprints.some((b) => b.blueprintId === currentSelected)
          : false
        const nextSelectedId = keepingDraft
          ? DRAFT_BLUEPRINT_ID
          : stillExists
            ? currentSelected
            : (blueprints[0]?.blueprintId ?? null)

        set({
          blueprintGroups: groups,
          blueprints,
          blueprintsLoading: false,
          selectedBlueprintId: nextSelectedId
        })
        if (nextSelectedId && nextSelectedId !== DRAFT_BLUEPRINT_ID) {
          await get().loadBlueprintRuns(nextSelectedId)
        }
      } catch (err) {
        set({
          blueprintsLoading: false,
          notice: makeNotice('error', err instanceof Error ? err.message : '加载工作模式目录失败')
        })
      }
    },

    selectBlueprint: async (blueprintId) => {
      if (blueprintId === DRAFT_BLUEPRINT_ID) {
        set({
          selectedBlueprintId: DRAFT_BLUEPRINT_ID,
          selectedBlueprintNodeId: null,
          blueprintRunHistoryOpen: false,
          blueprintAiPreview: null,
          blueprintAutoSaveStatus: 'idle'
        })
        syncStreams()
        return
      }
      if (get().blueprintAiPlanning && get().blueprintAiPlanning?.blueprintId !== blueprintId) {
        void get().cancelBlueprintAiPlan()
      }
      const prevDraft = get().draftBlueprint
      const shouldDropDraft = Boolean(prevDraft && prevDraft.stages.length === 0)
      set((state) => ({
        draftBlueprint: shouldDropDraft ? null : state.draftBlueprint,
        selectedBlueprintId: blueprintId,
        selectedBlueprintNodeId: null,
        blueprintRunHistoryOpen: false,
        blueprintAiPreview: null,
        blueprintAutoSaveStatus: 'idle',
        activeBlueprintRunIdByBlueprintId: {
          ...state.activeBlueprintRunIdByBlueprintId,
          [blueprintId]: null
        }
      }))
      await get().loadBlueprintRuns(blueprintId)
      syncStreams()
    },

    startNewBlueprintDraft: (preferredGroupId) => {
      const state = get()
      if (state.draftBlueprint && state.draftBlueprint.stages.length === 0) {
        set({
          workbenchMode: 'orchestrate',
          selectedBlueprintId: DRAFT_BLUEPRINT_ID,
          selectedBlueprintNodeId: null,
          blueprintRunHistoryOpen: false,
          blueprintAiPreview: null
        })
        return
      }
      const currentBp = state.blueprints.find((b) => b.blueprintId === state.selectedBlueprintId)
      const resolvedGroupId =
        preferredGroupId !== undefined && preferredGroupId !== null
          ? preferredGroupId
          : currentBp && state.blueprintGroups.some((g) => g.groupId === currentBp.groupId)
            ? currentBp.groupId
            : UNGROUPED_BLUEPRINT_GROUP_ID
      set({
        workbenchMode: 'orchestrate',
        draftBlueprint: createEmptyDraftBlueprint(
          resolvedGroupId,
          state.blueprints.map((b) => b.name)
        ),
        selectedBlueprintId: DRAFT_BLUEPRINT_ID,
        selectedBlueprintNodeId: null,
        blueprintRunHistoryOpen: false,
        blueprintAiPreview: null,
        blueprintAutoSaveStatus: 'idle'
      })
      syncStreams()
    },

    discardEmptyBlueprintDraft: () => {
      const state = get()
      if (!state.draftBlueprint || state.draftBlueprint.stages.length > 0) {
        return
      }
      set({
        draftBlueprint: null,
        selectedBlueprintId:
          state.selectedBlueprintId === DRAFT_BLUEPRINT_ID
            ? (state.blueprints[0]?.blueprintId ?? null)
            : state.selectedBlueprintId
      })
    },

    setBlueprintWorkspaceBinding: (binding) => {
      if (binding.workspacePolicy === 'none' || !binding.repoPath.trim()) {
        clearBlueprintWorkspaceBinding()
        set({
          blueprintWorkspaceBinding: {
            workspacePolicy: 'none',
            workspaceLabel: '',
            repoPath: '',
            baseRef: 'HEAD'
          }
        })
        return
      }
      saveBlueprintWorkspaceBinding(binding)
      set({ blueprintWorkspaceBinding: binding })
    },

    createBlueprintGroup: async (name, description = '') => {
      const trimmed = name.trim()
      if (!trimmed) {
        set({ notice: makeNotice('warning', '请输入分组名称。') })
        return false
      }
      const res = await workflowRpcClient.createBlueprintGroup({
        name: trimmed,
        description: description.trim()
      })
      if (!res.ok) {
        set({ notice: makeNotice('error', res.message, res.code) })
        return false
      }
      set({ notice: makeNotice('success', `已新建分组「${res.data.group.name}」`) })
      await get().refreshBlueprintCatalog()
      return true
    },

    updateBlueprintGroup: async (groupId, patch) => {
      const res = await workflowRpcClient.updateBlueprintGroup({ groupId, ...patch })
      if (!res.ok) {
        set({ notice: makeNotice('error', res.message, res.code) })
        return false
      }
      await get().refreshBlueprintCatalog()
      return true
    },

    deleteBlueprintGroup: async (groupId) => {
      const res = await workflowRpcClient.deleteBlueprintGroup({ groupId })
      if (!res.ok) {
        set({ notice: makeNotice('error', res.message, res.code) })
        return false
      }
      set({ notice: makeNotice('success', '已删除分组') })
      await get().refreshBlueprintCatalog()
      return true
    },

    createBlueprint: async (definition: WorkflowBlueprintDefinition) => {
      const res = await workflowRpcClient.createBlueprint(definition)
      if (!res.ok) {
        set({ notice: makeNotice('error', res.message, res.code) })
        return null
      }
      const created = res.data.blueprint
      set((state) => ({
        draftBlueprint: null,
        blueprints: state.blueprints.some((b) => b.blueprintId === created.blueprintId)
          ? state.blueprints.map((b) => (b.blueprintId === created.blueprintId ? created : b))
          : [...state.blueprints, created],
        selectedBlueprintId: created.blueprintId,
        selectedBlueprintNodeId: null,
        blueprintRunHistoryOpen: false,
        blueprintAiPreview: null,
        blueprintAutoSaveStatus: 'saved',
        activeBlueprintRunIdByBlueprintId: {
          ...state.activeBlueprintRunIdByBlueprintId,
          [created.blueprintId]: null
        }
      }))
      return created
    },

    deleteBlueprint: async (blueprintId) => {
      if (blueprintId === DRAFT_BLUEPRINT_ID) {
        get().discardEmptyBlueprintDraft()
        return true
      }
      const res = await workflowRpcClient.deleteBlueprint({ blueprintId })
      if (!res.ok) {
        set({ notice: makeNotice('error', res.message, res.code) })
        return false
      }
      set((state) => {
        const nextEmpty = { ...state.blueprintEmptyStagesById }
        delete nextEmpty[blueprintId]
        const nextActive = { ...state.activeBlueprintRunIdByBlueprintId }
        delete nextActive[blueprintId]
        return {
          blueprintEmptyStagesById: nextEmpty,
          activeBlueprintRunIdByBlueprintId: nextActive,
          selectedBlueprintNodeId:
            state.selectedBlueprintId === blueprintId ? null : state.selectedBlueprintNodeId,
          notice: makeNotice('success', '已删除工作模式')
        }
      })
      await get().refreshBlueprintCatalog()
      return true
    },

    runBlueprint: async (blueprintId, inputs, repoPath) =>
      await withActionGuard(`bp_run:${blueprintId}`, async () => {
        const res = await workflowRpcClient.runBlueprint({
          blueprintId,
          inputs,
          repoPath: repoPath?.trim() ? repoPath.trim() : null,
          idempotencyKey: createIdempotencyKey('bprun')
        })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        const { snapshot } = res.data
        set((state) => ({
          activeBlueprintRunIdByBlueprintId: {
            ...state.activeBlueprintRunIdByBlueprintId,
            [blueprintId]: snapshot.run.runId
          },
          blueprintNodeDrawerTab: 'live',
          snapshotsByRunId: {
            ...state.snapshotsByRunId,
            [snapshot.run.runId]: {
              snapshot,
              lastSeq: snapshot.latestSeq,
              liveLogsByNode: {},
              activities: []
            }
          },
          notice: makeNotice('success', `已启动工作流「${snapshot.run.title}」`)
        }))
        syncStreams()
        void get().loadBlueprintRuns(blueprintId)
        return true
      }),

    loadBlueprintRuns: async (blueprintId) => {
      if (blueprintId === DRAFT_BLUEPRINT_ID) {
        return
      }
      try {
        const res = await workflowRpcClient.listBlueprintRuns({ blueprintId, limit: 50, offset: 0 })
        set((state) => ({
          blueprintRunsByBlueprintId: {
            ...state.blueprintRunsByBlueprintId,
            [blueprintId]: res.runs ?? []
          }
        }))
      } catch {
        // Keep previous cached list if transient RPC fails
      }
    },

    selectBlueprintRun: async (blueprintId, runId) => {
      set((state) => ({
        activeBlueprintRunIdByBlueprintId: {
          ...state.activeBlueprintRunIdByBlueprintId,
          [blueprintId]: runId
        },
        blueprintNodeDrawerTab: runId ? 'live' : 'config',
        blueprintRunHistoryOpen: false
      }))
      if (runId) {
        await get().loadRunSnapshot(runId, { forceAuthoritative: true })
        const selectedNodeId = get().selectedBlueprintNodeId
        if (selectedNodeId) {
          void get().loadNodeDetail(runId, selectedNodeId)
        }
      }
      syncStreams()
    },

    setBlueprintRunHistoryOpen: (open) => {
      set({ blueprintRunHistoryOpen: open })
      const bpId = get().selectedBlueprintId
      if (open && bpId && bpId !== DRAFT_BLUEPRINT_ID) {
        void get().loadBlueprintRuns(bpId)
      }
    },

    openBlueprintNodeDrawer: (nodeId, tab) => {
      const state = get()
      const bpId = state.selectedBlueprintId
      const activeRunId = bpId ? state.activeBlueprintRunIdByBlueprintId[bpId] : null
      set({
        selectedBlueprintNodeId: nodeId,
        blueprintNodeDrawerTab: tab ?? (activeRunId ? 'live' : 'config')
      })
      if (activeRunId) {
        void get().loadNodeDetail(activeRunId, nodeId)
      }
    },

    closeBlueprintNodeDrawer: () => set({ selectedBlueprintNodeId: null }),
    setBlueprintNodeDrawerTab: (tab) => set({ blueprintNodeDrawerTab: tab }),

    decideBlueprintGate: async (runId, nodeId, decision, comment) =>
      await withActionGuard(`gate:${runId}:${nodeId}`, async () => {
        const snap = get().snapshotsByRunId[runId]?.snapshot
        const runtime = snap?.nodes.find((n) => n.nodeId === nodeId)
        const res = await workflowRpcClient.decideGate({
          runId,
          nodeId,
          decision,
          comment: comment?.trim() || undefined,
          idempotencyKey: createIdempotencyKey('gate'),
          expectedRevision: runtime?.revision,
          expectedAttemptSeq: runtime?.attemptSeq
        })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        set({
          notice: makeNotice(
            decision === 'approve' ? 'success' : 'warning',
            decision === 'approve' ? '已放行推进下一阶段' : '已附意见驳回，流程已退回上游重做'
          )
        })
        await get().loadRunSnapshot(runId, { forceAuthoritative: true })
        void get().loadNodeDetail(runId, nodeId)
        const bpId = get().selectedBlueprintId
        if (bpId && bpId !== DRAFT_BLUEPRINT_ID) {
          void get().loadBlueprintRuns(bpId)
        }
        return true
      }),

    distillSoloRunToBlueprint: async (runId) => {
      const snap = get().snapshotsByRunId[runId]?.snapshot
      if (!snap) {
        return false
      }
      const currentBp = get().blueprints.find((b) => b.blueprintId === get().selectedBlueprintId)
      const groupId = currentBp?.groupId ?? UNGROUPED_BLUEPRINT_GROUP_ID
      const definition = distillRunSnapshotToBlueprint(snap, groupId, get().clis)
      const created = await get().createBlueprint({
        ...definition,
        name: pickUniqueBlueprintName(
          definition.name,
          get().blueprints.map((b) => b.name)
        )
      })
      if (!created) {
        return false
      }
      set({
        workbenchMode: 'orchestrate',
        notice: makeNotice('success', `已提炼为工作模式「${created.name}」，可继续在画布微调`)
      })
      return true
    }
  }
}
