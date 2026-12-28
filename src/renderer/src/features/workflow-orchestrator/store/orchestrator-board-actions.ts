import type { StoreApi } from 'zustand'
import type {
  RunBoardEntryKind,
  WorkflowErrorCode
} from '../../../../../shared/workflow/workflow-types'
import { createIdempotencyKey, workflowRpcClient } from '../rpc/workflow-rpc-client'
import type { OrchestratorNotice, OrchestratorStore } from './orchestrator-types'

type BoardActionDeps = {
  get: StoreApi<OrchestratorStore>['getState']
  set: StoreApi<OrchestratorStore>['setState']
  withActionGuard: (key: string, fn: () => Promise<boolean>) => Promise<boolean>
  makeNotice: (
    tone: OrchestratorNotice['tone'],
    text: string,
    code?: WorkflowErrorCode
  ) => OrchestratorNotice
}

export function createBoardActions({
  get,
  set,
  withActionGuard,
  makeNotice
}: BoardActionDeps): Pick<
  OrchestratorStore,
  | 'openBoardDrawer'
  | 'closeBoardDrawer'
  | 'loadRunBoard'
  | 'appendBoardEntry'
  | 'updateBoardEntry'
  | 'compactChatContext'
> {
  return {
    openBoardDrawer: (runId) => {
      set({ boardDrawerRunId: runId })
      void get().loadRunBoard(runId)
    },

    closeBoardDrawer: () => set({ boardDrawerRunId: null }),

    loadRunBoard: async (runId) => {
      try {
        const res = await workflowRpcClient.getRunBoard({ runId })
        if (!res) {
          return null
        }
        set((state) => ({
          boardByRunId: { ...state.boardByRunId, [runId]: res }
        }))
        return res
      } catch {
        return null
      }
    },

    appendBoardEntry: async (params: {
      runId: string
      kind: RunBoardEntryKind
      content: string
      pinned?: boolean
    }) => {
      const trimmed = params.content.trim()
      if (!trimmed) {
        return false
      }
      return await withActionGuard(`board_add:${params.runId}`, async () => {
        const res = await workflowRpcClient.appendBoardEntry({
          runId: params.runId,
          kind: params.kind,
          content: trimmed,
          pinned: params.pinned
        })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        await get().loadRunBoard(params.runId)
        return true
      })
    },

    updateBoardEntry: async (params: {
      runId: string
      entryId: string
      pinned?: boolean
      delete?: boolean
    }) => {
      return await withActionGuard(`board_upd:${params.runId}:${params.entryId}`, async () => {
        const res = await workflowRpcClient.updateBoardEntry(params)
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        await get().loadRunBoard(params.runId)
        return true
      })
    },

    compactChatContext: async (runId: string) => {
      return await withActionGuard(`compact_chat:${runId}`, async () => {
        const res = await workflowRpcClient.compactChatContext({
          runId,
          idempotencyKey: createIdempotencyKey('compact')
        })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        await get().loadRunSnapshot(runId, { forceAuthoritative: true })
        await get().loadNodeDetail(runId, res.data.nodeId)
        set({
          notice: makeNotice(
            'success',
            `已精简 ${res.data.compactedTurnCount} 轮对话并开启全新干净上下文`
          )
        })
        return true
      })
    }
  }
}
