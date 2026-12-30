import React, { useMemo } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  GitMerge,
  Loader2,
  PauseCircle,
  Play,
  RotateCcw,
  Square
} from 'lucide-react'
import { CommentMarkdownAsync } from '@/components/comment-markdown/comment-markdown-lazy'
import { cn } from '@/lib/class-names'
import { formatFriendlyWorkflowError } from '../../../../../shared/workflow/workflow-error-copy'
import type {
  WorkflowCliId,
  WorkflowEffort,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import {
  hasGitApplyableWorktree,
  pickDefaultApplyNodeId
} from '../store/orchestrator-draft-helpers'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import type { PaneId } from '../store/orchestrator-types'
import { AutonomousFollowUpBar } from './AutonomousFollowUpBar'
import { AutonomousQuestionCard } from './AutonomousQuestionCard'
import { AutonomousStepBlock } from './AutonomousTimelineSteps'
import { cliDisplayName } from './status-helpers'

type AutonomousTimelineStageProps = {
  paneId: PaneId
  snapshot: WorkflowRunSnapshot
  coordinatorModelOverride?: {
    cliId: WorkflowCliId
    model: string | null
    effort: WorkflowEffort
  } | null
  modelSlot?: React.ReactNode
}

export function AutonomousTimelineStage({
  snapshot,
  coordinatorModelOverride,
  modelSlot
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
  const resumeAutonomousRun = useWorkflowOrchestratorStore((s) => s.resumeAutonomousRun)
  const continueAutonomousRun = useWorkflowOrchestratorStore((s) => s.continueAutonomousRun)
  const retryAutonomousRun = useWorkflowOrchestratorStore((s) => s.retryAutonomousRun)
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
  const isPaused = autonomous?.status === 'paused' || snapshot.run.state === 'Paused'
  const isWaitingReply =
    !isPaused &&
    (snapshot.run.state === 'WaitingUserReply' || autonomous?.status === 'waiting_user_reply')
  const isActive = snapshot.run.state === 'Running' || isWaitingReply
  const isFinished = autonomous?.status === 'finished' || snapshot.run.state === 'Completed'
  const isBlocked = snapshot.run.state === 'Blocked'
  const isFailed = autonomous?.status === 'failed' || snapshot.run.state === 'Failed' || isBlocked
  const isCancelled = autonomous?.status === 'cancelled' || snapshot.run.state === 'Cancelled'
  const applyable = hasGitApplyableWorktree(snapshot, nodeDetailsByKey)
  const goalText = snapshot.run.spec.autonomousConfig?.goal || snapshot.run.title
  const replyBusy = Boolean(inFlightActions[`auto_reply:${snapshot.run.runId}`])
  const resumeBusy = Boolean(inFlightActions[`auto_resume:${snapshot.run.runId}`])
  const continueBusy = Boolean(inFlightActions[`auto_continue:${snapshot.run.runId}`])
  const retryBusy = Boolean(inFlightActions[`auto_retry:${snapshot.run.runId}`])
  const cancelBusy = Boolean(inFlightActions[`cancel:${snapshot.run.runId}`])

  const friendlyFailureText = formatFriendlyWorkflowError(
    autonomous?.failureReason || '全自动推进因异常已中断，可点击下方按钮重试或切换模型后继续。',
    snapshot.run.spec.autonomousConfig?.cliId
  ).message

  const statusSuffix = isPaused
    ? ' · 已暂停'
    : isWaitingReply
      ? ' · 等待你的决定'
      : isFinished
        ? ' · 已完成'
        : isFailed
          ? ' · 报错中断'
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

          {(autonomous?.steps ?? [])
            .filter((step) => !(isFinished && step.kind === 'finish'))
            .map((step) => (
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
              onSubmit={(opt, text, intent) =>
                replyAutonomousQuestion(snapshot.run.runId, opt, text, intent)
              }
            />
          ) : null}

          {isPaused ? (
            <div
              data-testid="autonomous-paused-card"
              className="flex items-center justify-between gap-3 rounded-xl border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-4 py-3 text-xs text-[#FCD34D]"
            >
              <div className="flex items-center gap-2">
                <PauseCircle size={14} className="shrink-0" aria-hidden />
                <span>已暂停推进（0 Token 挂起中），准备好后可随时一键恢复。</span>
              </div>
              <button
                type="button"
                data-testid="autonomous-resume-btn"
                disabled={resumeBusy}
                onClick={() =>
                  void resumeAutonomousRun(
                    snapshot.run.runId,
                    coordinatorModelOverride ?? undefined
                  )
                }
                className="orca-orch-cta inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs disabled:opacity-40"
              >
                <Play size={11} aria-hidden />
                <span>{resumeBusy ? '恢复中…' : '恢复推进'}</span>
              </button>
            </div>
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
            </div>
          ) : null}

          {isFailed ? (
            <div
              data-testid="autonomous-failed-card"
              className="flex items-start gap-2.5 rounded-xl border border-[#EF4444]/25 bg-[#EF4444]/10 px-4 py-3 text-xs text-[#FCA5A5]"
            >
              <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
              <div className="min-w-0 flex-1">{friendlyFailureText}</div>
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

      <div
        className={cn(
          'shrink-0 border-t border-white/[0.06] bg-[#0A0A0B] px-5 text-xs text-[#71717A]',
          isFinished || isCancelled
            ? 'py-3'
            : 'flex min-h-11 items-center justify-between gap-3 py-2'
        )}
      >
        {isFinished || isCancelled ? null : modelSlot}
        {isPaused ? (
          <>
            <span>已暂停推进 · 0 Token 挂起中</span>
            <button
              type="button"
              data-testid="autonomous-footer-resume-btn"
              disabled={resumeBusy}
              onClick={() =>
                void resumeAutonomousRun(snapshot.run.runId, coordinatorModelOverride ?? undefined)
              }
              className="inline-flex h-7 items-center gap-1 rounded-md border border-[#F59E0B]/35 bg-[#F59E0B]/15 px-2.5 text-xs font-medium text-[#FCD34D] hover:bg-[#F59E0B]/25 disabled:opacity-40"
            >
              <Play size={11} aria-hidden />
              <span>恢复推进</span>
            </button>
          </>
        ) : isFailed ? (
          <>
            <span className="text-[#FCA5A5]">推进因异常中断</span>
            <button
              type="button"
              data-testid="autonomous-footer-retry-btn"
              disabled={retryBusy}
              onClick={() =>
                void retryAutonomousRun(snapshot.run.runId, coordinatorModelOverride ?? undefined)
              }
              className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.14] bg-[#1C1C1F] px-2.5 text-xs font-medium text-[#F4F4F5] hover:bg-[#27272B] disabled:opacity-40"
            >
              <RotateCcw size={11} aria-hidden />
              <span>
                {retryBusy
                  ? '重试中…'
                  : coordinatorModelOverride
                    ? `用 ${cliDisplayName(coordinatorModelOverride.cliId)} 继续重试`
                    : '重试决策'}
              </span>
            </button>
          </>
        ) : isWaitingReply ? (
          '请在上方确认卡片中选择方向并继续'
        ) : isActive ? (
          '全自动推进中，随时可点击右上角「停止」终止任务'
        ) : isFinished || isCancelled ? (
          <AutonomousFollowUpBar
            busy={continueBusy}
            modelSlot={modelSlot}
            onSend={(message) => continueAutonomousRun(snapshot.run.runId, message)}
          />
        ) : (
          '本次推进已结束'
        )}
      </div>
    </div>
  )
}
