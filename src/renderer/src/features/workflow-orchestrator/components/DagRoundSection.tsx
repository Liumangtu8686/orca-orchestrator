import React, { useMemo, useState } from 'react'
import { ArrowRight, Check, CheckCircle2, FileDiff, GitMerge, RotateCcw } from 'lucide-react'
import { CommentMarkdownAsync } from '@/components/comment-markdown/comment-markdown-lazy'
import { cn } from '@/lib/class-names'
import type {
  WorkflowNodeDetailResult,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import {
  groupRunNodesIntoStages,
  hasGitApplyableWorktree,
  pickDefaultApplyNodeId
} from '../store/orchestrator-draft-helpers'
import { nodeDetailKey } from '../store/orchestrator-store'
import type { InspectorTarget, StageActivityItem } from '../store/orchestrator-types'
import {
  cliDisplayName,
  countDiffStats,
  extractCleanDispatchText,
  formatDurationMs,
  nodeStatusDotClass,
  nodeStatusLabel
} from './status-helpers'

type DagRoundSectionProps = {
  roundSnapshot: WorkflowRunSnapshot
  showRoundDivider: boolean
  activities: StageActivityItem[]
  nodeDetailsByKey: Record<string, WorkflowNodeDetailResult>
  inFlightActions?: Record<string, boolean>
  onInspect: (target: InspectorTarget) => void
  onOpenApply: (target: InspectorTarget) => void
  onApproveNode?: (runId: string, nodeId: string) => Promise<boolean>
  onRejectRetryNode?: (runId: string, nodeId: string, overridePrompt?: string) => Promise<boolean>
}

function InlineApprovalBar({
  nodeId,
  basePrompt,
  busy,
  onApprove,
  onRejectRetry
}: {
  nodeId: string
  basePrompt: string
  busy: boolean
  onApprove: () => Promise<boolean>
  onRejectRetry: (overridePrompt?: string) => Promise<boolean>
}): React.JSX.Element {
  const [rejecting, setRejecting] = useState(false)
  const [feedback, setFeedback] = useState('')

  const handleSubmitReject = async (): Promise<void> => {
    if (busy) {
      return
    }
    const trimmed = feedback.trim()
    const overridePrompt = trimmed
      ? `${basePrompt}\n\n[修改意见]\n${trimmed}`.slice(0, 32_768)
      : undefined
    const ok = await onRejectRetry(overridePrompt)
    if (ok) {
      setFeedback('')
      setRejecting(false)
    }
  }

  return (
    <div
      data-testid={`inline-approval-bar-${nodeId}`}
      className="flex flex-col gap-2 rounded-xl border border-[#F59E0B]/25 bg-[#141416] px-3.5 py-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-[#FCD34D]">该步骤已暂停，等待你的确认</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid={`inline-reject-btn-${nodeId}`}
            disabled={busy}
            onClick={() => setRejecting((v) => !v)}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/[0.1] bg-[#1C1C1F] px-2.5 text-xs text-[#D4D4D8] transition-colors hover:bg-[#232327] hover:text-[#F4F4F5] disabled:opacity-40"
          >
            <RotateCcw size={11} aria-hidden />
            <span>打回重跑</span>
          </button>
          <button
            type="button"
            data-testid={`inline-approve-btn-${nodeId}`}
            disabled={busy}
            onClick={() => void onApprove()}
            className="orca-orch-cta inline-flex h-7 items-center gap-1 rounded-lg px-3 text-xs disabled:opacity-40"
          >
            <Check size={12} aria-hidden />
            <span>继续下一步</span>
          </button>
        </div>
      </div>

      {rejecting ? (
        <div className="flex items-center gap-1.5 border-t border-white/[0.06] pt-2">
          <input
            type="text"
            autoFocus
            data-testid={`inline-reject-input-${nodeId}`}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void handleSubmitReject()
              } else if (e.key === 'Escape') {
                e.preventDefault()
                setRejecting(false)
              }
            }}
            placeholder="输入修改意见后回车打回重跑（留空则直接重跑）…"
            className="min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-[#0A0A0B] px-2.5 py-1.5 text-xs text-[#F4F4F5] placeholder:text-[#52525B] focus:border-white/25 focus:outline-none"
          />
          <button
            type="button"
            data-testid={`inline-reject-submit-${nodeId}`}
            disabled={busy}
            onClick={() => void handleSubmitReject()}
            className="orca-orch-cta inline-flex h-7 shrink-0 items-center rounded-lg px-2.5 text-xs disabled:opacity-40"
          >
            确认重跑
          </button>
          <button
            type="button"
            onClick={() => {
              setRejecting(false)
              setFeedback('')
            }}
            className="inline-flex h-7 shrink-0 items-center rounded-lg px-2 text-xs text-[#A1A1AA] hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
          >
            取消
          </button>
        </div>
      ) : null}
    </div>
  )
}

