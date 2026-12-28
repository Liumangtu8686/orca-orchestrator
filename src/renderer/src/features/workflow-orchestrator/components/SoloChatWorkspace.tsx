import React, { useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type {
  WorkflowCliId,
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

type SoloChatWorkspaceProps = {
  paneId: PaneId
  snapshot: WorkflowRunSnapshot | null
}

export function SoloChatWorkspace({ paneId, snapshot }: SoloChatWorkspaceProps): React.JSX.Element {
  const pane = useWorkflowOrchestratorStore((s) => s.panes[paneId])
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
  const distillSoloRunToBlueprint = useWorkflowOrchestratorStore((s) => s.distillSoloRunToBlueprint)
  const inFlight = useWorkflowOrchestratorStore((s) =>
    Boolean(s.inFlightActions[`launch_auto:${paneId}`])
  )

  const [goalText, setGoalText] = useState('')
  const [attachments, setAttachments] = useState<DraftAttachment[]>([])
  const [distilling, setDistilling] = useState(false)

  const fallbackCli =
    (clis.find((c) => c.adapterRegistered && c.online && c.id !== 'shell')?.id as
      | WorkflowCliId
      | undefined) ?? 'codex'
  const effectiveCoord = plannerModelEffective ?? plannerModelPref
  const coordCliId = (effectiveCoord?.cliId ?? fallbackCli) as WorkflowCliId
  const coordModel = effectiveCoord?.model ?? null
  const coordEffort = effectiveCoord?.effort ?? null

  const canDistill = Boolean(
    snapshot &&
    (snapshot.run.state === 'Completed' || snapshot.nodes.some((n) => n.status === 'Done'))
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
    if (!snapshot || distilling) {
      return
    }
    setDistilling(true)
    await distillSoloRunToBlueprint(snapshot.run.runId)
    setDistilling(false)
  }

  const showAutonomousNewDraft = !snapshot && soloChatMode === 'autonomous'
  const showAutonomousRun = Boolean(
    snapshot && (snapshot.run.spec.orchestrationMode ?? 'plan') === 'autonomous'
  )
  const showLegacyStaticRun = Boolean(
    snapshot && snapshot.run.mode === 'dag_workflow' && !showAutonomousRun
  )

  return (
    <div
      data-testid="solo-chat-workspace"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0A0A0B]"
    >
      {/* Solo Chat Sub-Header */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-white/[0.08] bg-[#0F0F11]/90 px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="shrink-0 text-xs font-medium text-[#D4D4D8]">单聊主控托管</span>
          <ModelEffortPopover
            placement="down"
            align="left"
            onlineOnly
            triggerTestId={`solo-header-model-trigger-${paneId}`}
            triggerClassName="h-7 border-white/[0.1] bg-[#141416] text-[#F4F4F5] hover:bg-[#1C1C1F]"
            clis={clis}
            clisLoading={clisLoading}
            onRefreshClis={() => void refreshClis(true)}
            cliId={soloChatMode === 'autonomous' ? coordCliId : pane.draft.singleCliId}
            model={soloChatMode === 'autonomous' ? coordModel : pane.draft.singleModel}
            effort={soloChatMode === 'autonomous' ? coordEffort : pane.draft.singleEffort}
            onChange={(next) => {
              if (soloChatMode === 'autonomous') {
                void setPlannerModelPref(next)
              } else {
                updatePaneDraft(paneId, {
                  singleCliId: next.cliId,
                  singleModel: next.model,
                  singleEffort: next.effort
                })
              }
            }}
          />

          {!snapshot ? (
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
        <AutonomousTimelineStage paneId={paneId} snapshot={snapshot} />
      ) : showLegacyStaticRun ? (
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
        <SingleChatStage paneId={paneId} snapshot={snapshot} />
      )}
    </div>
  )
}
