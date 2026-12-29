import React, { useMemo, useState } from 'react'
import { Loader2, Plus, Sparkles } from 'lucide-react'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import { pickDefaultAiTarget } from '../utils/blueprint-distill'
import { ModelEffortPopover } from './ModelEffortPopover'
import { cliDisplayName } from './status-helpers'

type BlueprintEmptyCanvasProps = {
  aiDraftPlanning: boolean
  onDraftWithAi?: (instruction: string) => void
  onCancelAiDraft?: () => void
  onAddFirstStage?: () => void
}

export function BlueprintEmptyCanvas({
  aiDraftPlanning,
  onDraftWithAi,
  onCancelAiDraft,
  onAddFirstStage
}: BlueprintEmptyCanvasProps): React.JSX.Element {
  const [emptyPrompt, setEmptyPrompt] = useState('')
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

  const handleSubmit = (e: React.FormEvent): void => {
    e.preventDefault()
    if (!emptyPrompt.trim() || aiDraftPlanning || !onDraftWithAi) {
      return
    }
    onDraftWithAi(emptyPrompt.trim())
  }

  return (
    <div
      data-testid="blueprint-empty-canvas"
      className="relative flex min-h-0 flex-1 flex-col items-center justify-center px-6 py-8"
    >
      <div className="orca-orch-elevated flex w-full max-w-[540px] flex-col gap-3.5 rounded-2xl border border-white/[0.1] bg-[#141416]/95 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles size={15} className="text-[#10B981]" aria-hidden />
            <h2 className="text-[14px] font-semibold text-[#F4F4F5]">AI 起草工作流</h2>
          </div>
          <ModelEffortPopover
            clis={clis}
            clisLoading={clisLoading}
            onRefreshClis={() => void refreshClis(true)}
            cliId={activeTarget.cliId}
            model={activeTarget.model}
            effort={activeTarget.effort}
            disabled={aiDraftPlanning}
            placement="down"
            align="right"
            prefixLabel="起草模型"
            headerHint={fallbackHint ?? '选择用于起草工作流的模型'}
            triggerTestId="blueprint-empty-model-picker"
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
        </div>
        {fallbackHint ? (
          <div
            data-testid="blueprint-empty-model-fallback-hint"
            className="rounded-lg border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-2.5 py-1.5 text-[11px] text-[#FCD34D]"
          >
            {fallbackHint}
          </div>
        ) : null}
        <p className="text-xs leading-relaxed text-[#A1A1AA]">
          用一句话描述你的目标流程，AI
          会自动生成阶段、节点与流转条件并落到画布上供你微调，不会自动运行。
        </p>

        <form onSubmit={handleSubmit} className="flex flex-col gap-2.5">
          <textarea
            rows={3}
            data-testid="blueprint-empty-ai-input"
            value={emptyPrompt}
            disabled={aiDraftPlanning}
            onChange={(e) => setEmptyPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229 || aiDraftPlanning) {
                return
              }
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault()
                if (emptyPrompt.trim() && onDraftWithAi) {
                  onDraftWithAi(emptyPrompt.trim())
                }
              }
            }}
            placeholder="例如：先由主模型实现功能并补单测，再并行跑本地检查与独立代码复审，最后人工复核放行…"
            className="w-full resize-none rounded-xl border border-white/[0.1] bg-[#0B0B0D] p-3 text-[13px] leading-relaxed text-[#F4F4F5] placeholder:text-[#52525B] focus:border-[#10B981]/60 focus:outline-none disabled:opacity-50"
          />

          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              data-testid="blueprint-empty-add-stage-btn"
              disabled={aiDraftPlanning}
              onClick={onAddFirstStage}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#1C1C1F] px-3 text-xs text-[#D4D4D8] transition-colors hover:bg-[#232327] hover:text-[#F4F4F5] disabled:opacity-40"
            >
              <Plus size={12} aria-hidden />
              <span>手动添加第一阶段</span>
            </button>

            {aiDraftPlanning ? (
              <div className="flex items-center gap-1.5">
                <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#1C1C1F] px-3 text-xs text-[#A1A1AA]">
                  <Loader2 size={12} className="animate-spin" aria-hidden />
                  <span>正在起草流程…</span>
                </span>
                {onCancelAiDraft ? (
                  <button
                    type="button"
                    data-testid="blueprint-empty-ai-cancel-btn"
                    onClick={onCancelAiDraft}
                    className="inline-flex h-8 items-center rounded-lg border border-white/[0.1] px-2.5 text-xs text-[#D4D4D8] hover:bg-[#232327]"
                  >
                    取消
                  </button>
                ) : null}
              </div>
            ) : (
              <button
                type="submit"
                data-testid="blueprint-empty-ai-submit-btn"
                disabled={!emptyPrompt.trim()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#10B981] px-3.5 text-xs font-semibold text-[#052E20] transition-colors hover:bg-[#34D399] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Sparkles size={12} aria-hidden />
                <span>AI 起草流程</span>
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  )
}
