import type { StoreApi } from 'zustand'
import type { WorkflowErrorCode } from '../../../../../shared/workflow/workflow-types'
import { createIdempotencyKey, workflowRpcClient } from '../rpc/workflow-rpc-client'
import { buildAutonomousCreateParams } from './orchestrator-draft-helpers'
import type {
  DraftAttachment,
  OrchestratorNotice,
  OrchestratorStore,
  PaneId
} from './orchestrator-types'

type AutonomousActionDeps = {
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

export function createAutonomousActions({
  get,
  set,
  withActionGuard,
  makeNotice,
  getPaneEpoch,
  syncStreams,
  withInitialAttachmentRefs
}: AutonomousActionDeps): Pick<
  OrchestratorStore,
  | 'launchAutonomousWorkflow'
  | 'replyAutonomousQuestion'
  | 'resumeAutonomousRun'
  | 'continueAutonomousRun'
  | 'retryAutonomousRun'
  | 'saveAutonomousRunAsTemplate'
  | 'openTemplateInPlanMode'
> {
  return {
    launchAutonomousWorkflow: async (paneId, goal, attachments = []) => {
      const trimmed = goal.trim()
      if (!trimmed) {
        return false
      }
      return await withActionGuard(`launch_auto:${paneId}`, async () => {
        const stateSnap = get()
        const pane = stateSnap.panes[paneId]
        const capturedEpoch = getPaneEpoch(paneId)
        const fallbackOnline =
          (stateSnap.clis.find((c) => c.adapterRegistered && c.online && c.id !== 'shell')?.id as
            | 'codex'
            | 'kiro'
            | 'agy'
            | undefined) ?? 'codex'
        const effectiveCoord = stateSnap.plannerModelEffective ?? stateSnap.plannerModelPref
        const coordinator = {
          cliId: effectiveCoord?.cliId ?? fallbackOnline,
          model: effectiveCoord?.model ?? null,
          effort: effectiveCoord?.effort ?? null
        }
        const goalWithAttachments = withInitialAttachmentRefs(trimmed, attachments)
        const createParams = buildAutonomousCreateParams(
          pane.draft,
          goalWithAttachments,
          coordinator
        )
        const created = await workflowRpcClient.createRun(createParams)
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
                  [paneId]: {
                    ...state.panes[paneId],
                    runId: snapshot.run.runId,
                    draftSyncedFromRunId: snapshot.run.runId
                  }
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
        void get().loadRunBoard(snapshot.run.runId)
        return true
      })
    },

    replyAutonomousQuestion: async (runId, selectedOption, freeText, optionIntent = null) =>
      await withActionGuard(`auto_reply:${runId}`, async () => {
        const res = await workflowRpcClient.replyAutonomous({
          runId,
          idempotencyKey: createIdempotencyKey('reply'),
          selectedOption,
          optionIntent,
          freeText
        })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        await get().loadRunSnapshot(runId, { forceAuthoritative: true })
        void get().loadRunBoard(runId)
        void get().refreshRuns()
        void get().refreshSoloThreads()
        return true
      }),

    resumeAutonomousRun: async (runId, override) =>
      await withActionGuard(`auto_resume:${runId}`, async () => {
        const res = await workflowRpcClient.resumeAutonomous({
          runId,
          idempotencyKey: createIdempotencyKey('resume'),
          ...(override
            ? {
                cliId: override.cliId as
                  | 'agy'
                  | 'codex'
                  | 'gemini'
                  | 'claude'
                  | 'kiro'
                  | 'cursor'
                  | 'grok',
                model: override.model,
                effort: override.effort
              }
            : {})
        })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        await get().loadRunSnapshot(runId, { forceAuthoritative: true })
        void get().refreshRuns()
        void get().refreshSoloThreads()
        return true
      }),

    continueAutonomousRun: async (runId, message) => {
      const trimmed = message.trim()
      if (!trimmed) {
        set({ notice: makeNotice('error', '请先输入要继续的内容。') })
        return false
      }
      const guardKey = `auto_continue:${runId}`
      if (get().inFlightActions[guardKey]) {
        set({ notice: makeNotice('error', '上一次续聊仍在发送，请稍候。') })
        return false
      }
      return await withActionGuard(guardKey, async () => {
        const previous = get().snapshotsByRunId[runId]
        const autonomous = previous?.snapshot.autonomous
        if (previous && autonomous) {
          const snap = previous.snapshot
          const goal = snap.run.spec.autonomousConfig?.goal ?? snap.run.title
          const nextGoal = `${goal}\n\n【用户续聊】\n${trimmed}`.slice(0, 16_000)
          set({
            snapshotsByRunId: {
              ...get().snapshotsByRunId,
              [runId]: {
                ...previous,
                snapshot: {
                  ...snap,
                  run: {
                    ...snap.run,
                    state: 'Running',
                    spec: {
                      ...snap.run.spec,
                      autonomousConfig: snap.run.spec.autonomousConfig
                        ? { ...snap.run.spec.autonomousConfig, goal: nextGoal }
                        : snap.run.spec.autonomousConfig
                    }
                  },
                  autonomous: {
                    ...autonomous,
                    status: 'deciding',
                    failureReason: null,
                    pendingQuestion: null
                  }
                }
              }
            }
          })
        }
        try {
          const res = await workflowRpcClient.resumeAutonomous({
            runId,
            idempotencyKey: createIdempotencyKey('continue'),
            followUp: trimmed
          })
          if (!res.ok) {
            set({ notice: makeNotice('error', res.message, res.code) })
            await get().loadRunSnapshot(runId, { forceAuthoritative: true })
            return false
          }
          await get().loadRunSnapshot(runId, { forceAuthoritative: true })
          void get().loadRunBoard(runId)
          void get().refreshRuns()
          void get().refreshSoloThreads()
          return true
        } catch (err) {
          const text = err instanceof Error ? err.message : String(err)
          set({ notice: makeNotice('error', `续聊发送失败：${text}`) })
          await get()
            .loadRunSnapshot(runId, { forceAuthoritative: true })
            .catch(() => null)
          return false
        }
      })
    },

    retryAutonomousRun: async (runId, override) =>
      await withActionGuard(`auto_retry:${runId}`, async () => {
        const res = await workflowRpcClient.retryAutonomous({
          runId,
          idempotencyKey: createIdempotencyKey('retry'),
          ...(override
            ? {
                cliId: override.cliId as
                  | 'agy'
                  | 'codex'
                  | 'gemini'
                  | 'claude'
                  | 'kiro'
                  | 'cursor'
                  | 'grok',
                model: override.model,
                effort: override.effort
              }
            : {})
        })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        await get().loadRunSnapshot(runId, { forceAuthoritative: true })
        void get().refreshRuns()
        void get().refreshSoloThreads()
        return true
      }),

    saveAutonomousRunAsTemplate: async (runId, name) => {
      const trimmed = name.trim()
      if (!trimmed) {
        set({ notice: makeNotice('warning', '请输入流程名称。') })
        return null
      }
      const res = await workflowRpcClient.saveAutonomousAsTemplate({ runId, name: trimmed })
      if (!res.ok) {
        set({ notice: makeNotice('error', res.message, res.code) })
        return null
      }
      set({ notice: makeNotice('success', `已存入启动模板「${res.data.template.name}」`) })
      await get().refreshTemplates()
      return res.data.template
    },

    openTemplateInPlanMode: (paneId, template) => {
      get().startNewDraftInPane(paneId, 'dag_workflow')
      get().applyTemplateToPane(paneId, template)
    }
  }
}
