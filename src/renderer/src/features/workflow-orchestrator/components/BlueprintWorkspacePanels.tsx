import React, { useMemo, useState } from 'react'
import {
  ArrowLeft,
  Check,
  Loader2,
  Play,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Square,
  X
} from 'lucide-react'
import { cn } from '@/lib/class-names'
import type {
  BlueprintNode,
  NodeRuntimeRecord,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import type { BlueprintAiPreview } from '../store/orchestrator-types'
import { pickDefaultAiTarget } from '../utils/blueprint-distill'
import { ModelEffortPopover } from './ModelEffortPopover'
import { cliDisplayName } from './status-helpers'

type AiAdjustPopoverProps = {
  adjustPrompt: string
  onChangePrompt: (val: string) => void
  isAiAdjusting: boolean
  activePreview: BlueprintAiPreview | null
  onSubmitAdjust: () => void
  onCancelAdjust: () => void
  onDiscardPreview: () => void
  onApplyPreview: () => void
  onClose: () => void
}

export function BlueprintAiAdjustPopover({
  adjustPrompt,
  onChangePrompt,
  isAiAdjusting,
  activePreview,
  onSubmitAdjust,
  onCancelAdjust,
  onDiscardPreview,
  onApplyPreview,
  onClose
}: AiAdjustPopoverProps): React.JSX.Element {
  const clis = useWorkflowOrchestratorStore((s) => s.clis)
  const clisLoading = useWorkflowOrchestratorStore((s) => s.clisLoading)
  const refreshClis = useWorkflowOrchestratorStore((s) => s.refreshClis)
  const plannerModelPref = useWorkflowOrchestratorStore((s) => s.plannerModelPref)
  const plannerModelEffective = useWorkflowOrchestratorStore((s) => s.plannerModelEffective)
  const plannerModelFallbackUsed = useWorkflowOrchestratorStore((s) => s.plannerModelFallbackUsed)
  const setPlannerModelPref = useWorkflowOrchestratorStore((s) => s.setPlannerModelPref)

  const activeTarget = useMemo(
    () => plannerModelEffective ?? plannerModelPref ?? pickDefaultAiTarget(clis),
    [plannerModelEffective, plannerModelPref, clis]
  )
  const fallbackHint = useMemo(() => {
    if (!plannerModelFallbackUsed) {
      return null
    }
    if (
      plannerModelPref &&
      plannerModelEffective &&
      plannerModelPref.cliId !== plannerModelEffective.cliId
    ) {
      return `原选 ${cliDisplayName(plannerModelPref.cliId)} 不可用，已自动切换至 ${cliDisplayName(plannerModelEffective.cliId)}`
    }
    return `已自动切换至当前可用的 ${cliDisplayName(activeTarget.cliId)}`
  }, [plannerModelFallbackUsed, plannerModelPref, plannerModelEffective, activeTarget.cliId])

  return (
    <div
      data-testid="blueprint-ai-adjust-popover"
      className="orca-orch-elevated absolute right-4 top-12 z-30 flex w-[440px] max-w-[92vw] flex-col gap-3 rounded-2xl border border-white/[0.12] bg-[#141416] p-4 shadow-2xl"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F4F4F5]">
          <Sparkles size={13} className="text-[#10B981]" aria-hidden />
          <span>AI 调整当前流程</span>
        </div>
        <div className="flex items-center gap-1.5">
          <ModelEffortPopover
            clis={clis}
            clisLoading={clisLoading}
            onRefreshClis={() => void refreshClis(true)}
            cliId={activeTarget.cliId}
            model={activeTarget.model}
            effort={activeTarget.effort}
            disabled={isAiAdjusting}
            placement="down"
            align="right"
            headerHint={fallbackHint ?? '选择用于调整流程的模型'}
            triggerTestId="blueprint-adjust-model-picker"
            onChange={(next) => {
              if (next.cliId !== 'shell' && next.cliId !== 'custom') {
                void setPlannerModelPref({
                  cliId: next.cliId,
                  model: next.model,
                  effort: next.effort
                })
              }
            }}
          />
          <button
            type="button"
            aria-label="关闭调整框"
            onClick={onClose}
            className="rounded p-0.5 text-[#71717A] hover:bg-white/[0.08] hover:text-[#F4F4F5]"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {fallbackHint ? (
        <div
          data-testid="blueprint-adjust-model-fallback-hint"
          className="rounded-lg border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-2.5 py-1.5 text-[11px] text-[#FCD34D]"
        >
          {fallbackHint}
        </div>
      ) : null}

      <textarea
        rows={2}
        data-testid="blueprint-ai-adjust-input"
        value={adjustPrompt}
        disabled={isAiAdjusting}
        onChange={(e) => onChangePrompt(e.target.value)}
        placeholder="例如：在实现后加一个并行只读安全复审节点，不通过时退回重做（最多 2 次）…"
        className="w-full resize-none rounded-xl border border-white/[0.1] bg-[#0B0B0D] p-2.5 text-xs leading-relaxed text-[#F4F4F5] placeholder:text-[#52525B] focus:border-[#10B981]/60 focus:outline-none disabled:opacity-50"
      />

      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-[#71717A]">仅调整流程结构，不会自动运行</span>
        {isAiAdjusting ? (
          <div className="flex items-center gap-1.5">
            <span className="inline-flex h-7 items-center gap-1 text-xs text-[#A1A1AA]">
              <Loader2 size={12} className="animate-spin" aria-hidden />
              <span>生成草案中…</span>
            </span>
            <button
              type="button"
              onClick={onCancelAdjust}
              className="h-7 rounded-md border border-white/[0.1] px-2 text-xs text-[#D4D4D8] hover:bg-[#232327]"
            >
              取消
            </button>
          </div>
        ) : (
          <button
            type="button"
            data-testid="blueprint-ai-adjust-submit-btn"
            disabled={!adjustPrompt.trim()}
            onClick={onSubmitAdjust}
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#10B981] px-3 text-xs font-semibold text-[#052E20] hover:bg-[#34D399] disabled:opacity-40"
          >
            <span>生成调整草案</span>
          </button>
        )}
      </div>

      {activePreview ? (
        <div
          data-testid="blueprint-ai-adjust-preview"
          className="flex flex-col gap-2 rounded-xl border border-[#10B981]/30 bg-[#0F1B17] p-3"
        >
          <div className="text-xs font-medium text-[#34D399]">调整草案预览</div>
          <div className="text-[11.5px] text-[#D4D4D8]">{activePreview.rationale}</div>
          <div className="flex flex-col gap-1">
            {activePreview.stages.map((st, idx) => (
              <div
                key={st.stageId}
                className="rounded-lg border border-white/[0.08] bg-[#141416]/80 px-2.5 py-1.5 text-[11px] text-[#E4E4E7]"
              >
                <span className="font-medium text-[#A1A1AA]">
                  阶段 {idx + 1} · {st.title}：
                </span>
                <span>{st.nodes.map((n) => n.title).join(' / ')}</span>
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-1.5 pt-1">
            <button
              type="button"
              data-testid="blueprint-ai-adjust-discard-btn"
              onClick={onDiscardPreview}
              className="h-7 rounded-md border border-white/[0.1] px-2.5 text-xs text-[#A1A1AA] hover:text-[#F4F4F5]"
            >
              放弃
            </button>
            <button
              type="button"
              data-testid="blueprint-ai-adjust-apply-btn"
              onClick={onApplyPreview}
              className="h-7 rounded-md bg-[#10B981] px-3 text-xs font-semibold text-[#052E20] hover:bg-[#34D399]"
            >
              应用到画布
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

type WaitingGateEntry = { runtime: NodeRuntimeRecord; node: BlueprintNode }

type BlueprintGateFocusBarProps = {
  snapshot: WorkflowRunSnapshot
  waitingGateNodes: WaitingGateEntry[]
  selectedNodeId: string | null
  inFlightActions: Record<string, boolean>
  onDecideGate: (
    runId: string,
    nodeId: string,
    decision: 'approve' | 'reject',
    comment: string
  ) => Promise<boolean>
}

export function BlueprintGateFocusBar({
  snapshot,
  waitingGateNodes,
  selectedNodeId,
  inFlightActions,
  onDecideGate
}: BlueprintGateFocusBarProps): React.JSX.Element | null {
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null)
  const [comment, setComment] = useState('')
  const [rejectError, setRejectError] = useState<string | null>(null)

  const activeFocusGate =
    waitingGateNodes.find((w) => w.node.nodeId === focusNodeId) ??
    waitingGateNodes.find((w) => w.node.nodeId === selectedNodeId) ??
    waitingGateNodes[0] ??
    null
  if (!activeFocusGate) {
    return null
  }

  const busy = Boolean(inFlightActions[`gate:${snapshot.run.runId}:${activeFocusGate.node.nodeId}`])
  const transitioning = Boolean(snapshot.blueprintState?.transitioning)
  const teardownBlocked = Boolean(
    snapshot.blueprintState?.circuitBreaker?.reason.startsWith('Process teardown')
  )
  const canReject =
    Boolean(activeFocusGate.node.rejectPolicy) &&
    snapshot.blueprintState?.circuitBreaker?.nodeId !== activeFocusGate.node.nodeId

  return (
    <div className="shrink-0 px-5 pb-4 pt-2">
      <div
        data-testid="blueprint-gate-focus-bar"
        className="orca-orch-elevated mx-auto flex w-full max-w-[780px] flex-col gap-2.5 rounded-2xl border border-[#F59E0B]/40 bg-[#1B160F]/95 p-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#FCD34D]">
            <ShieldAlert size={14} aria-hidden />
            <span>人工门禁待拍板 · {activeFocusGate.node.title}</span>
          </div>
          {waitingGateNodes.length > 1 ? (
            <div className="flex items-center gap-1">
              {waitingGateNodes.map((w) => (
                <button
                  key={w.node.nodeId}
                  type="button"
                  onClick={() => setFocusNodeId(w.node.nodeId)}
                  className={cn(
                    'rounded-md px-2 py-0.5 text-[11px]',
                    w.node.nodeId === activeFocusGate.node.nodeId
                      ? 'bg-[#F59E0B]/25 text-[#FDE68A]'
                      : 'bg-white/[0.06] text-[#A1A1AA] hover:text-[#F4F4F5]'
                  )}
                >
                  {w.node.title}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            data-testid="blueprint-gate-focus-comment"
            value={comment}
            onChange={(e) => {
              setComment(e.target.value)
              if (rejectError) {
                setRejectError(null)
              }
            }}
            placeholder="填写审阅说明或驳回意见（放行可留空，驳回需说明原因）…"
            className="h-9 min-w-[220px] flex-1 rounded-lg border border-white/[0.12] bg-[#0B0B0D] px-3 text-xs text-[#F4F4F5] placeholder:text-[#71717A] focus:border-[#F59E0B]/60 focus:outline-none"
          />
          <button
            type="button"
            data-testid="blueprint-gate-focus-approve"
            disabled={busy || transitioning || teardownBlocked}
            onClick={() => {
              void onDecideGate(
                snapshot.run.runId,
                activeFocusGate.node.nodeId,
                'approve',
                comment
              ).then((ok) => {
                if (ok) {
                  setComment('')
                  setRejectError(null)
                }
              })
            }}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#10B981] px-3.5 text-xs font-semibold text-[#052E20] hover:bg-[#34D399] disabled:opacity-40"
          >
            <Check size={13} aria-hidden />
            <span>放行推进</span>
          </button>

          {canReject ? (
            <button
              type="button"
              data-testid="blueprint-gate-focus-reject"
              disabled={busy || transitioning}
              onClick={() => {
                if (!comment.trim()) {
                  setRejectError('请先填写驳回意见，再退回上游重做')
                  return
                }
                void onDecideGate(
                  snapshot.run.runId,
                  activeFocusGate.node.nodeId,
                  'reject',
                  comment
                ).then((ok) => {
                  if (ok) {
                    setComment('')
                    setRejectError(null)
                  }
                })
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/15 px-3.5 text-xs font-medium text-[#FCA5A5] hover:bg-[#EF4444]/25 disabled:opacity-40"
            >
              <RotateCcw size={12} aria-hidden />
              <span>附意见驳回</span>
            </button>
          ) : null}
        </div>

        {rejectError ? <div className="text-[11px] text-[#FCA5A5]">{rejectError}</div> : null}
      </div>
    </div>
  )
}

export function BlueprintRunningControlBar({
  onCancel,
  onBackToEdit
}: {
  onCancel: () => void
  onBackToEdit: () => void
}): React.JSX.Element {
  return (
    <div className="shrink-0 px-5 pb-4 pt-2">
      <div
        data-testid="blueprint-running-control-bar"
        className="orca-orch-elevated mx-auto flex w-full max-w-[780px] items-center justify-between gap-3 rounded-2xl border border-white/[0.1] bg-[#141416]/95 px-4 py-3"
      >
        <div className="flex items-center gap-2 text-xs text-[#D4D4D8]">
          <span className="orca-orch-vital-running h-2 w-2 rounded-full" />
          <span>正在按流程执行中，点击任意节点可查看实时输出</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="blueprint-cancel-run-btn"
            onClick={onCancel}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/15 px-3 text-xs font-medium text-[#FCA5A5] hover:bg-[#EF4444]/25"
          >
            <Square size={11} fill="currentColor" aria-hidden />
            <span>停止运行</span>
          </button>
          <button
            type="button"
            data-testid="blueprint-running-back-btn"
            onClick={onBackToEdit}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/[0.1] bg-[#1C1C1F] px-3 text-xs text-[#D4D4D8] hover:bg-[#232327] hover:text-[#F4F4F5]"
          >
            <ArrowLeft size={12} aria-hidden />
            <span>返回编排</span>
          </button>
        </div>
      </div>
    </div>
  )
}

export function BlueprintHistoryReplayBar({
  runTitle,
  submitting,
  onBackToEdit,
  onRerun
}: {
  runTitle: string
  submitting: boolean
  onBackToEdit: () => void
  onRerun: () => void
}): React.JSX.Element {
  return (
    <div className="shrink-0 px-5 pb-4 pt-2">
      <div
        data-testid="blueprint-history-replay-bar"
        className="orca-orch-elevated mx-auto flex w-full max-w-[780px] items-center justify-between gap-3 rounded-2xl border border-white/[0.1] bg-[#141416]/95 px-4 py-3"
      >
        <div className="min-w-0">
          <div className="truncate text-xs font-medium text-[#F4F4F5]">
            历史运行回放 · {runTitle}
          </div>
          <div className="text-[11px] text-[#71717A]">
            当前为只读回放视图，返回编排可继续编辑流程或派发新任务
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            data-testid="blueprint-replay-back-btn"
            onClick={onBackToEdit}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#1C1C1F] px-3 text-xs font-medium text-[#F4F4F5] hover:bg-[#232327]"
          >
            <ArrowLeft size={12} aria-hidden />
            <span>返回编排</span>
          </button>
          <button
            type="button"
            data-testid="blueprint-rerun-btn"
            disabled={submitting}
            onClick={onRerun}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#10B981] px-3.5 text-xs font-semibold text-[#052E20] hover:bg-[#34D399] disabled:opacity-40"
          >
            <Play size={12} fill="currentColor" aria-hidden />
            <span>{submitting ? '启动中…' : '再次运行'}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
