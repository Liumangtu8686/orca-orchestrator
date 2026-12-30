import React, { useEffect, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type {
  WorkflowCliId,
  WorkflowEffort,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import type { DraftAttachment, PaneId } from '../store/orchestrator-types'
import { mergeAttachments } from '../utils/attachment-picker'
import { AutonomousTimelineStage } from './AutonomousTimelineStage'
import { ComposerCapsule } from './ComposerCapsule'
import { DagDispatchStage } from './DagDispatchStage'
import { ModelEffortPopover } from './ModelEffortPopover'
import { SingleChatStage } from './SingleChatStage'
import { isInstalledRegisteredAiCli } from './status-helpers'

type SoloChatWorkspaceProps = {
  paneId: PaneId
  snapshot: WorkflowRunSnapshot | null
}

type ModelSelection = {
  cliId: WorkflowCliId
  model: string | null
  effort: WorkflowEffort
}

export function SoloChatWorkspace({ paneId, snapshot }: SoloChatWorkspaceProps): React.JSX.Element {
  const pane = useWorkflowOrchestratorStore((s) => s.panes[paneId])
  const soloThreadId = pane.soloThreadId ?? null
  const soloSnapshot = useWorkflowOrchestratorStore((s) =>
    soloThreadId ? (s.soloSnapshotsByThreadId[soloThreadId] ?? null) : null
  )
  const soloChatMode = useWorkflowOrchestratorStore((s) => s.soloChatMode)
  const setSoloChatMode = useWorkflowOrchestratorStore((s) => s.setSoloChatMode)
  const clis = useWorkflowOrchestratorStore((s) => s.clis)
  const clisLoading = useWorkflowOrchestratorStore((s) => s.clisLoading)
  const plannerModelEffective = useWorkflowOrchestratorStore((s) => s.plannerModelEffective)
  const plannerModelPref = useWorkflowOrchestratorStore((s) => s.plannerModelPref)
  const refreshClis = useWorkflowOrchestratorStore((s) => s.refreshClis)
  const setPlannerModelPref = useWorkflowOrchestratorStore((s) => s.setPlannerModelPref)
  const updatePaneDraft = useWorkflowOrchestratorStore((s) => s.updatePaneDraft)
  const launchAutonomousWorkflow = useWorkflowOrchestratorStore((s) => s.launchAutonomousWorkflow)
  const distillSoloSourceToBlueprint = useWorkflowOrchestratorStore(
    (s) => s.distillSoloSourceToBlueprint
  )
  const loadSoloThread = useWorkflowOrchestratorStore((s) => s.loadSoloThread)
  const updateSoloThreadModel = useWorkflowOrchestratorStore((s) => s.updateSoloThreadModel)
  const inFlight = useWorkflowOrchestratorStore((s) =>
    Boolean(s.inFlightActions[`launch_auto:${paneId}`])
  )

  const [goalText, setGoalText] = useState('')
  const [attachments, setAttachments] = useState<DraftAttachment[]>([])
  const [distilling, setDistilling] = useState(false)
  const [overrideBySessionKey, setOverrideBySessionKey] = useState<Record<string, ModelSelection>>(
    {}
  )

  // Re-hydrate & re-subscribe active native ACP thread on mount (e.g. switching back from Orchestrate tab)
  useEffect(() => {
    if (soloThreadId) {
      void loadSoloThread(soloThreadId)
    }
  }, [soloThreadId, loadSoloThread])

  const fallbackCli =
    (clis.find((c) => isInstalledRegisteredAiCli(c) && c.online)?.id as
      | WorkflowCliId
      | undefined) ??
    (clis.find(isInstalledRegisteredAiCli)?.id as WorkflowCliId | undefined) ??
    'agy'
  const effectiveCoord = plannerModelEffective ?? plannerModelPref
  const coordCliId = (effectiveCoord?.cliId ?? fallbackCli) as WorkflowCliId
  const coordModel = effectiveCoord?.model ?? null
  const coordEffort = effectiveCoord?.effort ?? null

  const hasOpenSession = Boolean(soloSnapshot || snapshot)
  const showAutonomousNewDraft = !hasOpenSession && soloChatMode === 'autonomous'
  const showAutonomousRun = Boolean(
    !soloSnapshot && snapshot && (snapshot.run.spec.orchestrationMode ?? 'plan') === 'autonomous'
  )
  const showLegacyStaticRun = Boolean(
    !soloSnapshot && snapshot && snapshot.run.mode === 'dag_workflow' && !showAutonomousRun
  )
  const showLegacySoloRun = Boolean(
    !soloSnapshot && snapshot && snapshot.run.mode === 'single_chat'
  )

  const sessionOverrideKey = soloSnapshot
    ? `solo:${soloSnapshot.thread.threadId}`
    : snapshot
      ? `run:${snapshot.run.runId}`
      : null
  const sessionOverride = sessionOverrideKey
    ? (overrideBySessionKey[sessionOverrideKey] ?? null)
    : null

  // Header & bottom always reflect the SAME persisted model for open sessions (fixes gpt-5.6-luna vs gpt-6-luna mismatch)
  let headerCliId: WorkflowCliId
  let headerModel: string | null
  let headerEffort: WorkflowEffort
  if (soloSnapshot) {
    headerCliId = soloSnapshot.thread.cliId
    headerModel = soloSnapshot.thread.model
    headerEffort = soloSnapshot.thread.effort
  } else if (showAutonomousRun && snapshot?.run.spec.autonomousConfig) {
    headerCliId = sessionOverride?.cliId ?? snapshot.run.spec.autonomousConfig.cliId
    headerModel =
      sessionOverride !== null ? sessionOverride.model : snapshot.run.spec.autonomousConfig.model
    headerEffort =
      sessionOverride !== null ? sessionOverride.effort : snapshot.run.spec.autonomousConfig.effort
  } else if (showLegacySoloRun && snapshot?.run.spec.nodes[0]) {
    const mainSpec = snapshot.run.spec.nodes[0]
    headerCliId = sessionOverride?.cliId ?? mainSpec.cliId
    headerModel = sessionOverride !== null ? sessionOverride.model : mainSpec.model
    headerEffort = sessionOverride !== null ? sessionOverride.effort : mainSpec.effort
  } else if (soloChatMode === 'autonomous') {
    headerCliId = coordCliId
    headerModel = coordModel
    headerEffort = coordEffort
  } else {
    headerCliId = pane.draft.singleCliId
    headerModel = pane.draft.singleModel
    headerEffort = pane.draft.singleEffort
  }

  const handleModelChange = (next: ModelSelection): void => {
    if (soloSnapshot) {
      void updateSoloThreadModel(soloSnapshot.thread.threadId, next)
      updatePaneDraft(paneId, {
        singleCliId: next.cliId,
        singleModel: next.model,
        singleEffort: next.effort
      })
      return
    }
    if (sessionOverrideKey && (showAutonomousRun || showLegacySoloRun)) {
      setOverrideBySessionKey((prev) => ({ ...prev, [sessionOverrideKey]: next }))
      updatePaneDraft(paneId, {
        singleCliId: next.cliId,
        singleModel: next.model,
        singleEffort: next.effort
      })
      if (showAutonomousRun) {
        void setPlannerModelPref(next)
      }
      return
    }
    if (soloChatMode === 'autonomous') {
      void setPlannerModelPref(next)
    } else {
      updatePaneDraft(paneId, {
        singleCliId: next.cliId,
        singleModel: next.model,
        singleEffort: next.effort
      })
    }
  }

  const canDistill = Boolean(
    (soloSnapshot && soloSnapshot.turns.length > 0 && !soloSnapshot.activeTurn) ||
    (snapshot &&
      (snapshot.run.state === 'Completed' || snapshot.nodes.some((n) => n.status === 'Done')))
  )

  const handleLaunchAutonomous = async (): Promise<void> => {
    const trimmed = goalText.trim()
    if (!trimmed || inFlight) {
      return
    }
    const ok = await launchAutonomousWorkflow(paneId, trimmed, attachments)
    if (ok) {
      setGoalText('')
      setAttachments([])
    }
  }

  const handleDistill = async (): Promise<void> => {
    if (distilling) {
      return
    }
    setDistilling(true)
    try {
      if (soloSnapshot) {
        await distillSoloSourceToBlueprint({
          kind: 'native_acp',
          threadId: soloSnapshot.thread.threadId
        })
      } else if (snapshot) {
        await distillSoloSourceToBlueprint({
          kind: 'workflow_run',
          runId: snapshot.run.runId
        })
      }
    } finally {
      setDistilling(false)
    }
  }

  return (
    <div
      data-testid="solo-chat-workspace"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0A0A0B]"
    >
      {/* Solo Chat Sub-Header */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] bg-[#0F0F11]/90 px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="shrink-0 text-xs font-medium text-[#D4D4D8]">
            {soloSnapshot || (!hasOpenSession && soloChatMode === 'direct')
              ? '直连对话'
              : '单聊主控托管'}
          </span>
          <ModelEffortPopover
            placement="down"
            align="left"
            triggerTestId={`solo-header-model-trigger-${paneId}`}
            triggerClassName="h-7 border-white/[0.1] bg-[#141416] text-[#F4F4F5] hover:bg-[#1C1C1F]"
            clis={clis}
            clisLoading={clisLoading}
            onRefreshClis={() => void refreshClis(true)}
            cliId={headerCliId}
            model={headerModel}
            effort={headerEffort}
            disabled={Boolean(soloSnapshot?.activeTurn)}
            onChange={handleModelChange}
          />

          {!hasOpenSession ? (
            <div
              className="hidden items-center rounded-md border border-white/[0.08] bg-[#141416] p-0.5 text-[11px] sm:inline-flex"
              role="tablist"
              aria-label="单聊模式切换"
            >
              <button
                type="button"
                role="tab"
                aria-selected={soloChatMode === 'autonomous'}
                data-testid="solo-mode-autonomous"
                onClick={() => setSoloChatMode('autonomous')}
                className={cn(
                  'rounded px-2 py-0.5 font-medium transition-colors',
                  soloChatMode === 'autonomous'
                    ? 'bg-[#232327] text-[#F4F4F5]'
                    : 'text-[#71717A] hover:text-[#D4D4D8]'
                )}
              >
                智能托管
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={soloChatMode === 'direct'}
                data-testid="solo-mode-direct"
                onClick={() => setSoloChatMode('direct')}
                className={cn(
                  'rounded px-2 py-0.5 font-medium transition-colors',
                  soloChatMode === 'direct'
                    ? 'bg-[#232327] text-[#F4F4F5]'
                    : 'text-[#71717A] hover:text-[#D4D4D8]'
                )}
              >
                直连对话
              </button>
            </div>
          ) : null}
        </div>

        {canDistill ? (
          <button
            type="button"
            disabled={distilling}
            data-testid="distill-to-blueprint-btn"
            onClick={() => void handleDistill()}
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-[#10B981]/35 bg-[#10B981]/10 px-2.5 text-xs font-medium text-[#34D399] transition-colors hover:bg-[#10B981]/20 disabled:opacity-40"
          >
            <span>{distilling ? '提炼中…' : '提炼为编排工作模式'}</span>
            <ArrowRight size={12} aria-hidden />
          </button>
        ) : null}
      </div>

      {/* Main Content */}
      {showAutonomousRun && snapshot ? (
        <AutonomousTimelineStage
          paneId={paneId}
          snapshot={snapshot}
          coordinatorModelOverride={sessionOverride}
        />
      ) : showLegacyStaticRun && snapshot ? (
        <DagDispatchStage paneId={paneId} snapshot={snapshot} />
      ) : showAutonomousNewDraft ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0A0A0B]">
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
            <div className="text-base font-medium tracking-tight text-[#F4F4F5]">单聊主控托管</div>
            <div className="mt-1.5 max-w-md text-xs text-[#71717A]">
              直接向当前主 Agent 提问，复杂任务自动展开步骤卡片、人工确认卡与 0 Token 自愈校验
            </div>
          </div>
          <ComposerCapsule
            mode="dag_workflow"
            testIdPrefix={`solo-auto-${paneId}`}
            value={goalText}
            onChange={setGoalText}
            onSubmit={() => void handleLaunchAutonomous()}
            submitting={inFlight}
            placeholder="直接向当前主 Agent 提问，复杂任务自动展开托管卡片…"
            submitLabel="发送"
            submitKind="send"
            workspacePolicy={pane.draft.workspacePolicy}
            workspaceLabel={pane.draft.workspaceLabel}
            repoPath={pane.draft.repoPath}
            onWorkspaceChange={(binding) => updatePaneDraft(paneId, binding)}
            attachments={attachments}
            onAddAttachments={(items) => setAttachments((prev) => mergeAttachments(prev, items))}
            onRemoveAttachment={(path) =>
              setAttachments((prev) => prev.filter((item) => item.sourcePath !== path))
            }
          />
        </div>
      ) : (
        <SingleChatStage
          paneId={paneId}
          snapshot={snapshot}
          soloSnapshot={soloSnapshot}
          selectedModel={{ cliId: headerCliId, model: headerModel, effort: headerEffort }}
          onModelChange={handleModelChange}
        />
      )}
    </div>
  )
}
