import type { StoreApi } from 'zustand'
import type { WorkflowErrorCode } from '../../../../../shared/workflow/workflow-types'
import {
  mergeSoloSnapshot,
  ORCHESTRATOR_HANDOFF_MARK,
  sessionIdFromNativeJournal
} from '../../../../../shared/workflow/structured-session-projection'
import type {
  SoloActiveTurnSnapshot,
  SoloThreadSegmentRecord,
  SoloThreadSnapshot,
  SoloTurnAttachment
} from '../../../../../shared/workflow/workflow-phase6d-types'
import { createIdempotencyKey, workflowRpcClient } from '../rpc/workflow-rpc-client'
import { pickUniqueBlueprintName } from '../utils/blueprint-distill'
import type { OrchestratorNotice, OrchestratorStore, PaneId } from './orchestrator-types'
import {
  cancelOrchestratorNativeTurn,
  disposeOrchestratorSoloSubscriptions,
  dropOrchestratorSoloSubscription,
  orchestratorSoloFence,
  respondOrchestratorNativePrompt,
  retainOrchestratorSoloSubscription,
  sendOrchestratorNativeTurn
} from './orchestrator-structured-solo-client'

const EMPTY_USAGE = {
  inputTokens: null,
  outputTokens: null,
  contextUsedTokens: null,
  contextWindowTokens: null
}

export function disposeAllSoloStreams(): void {
  disposeOrchestratorSoloSubscriptions()
}

type SoloActionDeps = {
  get: StoreApi<OrchestratorStore>['getState']
  set: StoreApi<OrchestratorStore>['setState']
  withActionGuard: (key: string, fn: () => Promise<boolean>) => Promise<boolean>
  makeNotice: (
    tone: OrchestratorNotice['tone'],
    text: string,
    code?: WorkflowErrorCode
  ) => OrchestratorNotice
  bumpPaneEpoch: (paneId: PaneId) => number
  getPaneEpoch: (paneId: PaneId) => number
  releasePaneSendGuard: (paneId: PaneId) => void
  syncStreams: () => void
}

function latestNativeSegment(
  snapshot: SoloThreadSnapshot | undefined
): SoloThreadSegmentRecord | null {
  const segments = snapshot?.segments ?? []
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index]
    if (segment && sessionIdFromNativeJournal(segment.journalRelPath)) {
      return segment
    }
  }
  return null
}

function optimisticTurn(snapshot: SoloThreadSnapshot, message: string): SoloActiveTurnSnapshot {
  const segment = snapshot.segments.at(-1)
  return {
    turnId: `pending_${snapshot.thread.threadId}`,
    clientTurnId: `pending_${snapshot.thread.threadId}`,
    segmentSeq: segment?.seq ?? 1,
    cliId: snapshot.thread.cliId,
    model: snapshot.thread.model,
    effort: snapshot.thread.effort,
    userMessage: message,
    attachments: [],
    assistantText: '',
    toolActions: [],
    usage: { ...EMPTY_USAGE },
    status: 'running',
    pendingApproval: null,
    startedAt: new Date().toISOString(),
    seq: snapshot.latestSeq
  }
}

export function createSoloActions({
  get,
  set,
  withActionGuard,
  makeNotice,
  bumpPaneEpoch,
  getPaneEpoch,
  releasePaneSendGuard,
  syncStreams
}: SoloActionDeps): Pick<
  OrchestratorStore,
  | 'refreshSoloThreads'
  | 'loadSoloThread'
  | 'selectSoloThreadInPane'
  | 'sendSoloNativeMessage'
  | 'cancelSoloThreadTurn'
  | 'resolveSoloThreadApproval'
  | 'updateSoloThreadModel'
  | 'toggleSoloThreadPinned'
  | 'deleteSoloThread'
  | 'distillSoloSourceToBlueprint'
