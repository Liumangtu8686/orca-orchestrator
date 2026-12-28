import React, { useMemo } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  FileDiff,
  GitMerge,
  Loader2,
  Square
} from 'lucide-react'
import { CommentMarkdownAsync } from '@/components/comment-markdown/comment-markdown-lazy'
import { cn } from '@/lib/class-names'
import { extractFinalConclusionPreview } from '../../../../../shared/workflow/workflow-output-sanitizer'
import type {
  AutonomousStepRecord,
  NodeRuntimeRecord,
  WorkflowNodeDetailResult,
  WorkflowNodeSpec,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import {
  hasGitApplyableWorktree,
  pickDefaultApplyNodeId
} from '../store/orchestrator-draft-helpers'
import { nodeDetailKey, useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import type { InspectorTarget, PaneId } from '../store/orchestrator-types'
import { AutonomousQuestionCard } from './AutonomousQuestionCard'
import { AutonomousSaveTemplateBar } from './AutonomousSaveTemplateBar'
import {
  cliDisplayName,
  formatDurationMs,
  nodeStatusDotClass,
  nodeStatusLabel
} from './status-helpers'

type AutonomousTimelineStageProps = {
  paneId: PaneId
  snapshot: WorkflowRunSnapshot
}

function AutonomousTaskCard({
  runId,
  spec,
  runtime,
  detail,
  onInspect
}: {
  runId: string
  spec: WorkflowNodeSpec
  runtime: NodeRuntimeRecord | undefined
  detail: WorkflowNodeDetailResult | undefined
  onInspect: (target: InspectorTarget) => void
}): React.JSX.Element {
  const status = runtime?.status ?? 'Idle'
  const changedCount =
    detail?.manifest?.changedFiles.length ??
    (typeof runtime?.changedFileCount === 'number' ? runtime.changedFileCount : 0)
  const preview =
    status === 'Error'
      ? (runtime?.lastError?.message ?? '执行出错')
      : extractFinalConclusionPreview(detail?.manifest?.summary ?? '', 220)

  return (
    <div
      data-testid={`autonomous-task-card-${spec.nodeId}`}
      className="orca-orch-elevated flex flex-col gap-2 rounded-xl border border-white/[0.08] bg-[#141416] p-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', nodeStatusDotClass(status))} />
          <span className="truncate text-xs font-medium text-[#F4F4F5]">{spec.title}</span>
        </div>
        <button
          type="button"
          data-testid={`autonomous-task-inspect-${spec.nodeId}`}
          onClick={() => onInspect({ runId, nodeId: spec.nodeId })}
          className="shrink-0 text-[11px] text-[#A1A1AA] transition-colors hover:text-[#F4F4F5]"
        >
          查看详情
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#71717A]">
        <span>
          {spec.cliId === 'shell'
            ? '⚙ 命令 · 0 Token'
            : `${cliDisplayName(spec.cliId)}${spec.model ? ` · ${spec.model}` : ''}`}
        </span>
        <span>·</span>
        <span>{nodeStatusLabel(status)}</span>
        {runtime && runtime.usage.durationMs > 0 ? (
          <>
            <span>·</span>
            <span>{formatDurationMs(runtime.usage.durationMs)}</span>
          </>
        ) : null}
        {changedCount > 0 ? (
          <span className="inline-flex items-center gap-1 rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-[#D4D4D8]">
            <FileDiff size={10} aria-hidden />
            <span>{changedCount} 文件</span>
          </span>
        ) : null}
      </div>

      {preview ? (
        <div
          className={cn(
            'line-clamp-2 text-[11.5px] leading-relaxed',
            status === 'Error' ? 'text-[#FCA5A5]' : 'text-[#A1A1AA]'
          )}
        >
          {preview}
        </div>
      ) : null}
    </div>
  )
}

function AutonomousStepBlock({
  step,
  snapshot,
  specById,
  runtimeById,
  nodeDetailsByKey,
  onInspect
}: {
  step: AutonomousStepRecord
  snapshot: WorkflowRunSnapshot
  specById: ReadonlyMap<string, WorkflowNodeSpec>
  runtimeById: ReadonlyMap<string, NodeRuntimeRecord>
  nodeDetailsByKey: Record<string, WorkflowNodeDetailResult>
  onInspect: (target: InspectorTarget) => void
}): React.JSX.Element | null {
  if (step.kind === 'dispatch') {
    const cards = step.nodeIds
      .map((id) => ({ spec: specById.get(id), runtime: runtimeById.get(id) }))
      .filter((x): x is { spec: WorkflowNodeSpec; runtime: NodeRuntimeRecord | undefined } =>
        Boolean(x.spec)
      )
    return (
      <div data-testid={`autonomous-step-${step.stepIndex}`} className="flex flex-col gap-2.5">
        <div className="flex items-baseline gap-2">
          <span className="text-xs font-medium text-[#F4F4F5]">
            第 {step.stepIndex} 步 · {step.title}
          </span>
          {cards.length > 1 ? (
            <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-[#A1A1AA]">
              {cards.length} 项并行
            </span>
          ) : null}
        </div>
        {step.rationale ? <div className="text-xs text-[#71717A]">{step.rationale}</div> : null}
        <div
          className={cn(
            'grid gap-2.5',
            cards.length === 1
              ? 'grid-cols-1'
              : cards.length === 2
                ? 'grid-cols-1 sm:grid-cols-2'
                : 'grid-cols-1 sm:grid-cols-3'
          )}
        >
          {cards.map(({ spec, runtime }) => (
            <AutonomousTaskCard
              key={spec.nodeId}
              runId={snapshot.run.runId}
              spec={spec}
              runtime={runtime}
              detail={nodeDetailsByKey[nodeDetailKey(snapshot.run.runId, spec.nodeId)]}
              onInspect={onInspect}
            />
          ))}
        </div>
      </div>
    )
  }

  if ((step.kind === 'ask_user' || step.kind === 'breaker_pause') && step.userReply) {
    const replySummary = [step.userReply.selectedOption, step.userReply.freeText]
      .filter(Boolean)
      .join(' · ')
    return (
      <div
        data-testid={`autonomous-step-${step.stepIndex}`}
        className="flex flex-col gap-1 rounded-xl border border-white/[0.06] bg-[#141416]/60 px-3.5 py-2.5 text-xs"
      >
        <div className="text-[#A1A1AA]">
          第 {step.stepIndex} 步 · {step.title}
        </div>
        <div className="text-[#F4F4F5]">已确认：{replySummary}</div>
      </div>
    )
  }

  return null
}

export function AutonomousTimelineStage({
  paneId,
  snapshot
}: AutonomousTimelineStageProps): React.JSX.Element {
  const nodeDetailsByKey = useWorkflowOrchestratorStore((s) => s.nodeDetailsByKey)
  const boardCount = useWorkflowOrchestratorStore(
    (s) => s.boardByRunId[snapshot.run.runId]?.entries.length ?? 0
  )
  const inFlightActions = useWorkflowOrchestratorStore((s) => s.inFlightActions)
  const openBoardDrawer = useWorkflowOrchestratorStore((s) => s.openBoardDrawer)
  const openInspector = useWorkflowOrchestratorStore((s) => s.openInspector)
  const openApplyModal = useWorkflowOrchestratorStore((s) => s.openApplyModal)
  const cancelRun = useWorkflowOrchestratorStore((s) => s.cancelRun)
  const replyAutonomousQuestion = useWorkflowOrchestratorStore((s) => s.replyAutonomousQuestion)
  const saveAutonomousRunAsTemplate = useWorkflowOrchestratorStore(
    (s) => s.saveAutonomousRunAsTemplate
  )
  const openTemplateInPlanMode = useWorkflowOrchestratorStore((s) => s.openTemplateInPlanMode)

  const autonomous = snapshot.autonomous ?? null
  const specById = useMemo(
    () => new Map(snapshot.run.spec.nodes.map((n) => [n.nodeId, n])),
    [snapshot.run.spec.nodes]
  )
  const runtimeById = useMemo(
    () => new Map(snapshot.nodes.map((n) => [n.nodeId, n])),
    [snapshot.nodes]
  )

  const stepNum = Math.max(1, autonomous?.currentStepIndex ?? 1)
  const isWaitingReply =
    snapshot.run.state === 'WaitingUserReply' || autonomous?.status === 'waiting_user_reply'
  const isActive = snapshot.run.state === 'Running' || isWaitingReply
  const isFinished = autonomous?.status === 'finished' || snapshot.run.state === 'Completed'
  const isFailed = autonomous?.status === 'failed' || snapshot.run.state === 'Failed'
  const isCancelled = autonomous?.status === 'cancelled' || snapshot.run.state === 'Cancelled'
  const hasEffectiveNodes = snapshot.nodes.some((n) => n.status === 'Done')
  const applyable = hasGitApplyableWorktree(snapshot, nodeDetailsByKey)
  const goalText = snapshot.run.spec.autonomousConfig?.goal || snapshot.run.title
  const replyBusy = Boolean(inFlightActions[`auto_reply:${snapshot.run.runId}`])
  const cancelBusy = Boolean(inFlightActions[`cancel:${snapshot.run.runId}`])

  const statusSuffix = isWaitingReply
    ? ' · 等待你的决定'
    : isFinished
      ? ' · 已完成'
      : isFailed
        ? ' · 已终止'
        : isCancelled
          ? ' · 已停止'
          : ''

  return (
    <div
      data-testid="autonomous-timeline-stage"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0A0A0B]"
    >
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-white/[0.08] bg-[#0F0F11] px-4">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span
            className={cn(
              'h-2 w-2 shrink-0 rounded-full',
              isWaitingReply
                ? 'orca-orch-vital-warn'
                : isActive
                  ? 'orca-orch-vital-running'
                  : isFinished
                    ? 'bg-[#10B981]'
                    : isFailed
                      ? 'bg-[#EF4444]'
                      : 'bg-[#52525B]'
            )}
          />
          <span
            data-testid="autonomous-header-status"
            className="truncate font-medium text-[#F4F4F5]"
          >
            全自动推进 · 第 {stepNum} 步{statusSuffix}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {boardCount > 0 ? (
            <button
              type="button"
              data-testid="autonomous-board-btn"
              onClick={() => openBoardDrawer(snapshot.run.runId)}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#141416] px-2.5 text-xs text-[#A1A1AA] transition-colors hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
            >
              <ClipboardList size={12} aria-hidden />
              <span>纪要与产物</span>
              <span className="rounded bg-white/[0.08] px-1 text-[10px] text-[#D4D4D8]">
                {boardCount}
              </span>
            </button>
          ) : null}

          {isActive ? (
            <button
              type="button"
              data-testid="autonomous-stop-btn"
              disabled={cancelBusy}
              onClick={() => void cancelRun(snapshot.run.runId)}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.1] bg-[#141416] px-2.5 text-xs text-[#D4D4D8] transition-colors hover:border-[#EF4444]/40 hover:bg-[#EF4444]/10 hover:text-[#FCA5A5] disabled:opacity-40"
            >
              <Square size={10} fill="currentColor" aria-hidden />
              <span>停止</span>
            </button>
          ) : null}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 scrollbar-sleek">
        <div className="mx-auto flex w-full max-w-[780px] flex-col gap-5">
          <div className="ml-auto max-w-[84%] rounded-xl border border-white/[0.08] bg-[#1C1C1F] px-4 py-2.5 text-[13.5px] leading-relaxed text-[#F4F4F5] whitespace-pre-wrap">
            {goalText}
          </div>

          {(autonomous?.steps ?? []).map((step) => (
            <AutonomousStepBlock
              key={step.stepIndex}
              step={step}
              snapshot={snapshot}
              specById={specById}
              runtimeById={runtimeById}
              nodeDetailsByKey={nodeDetailsByKey}
              onInspect={openInspector}
            />
          ))}

          {autonomous?.status === 'deciding' && snapshot.run.state === 'Running' ? (
            <div className="flex items-center gap-2 text-xs text-[#A1A1AA]">
              <Loader2 size={13} className="animate-spin text-[#38BDF8]" aria-hidden />
              <span>正在分析结果并决定下一步…</span>
            </div>
          ) : null}

          {isWaitingReply && autonomous?.pendingQuestion ? (
            <AutonomousQuestionCard
              prompt={autonomous.pendingQuestion}
              submitting={replyBusy}
              onSubmit={(opt, text) => replyAutonomousQuestion(snapshot.run.runId, opt, text)}
            />
          ) : null}

          {isFinished && autonomous?.finalSummary ? (
            <div
              data-testid="autonomous-finish-card"
              className="orca-orch-elevated flex flex-col gap-3 rounded-2xl border border-[#10B981]/25 bg-[#141416] p-4"
            >
              <div className="flex items-center gap-2 text-xs font-medium text-[#10B981]">
                <CheckCircle2 size={14} aria-hidden />
                <span>已完成交付</span>
              </div>
              <div className="orca-orch-markdown text-[13.5px] text-[#E4E4E7]">
                <CommentMarkdownAsync content={autonomous.finalSummary} />
              </div>
              {hasEffectiveNodes ? (
                <div className="flex items-center justify-end border-t border-white/[0.06] pt-2.5">
                  <AutonomousSaveTemplateBar
                    defaultName={snapshot.run.title}
                    onSave={(name) => saveAutonomousRunAsTemplate(snapshot.run.runId, name)}
                    onFineTune={(tpl) => openTemplateInPlanMode(paneId, tpl)}
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          {isFailed ? (
            <div className="flex items-start gap-2.5 rounded-xl border border-[#EF4444]/25 bg-[#EF4444]/10 px-4 py-3 text-xs text-[#FCA5A5]">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
              <div className="min-w-0 flex-1">
                {autonomous?.failureReason || '全自动推进因阻塞已终止。'}
              </div>
            </div>
          ) : null}

          {applyable ? (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.12] bg-[#141416] px-4 py-3">
              <div className="flex items-center gap-2 text-xs text-[#F4F4F5]">
                <CheckCircle2 size={14} className="text-[#10B981]" aria-hidden />
                <span>编排产物已就绪</span>
              </div>
              <button
                type="button"
                data-testid="open-apply-result-btn"
                onClick={() => {
                  const targetNodeId = pickDefaultApplyNodeId(snapshot, nodeDetailsByKey)
                  if (targetNodeId) {
                    openApplyModal({ runId: snapshot.run.runId, nodeId: targetNodeId })
                  }
                }}
                className="orca-orch-cta inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs"
              >
                <GitMerge size={12} aria-hidden />
                <span>验收并合回代码</span>
              </button>
            </div>
          ) : null}
        </div>
      </div>

      <div className="flex h-10 shrink-0 items-center justify-center border-t border-white/[0.06] bg-[#0A0A0B] px-5 text-xs text-[#71717A]">
        {isWaitingReply
          ? '请在上方确认卡片中选择方向并继续'
          : isActive
            ? '全自动推进中，随时可点击右上角「停止」终止任务'
            : isFinished
              ? '任务已完成 · 可点击「查看详情」回顾任意步骤'
              : isCancelled
                ? '已手动停止当前推进'
                : '本次推进已结束'}
      </div>
    </div>
  )
}
