import type { StoreApi } from 'zustand'
import type { WorkflowErrorCode } from '../../../../../shared/workflow/workflow-types'
import { createIdempotencyKey, workflowRpcClient } from '../rpc/workflow-rpc-client'
import {
  areDraftNodesReady,
  buildDagCreateParams,
  buildDraftFromSnapshot,
  buildSingleChatCreateParams,
  resolveEmptyDispatchFallback
} from './orchestrator-draft-helpers'
import type {
  DraftAttachment,
  OrchestratorNotice,
  OrchestratorStore,
  PaneId
} from './orchestrator-types'

type RunActionDeps = {
  get: StoreApi<OrchestratorStore>['getState']
  set: StoreApi<OrchestratorStore>['setState']
  withActionGuard: (key: string, fn: () => Promise<boolean>) => Promise<boolean>
  makeNotice: (
    tone: OrchestratorNotice['tone'],
    text: string,
    code?: WorkflowErrorCode
  ) => OrchestratorNotice
  getPaneEpoch: (paneId: PaneId) => number
  syncStreams: () => void
  withInitialAttachmentRefs: (text: string, attachments: DraftAttachment[]) => string
}

export function createRunActions({
  get,
  set,
  withActionGuard,
  makeNotice,
  getPaneEpoch,
  syncStreams,
  withInitialAttachmentRefs
}: RunActionDeps): Pick<
  OrchestratorStore,
  | 'sendSingleChatMessage'
  | 'launchDagWorkflow'
  | 'launchNextDagRound'
  | 'cancelRun'
  | 'deleteRunThread'
