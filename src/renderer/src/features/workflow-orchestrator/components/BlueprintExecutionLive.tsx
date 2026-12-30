import React, { useEffect, useRef, useState } from 'react'
import { Copy, Maximize2 } from 'lucide-react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  firstNonBlank,
  foldLiveStreamText,
  isLiveAttemptStatus,
  liveRoundLabel,
  preferAttemptList,
  resolveAttemptDurationMs
} from '../../../../../shared/workflow/blueprint-live-attempt'
import { displayToolName } from '../../../../../shared/workflow/tool-display-name'
import {
  extractVerdict,
  pickArtifactPreviewMode,
  projectNodeArtifacts,
  type ArtifactPreviewMode
} from '../../../../../shared/workflow/typed-artifacts'
import {
  executionPulseLabel,
  splitWorkflowStreamChannels
} from '../../../../../shared/workflow/workflow-stream-channels'
import { formatFriendlyWorkflowError } from '../../../../../shared/workflow/workflow-error-copy'
import { cleanStructuredStreamText } from '../../../../../shared/workflow/workflow-output-sanitizer'
import { stripCliStartupNoiseChunks } from '../../../../../shared/workflow/cli-startup-noise'
import type {
  BlueprintNode,
  NodeRuntimeRecord,
  WorkflowNodeDetailResult,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { shouldResumeAutoScroll } from '../utils/blueprint-canvas-viewport'
import { mergeHistoryRounds } from '../utils/blueprint-history-rounds'
import { BlueprintArtifactPreview, BlueprintOutputReader } from './BlueprintArtifactPreview'
import { formatDurationMs, nodeStatusLabel } from './status-helpers'
import { SoloThinkingBlock } from './SoloThinkingBlock'
import { useLiveClock } from './use-live-clock'

const EMPTY_CHUNKS: readonly string[] = []

type BlueprintExecutionLiveProps = {
  node: BlueprintNode
  snapshot: WorkflowRunSnapshot | null
  runtime?: NodeRuntimeRecord
  detail?: WorkflowNodeDetailResult
  liveChunks?: readonly string[]
}

export function BlueprintExecutionLive({
  node,
  snapshot,
  runtime,
  detail,
  liveChunks = EMPTY_CHUNKS
}: BlueprintExecutionLiveProps): React.JSX.Element {
  const bpState = snapshot?.blueprintState ?? null
  const attempts = preferAttemptList(
    (detail?.blueprintAttempts ?? []).filter((attempt) => attempt.nodeId === node.nodeId),
    (bpState?.attempts ?? []).filter((attempt) => attempt.nodeId === node.nodeId)
  )
  const rejectHistory = (detail?.rejectHistory ?? bpState?.rejectHistory ?? []).filter(
    (item) => item.fromNodeId === node.nodeId || item.toNodeId === node.nodeId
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
  const visibleChunks = stripCliStartupNoiseChunks(liveChunks)
  const channels = splitWorkflowStreamChannels(visibleChunks)
  const foldedLive = foldLiveStreamText(visibleChunks).trim()
  const titleById = new Map(
    (bpState?.blueprint.stages ?? []).flatMap((stage) =>
      stage.nodes.map((item) => [item.nodeId, item.title] as const)
    )
  )
  const historyRounds = mergeHistoryRounds(
    priorAttempts,
    rejectHistory,
    (nodeId) => titleById.get(nodeId) ?? nodeId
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
  const body = liveAttempt
    ? channels.body || foldedLive
    : cleanedSummary || channels.body || foldedLive
  const verdict = extractVerdict(`${cleanedSummary}\n${channels.body}`)
  const diffContent = detail?.diff?.available ? detail.diff.content : ''
  const artifacts = projectNodeArtifacts({
    nodeId: node.nodeId,
    nodeTitle: node.title,
    nodeKind: node.nodeKind,
    summary: body,
    diffContent,
    changedFiles: detail?.manifest?.changedFiles,
    artifacts: detail?.manifest?.artifacts ?? attempts.at(-1)?.artifacts ?? []
  })
  const suggestedMode = pickArtifactPreviewMode(artifacts, diffContent)
  const [chosenMode, setChosenMode] = useState<ArtifactPreviewMode | null>(null)
  const previewMode = chosenMode ?? suggestedMode
  const toolLabel = channels.toolStatus ? displayToolName(channels.toolStatus) : null
  const pulse = toolLabel ? null : executionPulseLabel(liveAttempt, channels)
  const outputDir =
    bpState?.outputPromotion?.targetDir?.trim() ||
    runtime?.worktreePath?.trim() ||
    snapshot?.run?.repoPath?.trim() ||
    ''
  const outputConflicts = bpState?.outputPromotion?.conflicts ?? []
  const [readerOpen, setReaderOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const stickRef = useRef(true)
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const executor =
    node.nodeKind === 'ai'
      ? [node.cliId, node.model].filter(Boolean).join(' · ')
      : node.nodeKind === 'shell'
        ? '本地脚本'
        : '人工门禁'

  useEffect(() => {
    const el = scrollerRef.current
    if (!el || !stickRef.current) {
      return
    }
    el.scrollTop = el.scrollHeight
  }, [body, channels.thinking, channels.toolStatus])

  const copyBody = (): void => {
    const write = navigator.clipboard?.writeText(body)
    if (!write) {
      return
    }
    void write.then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1200)
    })
  }

  if (!snapshot) {
    return (
      <div className="flex flex-col gap-2 py-8 text-center text-xs text-[#71717A]">
        <div>当前尚未进入运行态</div>
        <div>在底部输入任务需求发起运行后，此处将展示该节点的执行输出与退回记录</div>
      </div>
    )
  }

  const preview = (
    <BlueprintArtifactPreview
      mode={previewMode}
      onModeChange={setChosenMode}
      showTabs={false}
      body={body}
      diffContent={diffContent}
      artifacts={artifacts}
      testId={liveAttempt ? 'blueprint-node-live-output' : 'blueprint-node-settled-output'}
    />
  )

  return (
    <div data-testid="blueprint-node-live-panel" className="flex flex-col gap-3">
      {verdict ? (
        <div
          data-testid="blueprint-verdict-badge"
          className={
            verdict === 'PASS'
              ? 'inline-flex w-fit items-center rounded-full bg-[#10B981]/15 px-2.5 py-1 text-xs font-semibold text-[#34D399]'
              : 'inline-flex w-fit items-center rounded-full bg-[#EF4444]/15 px-2.5 py-1 text-xs font-semibold text-[#FCA5A5]'
          }
        >
          VERDICT: {verdict}
        </div>
      ) : null}
      <div className="flex flex-nowrap items-center gap-x-3 overflow-hidden rounded-xl border border-white/[0.08] bg-[#141416] px-3 py-2 text-[11px] text-[#A1A1AA]">
        <span data-testid="blueprint-node-round-label" className="shrink-0 text-[#F4F4F5]">
          {roundLabel ?? (runtime ? nodeStatusLabel(runtime.status) : '待执行')}
        </span>
        <span className="shrink-0">轮次 {shownAttemptSeq || 1}</span>
        <span data-testid="blueprint-node-duration" className="shrink-0">
          本轮耗时 {durationText}
        </span>
        <span className="min-w-0 truncate">{executor}</span>
        {node.nodeKind === 'ai' && node.readonly ? <span className="shrink-0">只读</span> : null}
      </div>
      {channels.thinking ? (
        <SoloThinkingBlock
          text={channels.thinking}
          assistantStarted={!liveAttempt || Boolean(body)}
          frozenMs={0}
        />
      ) : null}
      {toolLabel ? (
        <div data-testid="blueprint-tool-status" className="text-[11px] text-[#7DD3FC]">
          工具 · {toolLabel}
        </div>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs font-medium text-[#D4D4D8]">产物预览</div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="blueprint-copy-output"
            aria-label="复制正文"
            title={copied ? '已复制' : '复制正文'}
            onClick={copyBody}
            className="rounded p-1 text-[#A1A1AA] hover:bg-white/[0.08] hover:text-[#F4F4F5]"
          >
            <Copy size={13} aria-hidden />
          </button>
          <button
            type="button"
            data-testid="blueprint-enlarge-output"
            aria-label="放大阅读"
            title="放大阅读"
            onClick={() => setReaderOpen(true)}
            className="rounded p-1 text-[#A1A1AA] hover:bg-white/[0.08] hover:text-[#F4F4F5]"
          >
            <Maximize2 size={13} aria-hidden />
          </button>
        </div>
      </div>
      {outputDir ? (
        <div className="flex items-center gap-2 text-[11px] text-[#A1A1AA]">
          <span
            data-testid="blueprint-output-dir"
            title={outputDir}
            className="min-w-0 flex-1 truncate"
          >
            {outputDir}
          </span>
          <button
            type="button"
            data-testid="blueprint-open-output-dir"
            className="shrink-0 rounded px-1.5 py-0.5 text-[#7DD3FC] hover:bg-white/[0.08]"
            onClick={() => {
              void window.api?.shell.openFilePath(outputDir, LOCAL_EXECUTION_HOST_ID)
            }}
          >
            打开所在文件夹
          </button>
        </div>
      ) : null}
      {outputConflicts.map((line) => (
        <div
          key={line}
          data-testid="blueprint-output-conflict"
          className="text-[11px] text-[#FCA5A5]"
        >
          {line}
        </div>
      ))}
      <div
        ref={scrollerRef}
        data-testid="blueprint-live-scroller"
        onScroll={(event) => {
          const el = event.currentTarget
          stickRef.current = shouldResumeAutoScroll(el.scrollTop, el.clientHeight, el.scrollHeight)
        }}
        className="scrollbar-sleek max-h-72 overflow-auto"
      >
        {pulse ? (
          <div data-testid="blueprint-execution-pulse" className="mb-2 text-[11px] text-[#7DD3FC]">
            {pulse}
          </div>
        ) : null}
        {body || previewMode !== 'body' ? (
          preview
        ) : (
          <div className="rounded-xl border border-white/[0.06] bg-[#141416]/60 p-3 text-xs text-[#71717A]">
            {liveAttempt ? '等待执行器返回' : '暂无输出内容'}
          </div>
        )}
      </div>
      {historyRounds.length > 0 ? (
        <details
          data-testid="blueprint-history-rounds"
          className="rounded-xl border border-white/[0.08] bg-[#141416]/70 px-3 py-2 text-xs"
        >
          <summary className="cursor-pointer text-[#A1A1AA]">
            历史轮次（{historyRounds.length}）
          </summary>
          <div className="mt-2 flex flex-col gap-2">
            {historyRounds.map((round) => (
              <details
                key={round.key}
                className="rounded-lg border border-white/[0.06] px-2 py-1.5"
              >
                <summary className="cursor-pointer text-[11px] text-[#D4D4D8]">
                  第 {round.index} 轮
                  {round.durationMs != null ? ` · ${formatDurationMs(round.durationMs)}` : ''}
                </summary>
                <div className="mt-1.5 flex flex-col gap-1.5">
                  {round.reason ? (
                    <div className="rounded-lg border border-[#EF4444]/25 bg-[#1B1012] p-2">
                      {round.routeLabel ? (
                        <div className="text-[11px] text-[#FCA5A5]">{round.routeLabel}</div>
                      ) : null}
                      <div className="mt-1 text-[11.5px] text-[#E4E4E7]">{round.reason}</div>
                    </div>
                  ) : null}
                  {round.summary ? (
                    <div className="whitespace-pre-wrap text-[11.5px] leading-relaxed text-[#D4D4D8]">
                      {round.summary}
                    </div>
                  ) : null}
                </div>
              </details>
            ))}
          </div>
        </details>
      ) : null}
      {readerOpen ? (
        <BlueprintOutputReader
          title={node.title}
          mode={previewMode}
          onModeChange={setChosenMode}
          onClose={() => setReaderOpen(false)}
          body={body}
          diffContent={diffContent}
          artifacts={artifacts}
        />
      ) : null}
    </div>
  )
}