> {
  const publishSnapshot = (threadId: string, snapshot: SoloThreadSnapshot): void => {
    set((state) => ({
      soloSnapshotsByThreadId: { ...state.soloSnapshotsByThreadId, [threadId]: snapshot }
    }))
  }

  const retain = (threadId: string): void => {
    const segment = latestNativeSegment(get().soloSnapshotsByThreadId[threadId])
    if (!segment) {
      return
    }
    retainOrchestratorSoloSubscription({
      threadId,
      segment,
      getSnapshot: () => get().soloSnapshotsByThreadId[threadId],
      publish: (snapshot) => publishSnapshot(threadId, snapshot),
      onSettled: (update) => {
        void workflowRpcClient.settleSoloThread({
          threadId,
          status: update.status,
          ...(update.message ? { message: update.message } : {}),
          detail: update.detail ?? null
        })
        void get().refreshSoloThreads()
      }
    })
  }

  return {
    refreshSoloThreads: async () => {
      set({ soloThreadsLoading: true })
      try {
        const res = await workflowRpcClient.listSoloThreads({ limit: 200 })
        set({ soloThreads: res.threads ?? [], soloThreadsLoading: false })
      } catch {
        set({ soloThreadsLoading: false })
      }
    },

    loadSoloThread: async (threadId) => {
      try {
        const snap = await workflowRpcClient.getSoloThread({ threadId })
        if (!snap) {
          return null
        }
        const merged = mergeSoloSnapshot(get().soloSnapshotsByThreadId[threadId], snap)
        publishSnapshot(threadId, merged)
        retain(threadId)
        return merged
      } catch (err) {
        set({ notice: makeNotice('error', `读取单聊记录失败：${String(err)}`) })
        return null
      }
    },

    selectSoloThreadInPane: async (paneId, threadId) => {
      bumpPaneEpoch(paneId)
      releasePaneSendGuard(paneId)
      set((state) => ({
        notice: null,
        activePaneId: paneId,
        panes: {
          ...state.panes,
          [paneId]: {
            ...state.panes[paneId],
            runId: null,
            soloThreadId: threadId,
            soloSendError: null
          }
        }
      }))
      syncStreams()
      await get().loadSoloThread(threadId)
    },

    sendSoloNativeMessage: async (paneId, message, attachments = [], opts = {}) => {
      const trimmed = message.trim()
      if (!trimmed) {
        return false
      }
      return await withActionGuard(`send_solo:${paneId}`, async () => {
        const stateSnap = get()
        const pane = stateSnap.panes[paneId]
        const capturedEpoch = getPaneEpoch(paneId)
        const targetThreadId = opts.fromLegacyRunId ? null : (pane.soloThreadId ?? null)
        const existingSnap = targetThreadId
          ? stateSnap.soloSnapshotsByThreadId[targetThreadId]
          : null
        const cliId =
          opts.overrideModel?.cliId ?? existingSnap?.thread.cliId ?? pane.draft.singleCliId
        const model =
          opts.overrideModel !== undefined
            ? opts.overrideModel.model
            : (existingSnap?.thread.model ?? pane.draft.singleModel)
        const effort =
          opts.overrideModel !== undefined
            ? opts.overrideModel.effort
            : (existingSnap?.thread.effort ?? pane.draft.singleEffort)
        const workspaceDir =
          existingSnap?.thread.workspaceDir ?? (pane.draft.repoPath.trim() || null)
        const res = await workflowRpcClient.ensureSoloSession({
          threadId: targetThreadId,
          fromLegacyRunId: opts.fromLegacyRunId ?? null,
          message: trimmed,
          cliId: cliId as 'agy' | 'codex' | 'gemini' | 'claude' | 'kiro' | 'cursor' | 'grok',
          model,
          effort,
          workspaceDir,
          openingTurnId: createIdempotencyKey('turn')
        })
        if (!res.ok) {
          set((state) => ({
            panes: {
              ...state.panes,
              [paneId]: {
                ...state.panes[paneId],
                soloSendError: { message: res.message, detail: res.detail ?? null }
              }
            }
          }))
          return false
        }
        const { threadId, sessionId, runtimeFence, handoffPrefix, snapshot } = res.data
        const shown = mergeSoloSnapshot(snapshot, {
          ...snapshot,
          activeTurn: optimisticTurn(snapshot, trimmed)
        })
        set((state) => ({
          panes:
            getPaneEpoch(paneId) === capturedEpoch
              ? {
                  ...state.panes,
                  [paneId]: {
                    ...state.panes[paneId],
                    runId: null,
                    soloThreadId: threadId,
                    soloSendError: null
                  }
                }
              : state.panes,
          soloSnapshotsByThreadId: { ...state.soloSnapshotsByThreadId, [threadId]: shown }
        }))
        retain(threadId)
        const wire = handoffPrefix
          ? `${handoffPrefix}${ORCHESTRATOR_HANDOFF_MARK}${trimmed}`
          : trimmed
        const sent = await sendOrchestratorNativeTurn({
          threadId,
          sessionId,
          runtimeFence,
          text: wire,
          attachments: attachments as SoloTurnAttachment[]
        })
        if (!sent.ok) {
          set((state) => {
            const prev = state.soloSnapshotsByThreadId[threadId]
            return {
              panes: {
                ...state.panes,
                [paneId]: {
                  ...state.panes[paneId],
                  soloSendError: { message: sent.message, detail: sent.detail }
                }
              },
              soloSnapshotsByThreadId: prev
                ? {
                    ...state.soloSnapshotsByThreadId,
                    [threadId]: {
                      ...prev,
                      activeTurn: null,
                      thread: {
                        ...prev.thread,
                        lastStatus: 'error',
                        lastError: {
                          code: 'INTERNAL_ERROR',
                          message: sent.message,
                          detail: sent.detail,
                          recoverable: true
                        }
                      }
                    }
                  }
                : state.soloSnapshotsByThreadId
            }
          })
          void workflowRpcClient.settleSoloThread({
            threadId,
            status: 'error',
            message: sent.detail ?? sent.message,
            detail: sent.detail
          })
          return false
        }
        void get().refreshSoloThreads()
        return true
      })
    },

    cancelSoloThreadTurn: async (threadId) => {
      const segment = latestNativeSegment(get().soloSnapshotsByThreadId[threadId])
      const sessionId = segment ? sessionIdFromNativeJournal(segment.journalRelPath) : null
      if (!sessionId) {
        return false
      }
      const ok = await cancelOrchestratorNativeTurn({
        threadId,
        sessionId,
        runtimeFence: orchestratorSoloFence(threadId)
      })
      if (!ok) {
        set({ notice: makeNotice('error', '停止这次回复失败。') })
        return false
      }
      void get().refreshSoloThreads()
      return true
    },

    resolveSoloThreadApproval: async (threadId, approvalId, decision, optionId) => {
      const snap = get().soloSnapshotsByThreadId[threadId]
      const pending = snap?.activeTurn?.pendingApproval
      const segment = latestNativeSegment(snap)
      const sessionId = segment ? sessionIdFromNativeJournal(segment.journalRelPath) : null
      if (!pending || pending.approvalId !== approvalId || !sessionId) {
        return false
      }
      const res = await respondOrchestratorNativePrompt({
        threadId,
        sessionId,
        runtimeFence: orchestratorSoloFence(threadId),
        approvalId,
        kind: pending.kind,
        decision,
        optionId,
        options: pending.options
      })
      if (!res.ok) {
        set({ notice: makeNotice('error', res.message) })
        return false
      }
      return true
    },

    updateSoloThreadModel: async (threadId, patch) => {
      const res = await workflowRpcClient.updateSoloThreadModel({
        threadId,
        cliId: patch.cliId as 'agy' | 'codex' | 'gemini' | 'claude' | 'kiro' | 'cursor' | 'grok',
        model: patch.model,
        effort: patch.effort
      })
      if (!res.ok) {
        set({ notice: makeNotice('error', res.message, res.code) })
        return false
      }
      const updatedHeader = res.data.thread
      set((state) => {
        const prev = state.soloSnapshotsByThreadId[threadId]
        return {
          soloSnapshotsByThreadId: prev
            ? { ...state.soloSnapshotsByThreadId, [threadId]: { ...prev, thread: updatedHeader } }
            : state.soloSnapshotsByThreadId
        }
      })
      void get().refreshSoloThreads()
      return true
    },

    toggleSoloThreadPinned: async (threadId, pinned) => {
      const res = await workflowRpcClient.setSoloThreadPinned({ threadId, pinned })
      if (!res.ok) {
        set({ notice: makeNotice('error', res.message, res.code) })
        return false
      }
      void get().refreshSoloThreads()
      return true
    },

    deleteSoloThread: async (threadId) =>
      await withActionGuard(`delete_solo:${threadId}`, async () => {
        dropOrchestratorSoloSubscription(threadId)
        const res = await workflowRpcClient.deleteSoloThread({ threadId })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        set((state) => {
          const nextSnaps = { ...state.soloSnapshotsByThreadId }
          delete nextSnaps[threadId]
          const nextSeqs = { ...state.soloLastSeqByThreadId }
          delete nextSeqs[threadId]
          const clearPane = (p: OrchestratorStore['panes']['primary']) =>
            p.soloThreadId === threadId ? { ...p, soloThreadId: null } : p
          return {
            soloSnapshotsByThreadId: nextSnaps,
            soloLastSeqByThreadId: nextSeqs,
            panes: {
              primary: clearPane(state.panes.primary),
              secondary: clearPane(state.panes.secondary)
            }
          }
        })
        await get().refreshSoloThreads()
        return true
      }),

    distillSoloSourceToBlueprint: async (source) => {
      const currentBp = get().blueprints.find((b) => b.blueprintId === get().selectedBlueprintId)
      const groupId = currentBp?.groupId
      const res = await workflowRpcClient.distillSolo({ source, groupId })
      if (!res.ok) {
        set({ notice: makeNotice('error', res.message, res.code) })
        return false
      }
      const def = res.data.definition
      const created = await get().createBlueprint({
        ...def,
        name: pickUniqueBlueprintName(
          def.name,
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