> {
  const commitAndStartDagRun = async (
    paneId: PaneId,
    capturedEpoch: number,
    trimmedDispatch: string,
    createParams: ReturnType<typeof buildDagCreateParams>,
    collapsePrevRunId?: string
  ): Promise<boolean> => {
    const created = await workflowRpcClient.createRun(createParams)
    if (!created.ok) {
      set({ notice: makeNotice('error', created.message, created.code) })
      return false
    }
    const { snapshot } = created.data
    set((state) => ({
      trackExpandedByRunId: {
        ...state.trackExpandedByRunId,
        ...(collapsePrevRunId ? { [collapsePrevRunId]: false } : {}),
        [snapshot.run.runId]: false
      },
      panes:
        getPaneEpoch(paneId) === capturedEpoch
          ? {
              ...state.panes,
              [paneId]: {
                ...state.panes[paneId],
                runId: snapshot.run.runId,
                draftSyncedFromRunId: snapshot.run.runId,
                draft: buildDraftFromSnapshot(snapshot)
              }
            }
          : state.panes,
      snapshotsByRunId: {
        ...state.snapshotsByRunId,
        [snapshot.run.runId]: {
          snapshot,
          lastSeq: snapshot.latestSeq,
          liveLogsByNode: {},
          activities: [
            {
              id: `launch_${snapshot.run.runId}`,
              runId: snapshot.run.runId,
              nodeId: null,
              kind: 'lifecycle',
              title:
                snapshot.run.roundIndex > 1
                  ? `启动第 ${snapshot.run.roundIndex} 轮编排`
                  : '启动多模型编排',
              detail: trimmedDispatch,
              createdAt: snapshot.run.createdAt
            }
          ]
        }
      }
    }))
    syncStreams()
    const started = await workflowRpcClient.startRun({
      runId: snapshot.run.runId,
      idempotencyKey: createIdempotencyKey('start')
    })
    if (!started.ok) {
      set({ notice: makeNotice('error', started.message, started.code) })
      return false
    }
    void get().refreshRuns()
    void get().loadRunBoard(snapshot.run.runId)
    return true
  }

  return {
    sendSingleChatMessage: async (paneId, message, attachments = []) => {
      const trimmed = message.trim()
      if (!trimmed) {
        return false
      }
      return await withActionGuard(`send_chat:${paneId}`, async () => {
        const pane = get().panes[paneId]
        const capturedEpoch = getPaneEpoch(paneId)
        if (!pane.runId) {
          const initialPrompt = withInitialAttachmentRefs(trimmed, attachments)
          const created = await workflowRpcClient.createRun(
            buildSingleChatCreateParams(pane.draft, initialPrompt)
          )
          if (!created.ok) {
            set({ notice: makeNotice('error', created.message, created.code) })
            return false
          }
          const { snapshot } = created.data
          set((state) => ({
            panes:
              getPaneEpoch(paneId) === capturedEpoch
                ? {
                    ...state.panes,
                    [paneId]: { ...state.panes[paneId], runId: snapshot.run.runId }
                  }
                : state.panes,
            snapshotsByRunId: {
              ...state.snapshotsByRunId,
              [snapshot.run.runId]: {
                snapshot,
                lastSeq: snapshot.latestSeq,
                liveLogsByNode: {},
                activities: []
              }
            }
          }))
          syncStreams()
          const started = await workflowRpcClient.startRun({
            runId: snapshot.run.runId,
            idempotencyKey: createIdempotencyKey('start')
          })
          if (!started.ok) {
            set({ notice: makeNotice('error', started.message, started.code) })
            return false
          }
          void get().refreshRuns()
          return true
        }

        const targetRunId = pane.runId
        const snap = get().snapshotsByRunId[targetRunId]?.snapshot
        const node = snap?.nodes[0]
        const res = await workflowRpcClient.sendChatMessage({
          runId: targetRunId,
          idempotencyKey: createIdempotencyKey('chat'),
          message: trimmed,
          attachments: attachments.length > 0 ? attachments : undefined,
          deliveryMode: 'graceful_turn_boundary',
          expectedAttemptSeq: node?.attemptSeq,
          expectedRevision: node?.revision
        })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          if (res.code === 'REVISION_CONFLICT' || res.code === 'ATTEMPT_MISMATCH') {
            await get().loadRunSnapshot(targetRunId, { forceAuthoritative: true })
          }
          return false
        }
        await get().loadRunSnapshot(targetRunId, { forceAuthoritative: true })
        if (node) {
          await get().loadNodeDetail(targetRunId, node.nodeId)
        }
        void get().refreshRuns()
        return true
      })
    },

    launchDagWorkflow: async (paneId, dispatchMessage, attachments = []) => {
      const trimmed = dispatchMessage.trim()
      const paneCheck = get().panes[paneId]
      const canLaunchEmpty =
        Boolean(paneCheck.draft.draftGoal.trim()) || areDraftNodesReady(paneCheck.draft.stages)
      if (!trimmed && !canLaunchEmpty) {
        return false
      }
      return await withActionGuard(`launch_dag:${paneId}`, async () => {
        const pane = get().panes[paneId]
        const capturedEpoch = getPaneEpoch(paneId)
        if (pane.draft.stages.every((s) => s.nodes.length === 0)) {
          set({ notice: makeNotice('warning', '请先添加至少 1 个编排节点。') })
          return false
        }
        const { effectiveDispatch, fallbackTitle } = resolveEmptyDispatchFallback(
          pane.draft,
          trimmed
        )
        const dispatchWithAttachments = effectiveDispatch
          ? withInitialAttachmentRefs(effectiveDispatch, attachments)
          : withInitialAttachmentRefs('', attachments)
        return await commitAndStartDagRun(
          paneId,
          capturedEpoch,
          effectiveDispatch || fallbackTitle,
          buildDagCreateParams(pane.draft, dispatchWithAttachments)
        )
      })
    },

    launchNextDagRound: async (paneId, currentRunId, dispatchMessage, attachments = []) => {
      const trimmed = dispatchMessage.trim()
      return await withActionGuard(`launch_dag:${paneId}`, async () => {
        const pane = get().panes[paneId]
        const capturedEpoch = getPaneEpoch(paneId)
        const prevSnap = get().snapshotsByRunId[currentRunId]?.snapshot
        if (!prevSnap) {
          return false
        }
        const baseDraft =
          pane.draftSyncedFromRunId === currentRunId ? pane.draft : buildDraftFromSnapshot(prevSnap)
        const canLaunchEmpty =
          Boolean(baseDraft.draftGoal.trim()) || areDraftNodesReady(baseDraft.stages)
        if (!trimmed && !canLaunchEmpty) {
          return false
        }
        if (baseDraft.stages.every((s) => s.nodes.length === 0)) {
          set({ notice: makeNotice('warning', '请先添加至少 1 个编排节点。') })
          return false
        }
        const { effectiveDispatch, fallbackTitle } = resolveEmptyDispatchFallback(
          baseDraft,
          trimmed
        )
        const dispatchWithAttachments = effectiveDispatch
          ? withInitialAttachmentRefs(effectiveDispatch, attachments)
          : withInitialAttachmentRefs('', attachments)
        return await commitAndStartDagRun(
          paneId,
          capturedEpoch,
          effectiveDispatch || fallbackTitle,
          buildDagCreateParams(baseDraft, dispatchWithAttachments, {
            threadId: prevSnap.run.threadId || prevSnap.run.runId,
            roundIndex: (prevSnap.run.roundIndex || 1) + 1,
            title: prevSnap.run.title
          }),
          currentRunId
        )
      })
    },

    cancelRun: async (runId) =>
      await withActionGuard(`cancel:${runId}`, async () => {
        const res = await workflowRpcClient.cancelRun({
          runId,
          idempotencyKey: createIdempotencyKey('cancel'),
          reason: 'user_cancelled'
        })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        await get().loadRunSnapshot(runId, { forceAuthoritative: true })
        void get().refreshRuns()
        return true
      }),

    deleteRunThread: async (runId, includeThread = true) =>
      await withActionGuard(`delete_run:${runId}`, async () => {
        const res = await workflowRpcClient.deleteRun({ runId, includeThread })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        const deletedIds = new Set(
          res.data.deletedRunIds.length > 0 ? res.data.deletedRunIds : [runId]
        )
        const affectedPanes: { paneId: PaneId; mode: 'single_chat' | 'dag_workflow' }[] = []
        const curState = get()
        for (const pid of ['primary', 'secondary'] as const) {
          const pRunId = curState.panes[pid].runId
          if (pRunId && deletedIds.has(pRunId)) {
            const snapMode = curState.snapshotsByRunId[pRunId]?.snapshot.run.mode
            affectedPanes.push({ paneId: pid, mode: snapMode ?? curState.panes[pid].draft.mode })
          }
        }
        set((state) => {
          const nextSnaps = { ...state.snapshotsByRunId }
          const nextBoards = { ...state.boardByRunId }
          const nextExpanded = { ...state.trackExpandedByRunId }
          for (const id of deletedIds) {
            delete nextSnaps[id]
            delete nextBoards[id]
            delete nextExpanded[id]
          }
          const nextDetails: typeof state.nodeDetailsByKey = {}
          for (const [key, val] of Object.entries(state.nodeDetailsByKey)) {
            const ownerRun = key.split('::')[0]
            if (!deletedIds.has(ownerRun)) {
              nextDetails[key] = val
            }
          }
          return {
            runs: state.runs.filter((r) => !deletedIds.has(r.runId)),
            runsTotal: Math.max(0, state.runsTotal - deletedIds.size),
            snapshotsByRunId: nextSnaps,
            boardByRunId: nextBoards,
            trackExpandedByRunId: nextExpanded,
            nodeDetailsByKey: nextDetails,
            boardDrawerRunId:
              state.boardDrawerRunId && deletedIds.has(state.boardDrawerRunId)
                ? null
                : state.boardDrawerRunId,
            inspectorTarget:
              state.inspectorTarget && deletedIds.has(state.inspectorTarget.runId)
                ? null
                : state.inspectorTarget,
            applyModalTarget:
              state.applyModalTarget && deletedIds.has(state.applyModalTarget.runId)
                ? null
                : state.applyModalTarget
          }
        })
        for (const affected of affectedPanes) {
          get().startNewDraftInPane(affected.paneId, affected.mode)
        }
        syncStreams()
        void get().refreshRuns()
        return true
      })
  }
}
