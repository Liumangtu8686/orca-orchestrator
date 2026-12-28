import type { StoreApi } from 'zustand'
import type {
  BlueprintNode,
  WorkflowBlueprintDefinition,
  WorkflowErrorCode
} from '../../../../../shared/workflow/workflow-types'
import { createIdempotencyKey, workflowRpcClient } from '../rpc/workflow-rpc-client'
import { distillRunSnapshotToBlueprint } from '../utils/blueprint-distill'
import type { OrchestratorNotice, OrchestratorStore } from './orchestrator-types'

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
}: BlueprintActionDeps): Pick<
  OrchestratorStore,
  | 'setWorkbenchMode'
  | 'setSoloChatSearch'
  | 'setSoloChatMode'
  | 'toggleRunPinned'
  | 'refreshBlueprintCatalog'
  | 'selectBlueprint'
  | 'createBlueprintGroup'
  | 'updateBlueprintGroup'
  | 'deleteBlueprintGroup'
  | 'createBlueprint'
  | 'updateBlueprintNode'
  | 'updateBlueprintDefinition'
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
  return {
    setWorkbenchMode: (mode) => {
      set({ workbenchMode: mode })
      if (mode === 'orchestrate') {
        const state = get()
        if (state.blueprints.length === 0 && !state.blueprintsLoading) {
          void get().refreshBlueprintCatalog()
        } else if (state.selectedBlueprintId) {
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
        const blueprints = bpRes.blueprints ?? []
        const currentSelected = get().selectedBlueprintId
        const stillExists = currentSelected
          ? blueprints.some((b) => b.blueprintId === currentSelected)
          : false
        const nextSelectedId = stillExists ? currentSelected : (blueprints[0]?.blueprintId ?? null)

        set({
          blueprintGroups: groups,
          blueprints,
          blueprintsLoading: false,
          selectedBlueprintId: nextSelectedId
        })
        if (nextSelectedId) {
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
      set({
        selectedBlueprintId: blueprintId,
        selectedBlueprintNodeId: null,
        blueprintRunHistoryOpen: false
      })
      await get().loadBlueprintRuns(blueprintId)
      const activeRunId = get().activeBlueprintRunIdByBlueprintId[blueprintId]
      if (activeRunId) {
        await get().loadRunSnapshot(activeRunId, { forceAuthoritative: true })
      }
      syncStreams()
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
      set({ notice: makeNotice('success', `已创建工作模式「${created.name}」`) })
      await get().refreshBlueprintCatalog()
      await get().selectBlueprint(created.blueprintId)
      return created
    },

    updateBlueprintNode: async (blueprintId, node: BlueprintNode) =>
      await withActionGuard(`bp_update:${blueprintId}`, async () => {
        const bp = get().blueprints.find((b) => b.blueprintId === blueprintId)
        if (!bp) {
          return false
        }
        const res = await workflowRpcClient.updateBlueprint({
          blueprintId,
          expectedRevision: bp.revision,
          node
        })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        const updated = res.data.blueprint
        set((state) => ({
          blueprints: state.blueprints.map((item) =>
            item.blueprintId === blueprintId ? updated : item
          ),
          notice: makeNotice('success', `已保存节点「${node.title}」，画布已自动重排`)
        }))
        return true
      }),

    updateBlueprintDefinition: async (blueprintId, definition) =>
      await withActionGuard(`bp_update:${blueprintId}`, async () => {
        const bp = get().blueprints.find((b) => b.blueprintId === blueprintId)
        if (!bp) {
          return false
        }
        const res = await workflowRpcClient.updateBlueprint({
          blueprintId,
          expectedRevision: bp.revision,
          definition
        })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        const updated = res.data.blueprint
        set((state) => ({
          blueprints: state.blueprints.map((item) =>
            item.blueprintId === blueprintId ? updated : item
          ),
          notice: makeNotice('success', `已更新工作模式「${updated.name}」`)
        }))
        return true
      }),

    deleteBlueprint: async (blueprintId) => {
      const res = await workflowRpcClient.deleteBlueprint({ blueprintId })
      if (!res.ok) {
        set({ notice: makeNotice('error', res.message, res.code) })
        return false
      }
      set({ notice: makeNotice('success', '已删除工作模式') })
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
      try {
        const res = await workflowRpcClient.listBlueprintRuns({ blueprintId, limit: 50, offset: 0 })
        const list = res.runs ?? []
        const existingActive = get().activeBlueprintRunIdByBlueprintId[blueprintId]
        const nextActive =
          existingActive &&
          (list.some((r) => r.runId === existingActive) ||
            Boolean(get().snapshotsByRunId[existingActive]))
            ? existingActive
            : (list[0]?.runId ?? null)
        set((state) => ({
          blueprintRunsByBlueprintId: {
            ...state.blueprintRunsByBlueprintId,
            [blueprintId]: list
          },
          activeBlueprintRunIdByBlueprintId: {
            ...state.activeBlueprintRunIdByBlueprintId,
            [blueprintId]: nextActive
          }
        }))
        if (nextActive && !get().snapshotsByRunId[nextActive]) {
          await get().loadRunSnapshot(nextActive, { forceAuthoritative: true })
          syncStreams()
        }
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
      if (open && bpId) {
        void get().loadBlueprintRuns(bpId)
      }
    },

    openBlueprintNodeDrawer: (nodeId, tab) => {
      set((state) => ({
        selectedBlueprintNodeId: nodeId,
        blueprintNodeDrawerTab: tab ?? state.blueprintNodeDrawerTab
      }))
      const bpId = get().selectedBlueprintId
      const activeRunId = bpId ? get().activeBlueprintRunIdByBlueprintId[bpId] : null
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
            decision === 'approve' ? '已放行推进下一阶段' : '已附意见驳回，流程沿红轨回流重做'
          )
        })
        await get().loadRunSnapshot(runId, { forceAuthoritative: true })
        void get().loadNodeDetail(runId, nodeId)
        const bpId = get().selectedBlueprintId
        if (bpId) {
          void get().loadBlueprintRuns(bpId)
        }
        return true
      }),

    distillSoloRunToBlueprint: async (runId) => {
      const snap = get().snapshotsByRunId[runId]?.snapshot
      if (!snap) {
        return false
      }
      if (get().blueprintGroups.length === 0) {
        await get().refreshBlueprintCatalog()
      }
      const groupId = get().blueprintGroups[0]?.groupId
      if (!groupId) {
        set({ notice: makeNotice('error', '暂无可用工作模式分组，请先在编排页新建分组。') })
        return false
      }
      const definition = distillRunSnapshotToBlueprint(snap, groupId)
      const created = await get().createBlueprint(definition)
      if (!created) {
        return false
      }
      set({ workbenchMode: 'orchestrate' })
      return true
    }
  }
}