export function DagRoundSection({
  roundSnapshot,
  showRoundDivider,
  activities,
  nodeDetailsByKey,
  inFlightActions = {},
  onInspect,
  onOpenApply,
  onApproveNode,
  onRejectRetryNode
}: DagRoundSectionProps): React.JSX.Element {
  const layers = useMemo(() => groupRunNodesIntoStages(roundSnapshot), [roundSnapshot])
  const specById = useMemo(
    () => new Map(roundSnapshot.run.spec.nodes.map((n) => [n.nodeId, n])),
    [roundSnapshot]
  )
  const runtimeById = useMemo(
    () => new Map(roundSnapshot.nodes.map((n) => [n.nodeId, n])),
    [roundSnapshot]
  )
  const applyable = hasGitApplyableWorktree(roundSnapshot, nodeDetailsByKey)
  const firstAiNode = roundSnapshot.run.spec.nodes.find((n) => n.cliId !== 'shell')
  const launchPrompt =
    activities.find((a) => a.kind === 'lifecycle')?.detail ||
    extractCleanDispatchText(firstAiNode?.prompt, roundSnapshot.run.title)

  return (
    <div data-testid={`dag-round-${roundSnapshot.run.roundIndex}`} className="flex flex-col gap-6">
      {showRoundDivider ? (
        <div className="flex items-center gap-3 text-[11px] text-[#71717A]">
          <div className="h-px flex-1 bg-white/[0.07]" />
          <span>第 {roundSnapshot.run.roundIndex} 轮</span>
          <div className="h-px flex-1 bg-white/[0.07]" />
        </div>
      ) : null}

      <div className="ml-auto max-w-[84%] rounded-xl border border-white/[0.08] bg-[#1C1C1F] px-4 py-2.5 text-[13.5px] leading-relaxed text-[#F4F4F5] whitespace-pre-wrap">
        {launchPrompt}
      </div>

      {layers.map((layerIds, sIdx) => {
        const stageNodes = layerIds
          .map((id) => ({ spec: specById.get(id), runtime: runtimeById.get(id) }))
          .filter(
            (
              x
            ): x is {
              spec: NonNullable<typeof x.spec>
              runtime: NonNullable<typeof x.runtime>
            } => Boolean(x.spec && x.runtime)
          )
        const startedNodes = stageNodes.filter((n) => n.runtime.status !== 'Idle')
        if (startedNodes.length === 0) {
          return null
        }

        const isParallelRunning =
          stageNodes.length > 1 &&
          stageNodes.some(
            (n) => n.runtime.status === 'Running' || n.runtime.status === 'WaitingApproval'
          )

        return (
          <div key={layerIds.join('_')} className="flex flex-col gap-4">
            {isParallelRunning ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2 text-xs font-medium text-[#F4F4F5]">
                  <span className="orca-orch-vital-running h-1.5 w-1.5 rounded-full" />
                  <span>阶段 {sIdx + 1} 并行进行中…</span>
                </div>
                <ul className="flex flex-col gap-1 pl-4 text-xs text-[#A1A1AA]">
                  {stageNodes.map(({ spec, runtime }) => (
                    <li key={spec.nodeId} className="flex items-center gap-2">
                      <span
                        className={cn(
                          'h-1.5 w-1.5 shrink-0 rounded-full',
                          nodeStatusDotClass(runtime.status)
                        )}
                      />
                      <button
                        type="button"
                        onClick={() =>
                          onInspect({ runId: roundSnapshot.run.runId, nodeId: spec.nodeId })
                        }
                        className="text-left hover:text-[#F4F4F5]"
                      >
                        <span className="text-[#D4D4D8]">
                          {spec.cliId === 'shell'
                            ? '⚙ 命令 · 0 Token'
                            : `${cliDisplayName(spec.cliId)}${spec.model ? ` · ${spec.model}` : ''}`}
                        </span>
                        <span className="mx-1.5 text-[#52525B]">·</span>
                        <span>{spec.title}</span>
                        <span className="ml-1.5 text-[#71717A]">
                          ({nodeStatusLabel(runtime.status)})
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {startedNodes.map(({ spec, runtime }) => {
              const dKey = nodeDetailKey(roundSnapshot.run.runId, spec.nodeId)
              const detail = nodeDetailsByKey[dKey]
              const changedFiles = detail?.manifest?.changedFiles ?? []
              const diffStats = countDiffStats(detail?.diff.content)
              const reportText =
                detail?.manifest?.summary ||
                runtime.lastError?.message ||
                (runtime.status === 'WaitingApproval' ? `${spec.title} 已执行完成，等待确认。` : '')

              if (!reportText && changedFiles.length === 0 && runtime.status === 'Running') {
                return null
              }

              const actionBusy = Boolean(
                inFlightActions[`approve:${roundSnapshot.run.runId}:${spec.nodeId}`] ||
                inFlightActions[`retry:${roundSnapshot.run.runId}:${spec.nodeId}`]
              )

              return (
                <div key={spec.nodeId} className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span
                        className={cn(
                          'h-1.5 w-1.5 rounded-full',
                          nodeStatusDotClass(runtime.status)
                        )}
                      />
                      <span className="font-medium text-[#F4F4F5]">
                        {spec.cliId === 'shell'
                          ? '⚙ 命令 · 0 Token'
                          : `${cliDisplayName(spec.cliId)}${spec.model ? ` · ${spec.model}` : ''}`}
                      </span>
                      <span className="text-[#71717A]">{spec.title}</span>
                      {runtime.usage.durationMs > 0 ? (
                        <span className="text-[#71717A]">
                          · {formatDurationMs(runtime.usage.durationMs)}
                        </span>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onInspect({ runId: roundSnapshot.run.runId, nodeId: spec.nodeId })
                      }
                      className="text-[11.5px] text-[#A1A1AA] hover:text-[#F4F4F5]"
                    >
                      查看详情
                    </button>
                  </div>

                  {reportText ? (
                    spec.cliId === 'shell' ? (
                      <pre className="max-h-56 overflow-auto rounded-xl border border-white/[0.08] bg-[#141416] p-3 font-mono text-[11.5px] leading-relaxed text-[#D4D4D8] whitespace-pre-wrap scrollbar-sleek">
                        {reportText}
                      </pre>
                    ) : (
                      <div className="orca-orch-markdown">
                        <CommentMarkdownAsync content={reportText} />
                      </div>
                    )
                  ) : null}

                  {changedFiles.length > 0 ? (
                    <div className="flex items-center justify-between rounded-xl border border-white/[0.08] bg-[#141416] px-3.5 py-2 text-xs">
                      <div className="flex items-center gap-2 text-[#D4D4D8]">
                        <FileDiff size={13} className="text-[#71717A]" aria-hidden />
                        <span>已更改 {changedFiles.length} 个文件</span>
                        {diffStats.added > 0 || diffStats.deleted > 0 ? (
                          <>
                            <span className="font-mono text-[#10B981]">+{diffStats.added}</span>
                            <span className="font-mono text-[#EF4444]">-{diffStats.deleted}</span>
                          </>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onInspect({ runId: roundSnapshot.run.runId, nodeId: spec.nodeId })
                        }
                        className="inline-flex items-center gap-1 text-[#D4D4D8] hover:text-[#F4F4F5]"
                      >
                        <span>审查</span>
                        <ArrowRight size={12} />
                      </button>
                    </div>
                  ) : null}

                  {runtime.status === 'WaitingApproval' && onApproveNode && onRejectRetryNode ? (
                    <InlineApprovalBar
                      nodeId={spec.nodeId}
                      basePrompt={runtime.promptOverride ?? spec.prompt}
                      busy={actionBusy}
                      onApprove={() => onApproveNode(roundSnapshot.run.runId, spec.nodeId)}
                      onRejectRetry={(overridePrompt) =>
                        onRejectRetryNode(roundSnapshot.run.runId, spec.nodeId, overridePrompt)
                      }
                    />
                  ) : null}
                </div>
              )
            })}
          </div>
        )
      })}

      {applyable ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.12] bg-[#141416] px-4 py-3">
          <div className="flex items-center gap-2 text-xs text-[#F4F4F5]">
            <CheckCircle2 size={14} className="text-[#10B981]" aria-hidden />
            <span>
              {showRoundDivider
                ? `第 ${roundSnapshot.run.roundIndex} 轮编排产物已就绪`
                : '编排产物已就绪'}
            </span>
          </div>
          <button
            type="button"
            data-testid="open-apply-result-btn"
            onClick={() => {
              const targetNodeId = pickDefaultApplyNodeId(roundSnapshot, nodeDetailsByKey)
              if (targetNodeId) {
                onOpenApply({ runId: roundSnapshot.run.runId, nodeId: targetNodeId })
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
  )
}
