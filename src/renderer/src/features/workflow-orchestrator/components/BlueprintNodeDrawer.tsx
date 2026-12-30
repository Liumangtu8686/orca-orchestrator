import React from 'react'
import {
  firstNonBlank,
  foldLiveStreamText,
  isLiveAttemptStatus,
  liveRoundLabel,
  preferAttemptList,
  resolveAttemptDurationMs
} from '../../../../../shared/workflow/blueprint-live-attempt'
import { Code2, FileText, RotateCcw, Terminal, Users, X } from 'lucide-react'
import { CommentMarkdownAsync } from '@/components/comment-markdown/comment-markdown-lazy'
import { cn } from '@/lib/class-names'
import { formatFriendlyWorkflowError } from '../../../../../shared/workflow/workflow-error-copy'
import { cleanStructuredStreamText } from '../../../../../shared/workflow/workflow-output-sanitizer'
import type {
  BlueprintNode,
  CliRadarEntry,
  NodeRuntimeRecord,
  WorkflowBlueprint,
  WorkflowNodeDetailResult,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import type { BlueprintAutoSaveStatus, BlueprintNodeDrawerTab } from '../store/orchestrator-types'
import type { BlueprintCanvasViewMode } from '../utils/blueprint-canvas-layout'
import { BlueprintNodeConfigForm } from './BlueprintNodeConfigForm'
import { formatDurationMs, nodeStatusLabel } from './status-helpers'
import { useLiveClock } from './use-live-clock'

const EMPTY_CHUNKS: readonly string[] = []

type BlueprintNodeDrawerProps = {
  blueprint: WorkflowBlueprint
  node: BlueprintNode
  stageIndex: number
  viewMode: BlueprintCanvasViewMode
  tab: BlueprintNodeDrawerTab
  onTabChange: (tab: BlueprintNodeDrawerTab) => void
  onClose: () => void
  snapshot: WorkflowRunSnapshot | null
  runtime?: NodeRuntimeRecord
  detail?: WorkflowNodeDetailResult
  clis: CliRadarEntry[]
  autoSaveStatus: BlueprintAutoSaveStatus
  canDelete: boolean
  onSaveNode: (updatedNode: BlueprintNode) => Promise<boolean>
  onDeleteNode: () => void
  liveChunks?: readonly string[]
}

function BlueprintNodeLivePanel({
  node,
  snapshot,
  runtime,
  detail,
  liveChunks = EMPTY_CHUNKS
}: {
  node: BlueprintNode
  snapshot: WorkflowRunSnapshot | null
  runtime?: NodeRuntimeRecord
  detail?: WorkflowNodeDetailResult
  liveChunks?: readonly string[]
}): React.JSX.Element {
  const bpState = snapshot?.blueprintState ?? null
  const attempts = preferAttemptList(
    (detail?.blueprintAttempts ?? []).filter((a) => a.nodeId === node.nodeId),
    (bpState?.attempts ?? []).filter((a) => a.nodeId === node.nodeId)
  )
  const rejectHistory = (detail?.rejectHistory ?? bpState?.rejectHistory ?? []).filter(
    (h) => h.fromNodeId === node.nodeId || h.toNodeId === node.nodeId
  )
  const liveAttempt = Boolean(runtime && isLiveAttemptStatus(runtime.status))
  const nowMs = useLiveClock(liveAttempt)
  const roundLabel = liveRoundLabel(runtime?.attemptSeq ?? 1, runtime?.status)
  const durationMs = runtime
    ? resolveAttemptDurationMs({
        status: runtime.status,
        attemptStartedAt: runtime.attemptStartedAt,
        usageDurationMs: runtime.usage.durationMs,
        previousDurationMs: attempts.at(-1)?.durationMs ?? 0,
        nowMs
      })
    : 0
  const durationText =
    liveAttempt && durationMs < 1000 ? '0s' : durationMs > 0 ? formatDurationMs(durationMs) : '—'
  const shownAttemptSeq = liveAttempt ? runtime?.attemptSeq : attempts.at(-1)?.attemptSeq
  const priorAttempts = attempts.filter((attempt) => attempt.attemptSeq !== shownAttemptSeq)
  const liveText = liveAttempt ? foldLiveStreamText(liveChunks).trim() : ''
  const titleById = new Map(
    (bpState?.blueprint.stages ?? []).flatMap((s) => s.nodes.map((n) => [n.nodeId, n.title]))
  )
  const rawCleanedSummary = cleanStructuredStreamText(
    runtime?.status === 'Error'
      ? firstNonBlank(
          runtime.lastError?.message,
          detail?.manifest?.summary,
          attempts.at(-1)?.summary
        )
      : firstNonBlank(detail?.manifest?.summary, attempts.at(-1)?.summary)
  )
  const cleanedSummary =
    runtime?.status === 'Error' && node.nodeKind === 'ai'
      ? formatFriendlyWorkflowError(rawCleanedSummary, node.cliId).message
      : rawCleanedSummary
  const artifacts = detail?.manifest?.artifacts ?? attempts.at(-1)?.artifacts ?? []

  if (!snapshot) {
    return (
      <div className="flex flex-col gap-2 py-8 text-center text-xs text-[#71717A]">
        <div>当前尚未进入运行态</div>
        <div>在底部输入任务需求发起运行后，此处将展示该节点的执行输出与退回记录</div>
      </div>
    )
  }

  return (
    <div data-testid="blueprint-node-live-panel" className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/[0.08] bg-[#141416] p-3 text-xs">
        <div>
          <div className="text-[11px] text-[#71717A]">当前状态</div>
          <div
            className="mt-0.5 font-medium text-[#F4F4F5]"
            data-testid="blueprint-node-round-label"
          >
            {roundLabel ?? (runtime ? nodeStatusLabel(runtime.status) : '待执行')}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-[#71717A]">本轮耗时</div>
          <div className="mt-0.5 font-mono text-[#F4F4F5]" data-testid="blueprint-node-duration">
            {durationText}
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="text-xs font-medium text-[#D4D4D8]">
          {liveAttempt ? '本轮执行输出' : '执行输出'}
        </div>
        {liveAttempt ? (
          liveText ? (
            <div
              data-testid="blueprint-node-live-output"
              className="orca-orch-markdown scrollbar-sleek max-h-72 overflow-auto rounded-xl border border-white/[0.08] bg-[#141416] p-3 text-xs"
            >
              <CommentMarkdownAsync content={liveText} />
            </div>
          ) : (
            <div className="rounded-xl border border-white/[0.06] bg-[#141416]/60 p-3 text-xs text-[#71717A]">
              本轮输出生成中
            </div>
          )
        ) : cleanedSummary || foldLiveStreamText(liveChunks).trim() ? (
          <div
            data-testid="blueprint-node-settled-output"
            className="orca-orch-markdown rounded-xl border border-white/[0.08] bg-[#141416] p-3 text-xs"
          >
            <CommentMarkdownAsync
              content={cleanedSummary || foldLiveStreamText(liveChunks).trim()}
            />
          </div>
        ) : (
          <div className="rounded-xl border border-white/[0.06] bg-[#141416]/60 p-3 text-xs text-[#71717A]">
            暂无输出内容
          </div>
        )}
      </div>

      {priorAttempts.length > 0 ? (
        <details className="rounded-xl border border-white/[0.08] bg-[#141416]/70 px-3 py-2 text-xs">
          <summary className="cursor-pointer text-[#A1A1AA]">
            上一轮记录（{priorAttempts.length}）
          </summary>
          <div className="mt-2 flex flex-col gap-2">
            {priorAttempts.map((attempt) => (
              <div key={`${attempt.attemptSeq}_${attempt.createdAt}`} className="text-[#D4D4D8]">
                <div className="text-[11px] text-[#71717A]">
                  第 {attempt.attemptSeq} 轮 · {formatDurationMs(attempt.durationMs)}
                </div>
                {attempt.summary ? (
                  <div className="mt-1 whitespace-pre-wrap text-[11.5px] leading-relaxed">
                    {attempt.summary}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </details>
      ) : null}

      {artifacts.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <div className="text-xs font-medium text-[#D4D4D8]">产出物（{artifacts.length}）</div>
          <div className="flex flex-col gap-1">
            {artifacts.map((art) => (
              <div
                key={art.name}
                className="flex items-center gap-2 rounded-lg border border-white/[0.08] bg-[#141416] px-2.5 py-2 text-xs text-[#D4D4D8]"
              >
                <FileText size={12} className="shrink-0 text-[#71717A]" aria-hidden />
                <span className="truncate font-mono text-[11px]">{art.relativePath}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5 text-xs font-medium text-[#D4D4D8]">
          <RotateCcw size={12} className="text-[#F87171]" aria-hidden />
          <span>退回历史（{rejectHistory.length}）</span>
        </div>
        {rejectHistory.length === 0 ? (
          <div className="rounded-xl border border-white/[0.06] bg-[#141416]/50 px-3 py-2.5 text-xs text-[#71717A]">
            暂无退回记录
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {rejectHistory.map((item) => (
              <div
                key={`${item.loopIndex}_${item.fromNodeId}_${item.createdAt}`}
                className="rounded-xl border border-[#EF4444]/25 bg-[#1B1012] p-2.5 text-xs"
              >
                <div className="flex items-center justify-between text-[11px] text-[#FCA5A5]">
                  <span>
                    第 {item.loopIndex} 次 · {titleById.get(item.fromNodeId) ?? item.fromNodeId} →{' '}
                    {titleById.get(item.toNodeId) ?? item.toNodeId}
                  </span>
                </div>
                <div className="mt-1 text-[11.5px] text-[#E4E4E7]">{item.reason}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export function BlueprintNodeDrawer({
  blueprint,
  node,
  stageIndex,
  viewMode,
  tab,
  onTabChange,
  onClose,
  snapshot,
  runtime,
  detail,
  clis,
  autoSaveStatus,
  canDelete,
  onSaveNode,
  onDeleteNode,
  liveChunks = EMPTY_CHUNKS
}: BlueprintNodeDrawerProps): React.JSX.Element {
  const isEditMode = viewMode === 'edit'
  const effectiveTab = isEditMode ? 'config' : tab

  return (
    <aside
      data-testid="blueprint-node-drawer"
      className="flex h-full w-[320px] xl:w-[340px] shrink-0 flex-col border-l border-white/[0.1] bg-[#111114]"
    >
      <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          {node.nodeKind === 'shell' ? (
            <Terminal size={14} className="shrink-0 text-[#A1A1AA]" aria-hidden />
          ) : node.nodeKind === 'human_gate' ? (
            <Users size={14} className="shrink-0 text-[#F59E0B]" aria-hidden />
          ) : (
            <Code2 size={14} className="shrink-0 text-[#38BDF8]" aria-hidden />
          )}
          <span className="truncate text-[13px] font-semibold text-[#F4F4F5]">{node.title}</span>
        </div>
        <button
          type="button"
          data-testid="blueprint-drawer-close-btn"
          onClick={onClose}
          aria-label="关闭节点抽屉"
          className="rounded p-1 text-[#71717A] hover:bg-white/[0.08] hover:text-[#F4F4F5]"
        >
          <X size={14} />
        </button>
      </div>

      {!isEditMode ? (
        <div
          className="grid shrink-0 grid-cols-2 border-b border-white/[0.08] px-3"
          role="tablist"
          aria-label="节点面板切换"
        >
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'live'}
            data-testid="blueprint-drawer-tab-live"
            onClick={() => onTabChange('live')}
            className={cn(
              'border-b-2 py-2.5 text-xs font-medium transition-colors',
              effectiveTab === 'live'
                ? 'border-[#38BDF8] text-[#F4F4F5]'
                : 'border-transparent text-[#71717A] hover:text-[#D4D4D8]'
            )}
          >
            执行实况
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'config'}
            data-testid="blueprint-drawer-tab-config"
            onClick={() => onTabChange('config')}
            className={cn(
              'border-b-2 py-2.5 text-xs font-medium transition-colors',
              effectiveTab === 'config'
                ? 'border-[#38BDF8] text-[#F4F4F5]'
                : 'border-transparent text-[#71717A] hover:text-[#D4D4D8]'
            )}
          >
            节点编排
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 scrollbar-sleek">
        {effectiveTab === 'live' ? (
          <BlueprintNodeLivePanel
            node={node}
            snapshot={snapshot}
            runtime={runtime}
            detail={detail}
            liveChunks={liveChunks}
          />
        ) : (
          <>
            {!isEditMode ? (
              <div className="mb-3 rounded-lg border border-white/[0.08] bg-[#141416] px-2.5 py-2 text-[11px] text-[#A1A1AA]">
                此处修改将自动保存至工作模式，仅对下次新发起的运行生效。
              </div>
            ) : null}
            <BlueprintNodeConfigForm
              key={`${blueprint.blueprintId}_${node.nodeId}`}
              blueprint={blueprint}
              node={node}
              stageIndex={stageIndex}
              clis={clis}
              autoSaveStatus={autoSaveStatus}
              canDelete={canDelete}
              onAutoSave={onSaveNode}
              onDeleteNode={onDeleteNode}
            />
          </>
        )}
      </div>
    </aside>
  )
}
