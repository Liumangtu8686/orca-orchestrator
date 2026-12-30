import React from 'react'
import {
  firstNonBlank,
  isLiveAttemptStatus,
  liveRoundLabel,
  preferAttemptList,
  resolveAttemptDurationMs
} from '../../../../../shared/workflow/blueprint-live-attempt'
import { projectExecutionView } from '../../../../../shared/workflow/execution-display'
import {
  extractVerdict,
  projectNodeArtifacts
} from '../../../../../shared/workflow/typed-artifacts'
import { formatFriendlyWorkflowError } from '../../../../../shared/workflow/workflow-error-copy'
import { cleanStructuredStreamText } from '../../../../../shared/workflow/workflow-output-sanitizer'
import { stripCliStartupNoiseChunks } from '../../../../../shared/workflow/cli-startup-noise'
import type {
  BlueprintNode,
  NodeRuntimeRecord,
  WorkflowNodeDetailResult,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { deriveSessionPhase } from '../../../../../shared/workflow/session-model'
import { resolveMediaDirectory, resolvePreviewPlacement } from '../utils/artifact-preview-policy'
import { mergeHistoryRounds } from '../utils/blueprint-history-rounds'
import { ArtifactPreviewPane } from './artifact-preview/ArtifactPreviewPane'
import { ExecutionProcessDisclosure } from './ExecutionProcessDisclosure'
import { formatDurationMs, nodeStatusLabel } from './status-helpers'
import { useLiveClock } from './use-live-clock'
import { useStepActivity } from './use-step-activity'

const EMPTY_CHUNKS: readonly string[] = []

type BlueprintExecutionLiveProps = {
  node: BlueprintNode
  snapshot: WorkflowRunSnapshot | null
  runtime?: NodeRuntimeRecord
  detail?: WorkflowNodeDetailResult
  liveChunks?: readonly string[]
  historyReplay?: boolean
}

export function BlueprintExecutionLive({
  node,
  snapshot,
  runtime,
  detail,
  liveChunks = EMPTY_CHUNKS,
  historyReplay = false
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
  const running = Boolean(runtime?.status === 'Running' && !historyReplay)
  const errored = runtime?.status === 'Error'
  const step = useStepActivity(visibleChunks, running, nowMs)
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
  const storedSummary = cleanStructuredStreamText(
    firstNonBlank(detail?.manifest?.summary, attempts.at(-1)?.summary)
  )
  const errorText = errored
    ? node.nodeKind === 'ai'
      ? formatFriendlyWorkflowError(
          firstNonBlank(runtime?.lastError?.message, storedSummary),
          node.cliId
        ).message
      : firstNonBlank(runtime?.lastError?.message, storedSummary)
    : null
  const view = projectExecutionView({
    chunks: visibleChunks,
    phase: running ? 'running' : errored ? 'error' : 'settled',
    settledText: storedSummary,
    errorMessage: errorText
  })
  const body = view.summary
  const verdict = extractVerdict(`${storedSummary}\n${view.fullText}`)
  const diffContent = detail?.diff?.available ? detail.diff.content : ''
  const artifacts = projectNodeArtifacts({
    nodeId: node.nodeId,
    nodeTitle: node.title,
    nodeKind: node.nodeKind,
    summary: view.fullText || storedSummary,
    diffContent,
    changedFiles: detail?.manifest?.changedFiles,
    artifacts: detail?.manifest?.artifacts ?? attempts.at(-1)?.artifacts ?? []
  })
  const previewLive = Boolean(liveAttempt && !historyReplay)
  const promotion = bpState?.outputPromotion
  const waitingGateCount = (snapshot?.nodes ?? []).filter(
    (item) => item.status === 'WaitingApproval' && item.approvalPhase === null
  ).length
  const phase = snapshot?.run?.state
    ? deriveSessionPhase({
        state: snapshot.run.state,
        waitingGateCount,
        waitingUserReply: Boolean(bpState?.pendingInput)
      })
    : null
  const placement = resolvePreviewPlacement({
    status: runtime?.status,
    phase,
    targetDir: promotion?.targetDir,
    sandboxDir: runtime?.worktreePath,
    repoPath: snapshot?.run?.repoPath,
    promoted: (promotion?.copiedCount ?? 0) > 0 || (promotion?.copied?.length ?? 0) > 0
  })
  const outputDir = placement.directory
  const mediaDir = placement.unpersisted
    ? outputDir
    : resolveMediaDirectory({
        live: previewLive,
        displayDir: outputDir,
        sandboxDir: runtime?.worktreePath
      })
  const outputConflicts = bpState?.outputPromotion?.conflicts ?? []
  const executor =
    node.nodeKind === 'ai'
      ? [node.cliId, node.model].filter(Boolean).join(' · ')
      : node.nodeKind === 'shell'
        ? '本地脚本'
        : '人工门禁'

  if (!snapshot) {
    return (
      <div className="flex flex-col gap-2 py-8 text-center text-xs text-[#71717A]">
        <div>当前尚未进入运行态</div>
        <div>在底部输入任务需求发起运行后，此处将展示该节点的执行输出与退回记录</div>
      </div>
    )
  }

  return (
    <div data-testid="blueprint-node-live-panel" className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="scrollbar-sleek flex max-h-[42%] shrink-0 flex-col gap-3 overflow-auto">
        {verdict ? (
          <div
            data-testid="blueprint-verdict-badge"
            className={
              verdict === 'PASS'
                ? 'inline-flex w-fit items-center rounded-full bg-[#10B981]/15 px-2.5 py-1 text-xs font-semibold text-[#34D399]'
                : verdict === 'NEEDS_INPUT'
                  ? 'inline-flex w-fit items-center rounded-full bg-[#F59E0B]/15 px-2.5 py-1 text-xs font-semibold text-[#FCD34D]'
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
        {running ? (
          <div data-testid="blueprint-step-activity" className="text-[11px] text-[#7DD3FC]">
            {step.line}
          </div>
        ) : null}
        {running && step.warning ? (
          <div data-testid="blueprint-silence-warning" className="text-[11px] text-[#FCD34D]">
            {step.warning}
          </div>
        ) : null}
        <ExecutionProcessDisclosure items={view.timeline} />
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
      </div>
      <ArtifactPreviewPane
        nodeId={node.nodeId}
        title={node.title}
        body={body}
        diffContent={diffContent}
        changedFiles={detail?.manifest?.changedFiles}
        artifacts={artifacts}
        outputDir={outputDir}
        mediaDir={mediaDir}
        conflicts={outputConflicts}
        live={liveAttempt && !historyReplay}
        historyReplay={historyReplay}
        testId={liveAttempt ? 'blueprint-node-live-output' : 'blueprint-node-settled-output'}
        pulse={null}
        unpersisted={placement.unpersisted}
      />
    </div>
  )
}
