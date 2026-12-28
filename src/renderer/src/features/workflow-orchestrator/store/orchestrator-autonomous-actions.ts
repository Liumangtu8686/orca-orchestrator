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

    replyAutonomousQuestion: async (runId, selectedOption, freeText) =>
      await withActionGuard(`auto_reply:${runId}`, async () => {
        const res = await workflowRpcClient.replyAutonomous({
          runId,
          idempotencyKey: createIdempotencyKey('reply'),
          selectedOption,
          freeText
        })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        await get().loadRunSnapshot(runId, { forceAuthoritative: true })
        void get().loadRunBoard(runId)
        void get().refreshRuns()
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
      set({ notice: makeNotice('success', `已保存常用流程「${res.data.template.name}」`) })
      await get().refreshTemplates()
      return res.data.template
    },

    openTemplateInPlanMode: (paneId, template) => {
      get().startNewDraftInPane(paneId, 'dag_workflow')
      get().applyTemplateToPane(paneId, template)
    }
  }
}
