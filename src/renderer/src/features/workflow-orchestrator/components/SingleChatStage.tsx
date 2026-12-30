import React, { useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Copy,
  FileDiff,
  Minimize2,
  RotateCcw,
  Wrench
} from 'lucide-react'
import { CommentMarkdownAsync } from '@/components/comment-markdown/comment-markdown-lazy'
import { formatFriendlyWorkflowError } from '../../../../../shared/workflow/workflow-error-copy'
import type { SoloThreadSnapshot } from '../../../../../shared/workflow/workflow-phase6d-types'
import type {
  NodeUsageMetrics,
  WorkflowCliId,
  WorkflowEffort,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { nodeDetailKey, useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import type { DraftAttachment, PaneId } from '../store/orchestrator-types'
import { mergeAttachments } from '../utils/attachment-picker'
import { ComposerCapsule } from './ComposerCapsule'
import { ContextWatermarkBadge } from './ContextWatermarkBadge'
import { SoloActiveTurnView } from './SoloActiveTurnView'
import { SoloThinkingBlock } from './SoloThinkingBlock'
import { cliDisplayName, countDiffStats, formatDurationMs } from './status-helpers'

type SingleChatStageProps = {
  paneId: PaneId
  snapshot: WorkflowRunSnapshot | null
  soloSnapshot?: SoloThreadSnapshot | null
  selectedModel?: { cliId: WorkflowCliId; model: string | null; effort: WorkflowEffort }
  onModelChange?: (next: {
    cliId: WorkflowCliId
    model: string | null
    effort: WorkflowEffort
  }) => void
}

export function SingleChatStage({
  paneId,
  snapshot,
  soloSnapshot = null,
  selectedModel,
  onModelChange
}: SingleChatStageProps): React.JSX.Element {
  const pane = useWorkflowOrchestratorStore((s) => s.panes[paneId])
  const clis = useWorkflowOrchestratorStore((s) => s.clis)
  const clisLoading = useWorkflowOrchestratorStore((s) => s.clisLoading)
  const refreshClis = useWorkflowOrchestratorStore((s) => s.refreshClis)
  const updatePaneDraft = useWorkflowOrchestratorStore((s) => s.updatePaneDraft)
  const sendSoloNativeMessage = useWorkflowOrchestratorStore((s) => s.sendSoloNativeMessage)
  const cancelSoloThreadTurn = useWorkflowOrchestratorStore((s) => s.cancelSoloThreadTurn)
  const resolveSoloThreadApproval = useWorkflowOrchestratorStore((s) => s.resolveSoloThreadApproval)
  const compactChatContext = useWorkflowOrchestratorStore((s) => s.compactChatContext)
  const openApplyModal = useWorkflowOrchestratorStore((s) => s.openApplyModal)
  const openInspector = useWorkflowOrchestratorStore((s) => s.openInspector)
  const inFlight = useWorkflowOrchestratorStore((s) =>
    Boolean(s.inFlightActions[`send_solo:${paneId}`] || s.inFlightActions[`send_chat:${paneId}`])
  )
  const compacting = useWorkflowOrchestratorStore((s) =>
    snapshot ? Boolean(s.inFlightActions[`compact_chat:${snapshot.run.runId}`]) : false
  )

  const mainNode = snapshot?.nodes[0] ?? null
  const mainSpec = snapshot?.run.spec.nodes[0] ?? null
  const detailKey = snapshot && mainNode ? nodeDetailKey(snapshot.run.runId, mainNode.nodeId) : null
  const detail = useWorkflowOrchestratorStore((s) =>
    detailKey ? s.nodeDetailsByKey[detailKey] : null
  )

  const draftScopeKey = soloSnapshot
    ? `solo:${soloSnapshot.thread.threadId}`
    : snapshot
      ? `run:${snapshot.run.runId}`
      : `draft:${paneId}`
  const [draftsByScope, setDraftsByScope] = useState<Record<string, string>>({})
  const [attachmentsByScope, setAttachmentsByScope] = useState<Record<string, DraftAttachment[]>>(
    {}
  )
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const messageText = draftsByScope[draftScopeKey] ?? ''
  const attachments = attachmentsByScope[draftScopeKey] ?? []
  const setMessageText = (val: string): void => {
    setDraftsByScope((prev) => ({ ...prev, [draftScopeKey]: val }))
  }
  const setScopedAttachments = (
    scopeKey: string,
    updater: (prev: DraftAttachment[]) => DraftAttachment[]
  ): void => {
    setAttachmentsByScope((prev) => ({ ...prev, [scopeKey]: updater(prev[scopeKey] ?? []) }))
  }

  const legacyTurns = useMemo(() => detail?.chatTurns ?? [], [detail])
  const activeTurn = soloSnapshot?.activeTurn ?? null
  const isRunning = Boolean(activeTurn) || mainNode?.status === 'Running'

  const activeCliId =
    selectedModel?.cliId ?? soloSnapshot?.thread.cliId ?? mainSpec?.cliId ?? pane.draft.singleCliId
  const activeModel =
    selectedModel !== undefined
      ? selectedModel.model
      : (soloSnapshot?.thread.model ?? mainSpec?.model ?? pane.draft.singleModel)
  const activeEffort =
    selectedModel !== undefined
      ? selectedModel.effort
      : (soloSnapshot?.thread.effort ?? mainSpec?.effort ?? pane.draft.singleEffort)
  const activePolicy = mainSpec?.workspacePolicy ?? pane.draft.workspacePolicy
  const activeRepoPath =
    soloSnapshot?.thread.workspaceDir ?? snapshot?.run.repoPath ?? pane.draft.repoPath
  const activeWorkspaceLabel = activeRepoPath
    ? activeRepoPath.split(/[\\/]/).at(-1) || activeRepoPath
    : pane.draft.workspaceLabel

  const handleSubmit = async (overrideMessage?: string): Promise<void> => {
    const trimmed = (overrideMessage ?? messageText).trim()
    if (!trimmed || inFlight || isRunning) {
      return
    }
    const targetScopeKey = draftScopeKey
    const currentAttachments = overrideMessage ? [] : attachments
    const ok = await sendSoloNativeMessage(paneId, trimmed, currentAttachments, {
      fromLegacyRunId: !soloSnapshot && snapshot ? snapshot.run.runId : null,
      overrideModel: { cliId: activeCliId, model: activeModel, effort: activeEffort }
    })
    if (ok && !overrideMessage) {
      setDraftsByScope((prev) => ({ ...prev, [targetScopeKey]: '' }))
      setAttachmentsByScope((prev) => ({ ...prev, [targetScopeKey]: [] }))
    }
  }

  const handleCopy = (id: string, text: string): void => {
    void navigator.clipboard?.writeText(text)
    setCopiedId(id)
    setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1400)
  }

  const handleModelPick = (next: {
    cliId: WorkflowCliId
    model: string | null
    effort: WorkflowEffort
  }): void => {
    if (onModelChange) {
      onModelChange(next)
      return
    }
    updatePaneDraft(paneId, {
      singleCliId: next.cliId,
      singleModel: next.model,
      singleEffort: next.effort
    })
  }

  const latestSoloUsage = useMemo((): NodeUsageMetrics | null => {
    const src = activeTurn?.usage ?? soloSnapshot?.turns.at(-1)?.usage
    if (!src) {
      return null
    }
    return {
      inputTokens: src.inputTokens,
      outputTokens: src.outputTokens,
      contextUsedTokens: src.contextUsedTokens,
      contextWindowTokens: src.contextWindowTokens,
      durationMs: soloSnapshot?.turns.at(-1)?.durationMs ?? 0,
      retryCount: 0
    }
  }, [activeTurn, soloSnapshot])

  const changedFiles = detail?.manifest?.changedFiles ?? []
  const diffStats = useMemo(() => countDiffStats(detail?.diff.content), [detail?.diff.content])

  const legacyErrorMessage =
    !soloSnapshot && mainNode?.status === 'Error'
      ? formatFriendlyWorkflowError(
          mainNode.lastError?.message || '上一轮执行出现异常，请点击重试或切换其他模型后重发。',
          mainSpec?.cliId
        ).message
      : null
  const legacyRetryPrompt = legacyTurns.at(-1)?.userMessage || mainSpec?.prompt || ''

  const soloTopError =
    soloSnapshot &&
    !activeTurn &&
    (soloSnapshot.thread.lastStatus === 'error' || soloSnapshot.thread.lastStatus === 'interrupted')
      ? formatFriendlyWorkflowError(
          soloSnapshot.thread.lastError?.message ||
            (soloSnapshot.thread.lastStatus === 'interrupted'
              ? '上次对话因应用重启而中断，可点击重试继续。'
              : '本次回复出现异常，请点击重试或切换模型后重发。'),
          soloSnapshot.thread.cliId
        ).message
      : null
  const composeError = !activeTurn ? (pane.soloSendError ?? null) : null
  const soloErrorMessage = soloTopError ?? composeError?.message ?? null
  const soloErrorDetail = soloTopError
    ? (soloSnapshot?.thread.lastError?.detail ?? null)
    : (composeError?.detail ?? null)
  const soloRetryPrompt = soloSnapshot?.turns.at(-1)?.userMessage || messageText

  const hasContent = Boolean(soloSnapshot || snapshot)

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0A0A0B]">
      {/* Frameless Document Stream */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6 scrollbar-sleek">
        <div className="mx-auto flex w-full max-w-[780px] flex-col gap-6">
          {!hasContent ? <div className="h-[26vh]" /> : null}

          {/* Native ACP Solo Turns */}
          {soloSnapshot
            ? soloSnapshot.turns.map((turn) => (
                <div key={turn.turnId} className="flex flex-col gap-4">
                  <div className="ml-auto max-w-[82%] rounded-xl border border-white/[0.08] bg-[#1C1C1F] px-4 py-2.5 text-[13.5px] leading-relaxed text-[#F4F4F5] whitespace-pre-wrap">
                    {turn.userMessage}
                  </div>
                  <SoloThinkingBlock
                    text={turn.thinkingText ?? ''}
                    assistantStarted
                    frozenMs={turn.thinkingMs}
                  />
                  {turn.toolActions.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#A1A1AA]">
                      {turn.toolActions.map((act) => (
                        <span
                          key={act.toolCallId}
                          className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#141416] px-2 py-0.5"
                        >
                          <Wrench size={10} className="text-[#71717A]" aria-hidden />
                          <span>{act.label}</span>
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {turn.assistantText ? (
                    <div className="flex flex-col gap-2">
                      <div className="orca-orch-markdown">
                        <CommentMarkdownAsync content={turn.assistantText} />
                      </div>
                      <div className="flex items-center gap-3 pt-1 text-[11px] text-[#71717A]">
                        <button
                          type="button"
                          onClick={() => handleCopy(turn.turnId, turn.assistantText)}
                          className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-[#1C1C1F] hover:text-[#D4D4D8]"
                        >
                          {copiedId === turn.turnId ? <Check size={11} /> : <Copy size={11} />}
                          <span>{copiedId === turn.turnId ? '已复制' : '复制'}</span>
                        </button>
                        <span>
                          {cliDisplayName(turn.cliId)}
                          {turn.model ? ` · ${turn.model}` : ''}
                        </span>
                        {turn.durationMs > 0 ? (
                          <span>{formatDurationMs(turn.durationMs)}</span>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              ))
            : null}

          {/* Native ACP Active Streaming Turn */}
          {soloSnapshot && activeTurn ? (
            <SoloActiveTurnView
              threadId={soloSnapshot.thread.threadId}
              activeTurn={activeTurn}
              onCancel={(tid) => void cancelSoloThreadTurn(tid)}
              onResolveApproval={(tid, aid, decision, optId) =>
                void resolveSoloThreadApproval(tid, aid, decision, optId)
              }
            />
          ) : null}

          {/* Native ACP Error / Interrupted Card */}
          {soloErrorMessage ? (
            <div
              data-testid="solo-error-card"
              className="flex items-start justify-between gap-3 rounded-xl border border-[#EF4444]/30 bg-[#EF4444]/10 px-4 py-3 text-xs text-[#FCA5A5]"
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="leading-relaxed">{soloErrorMessage}</div>
                  {soloErrorDetail && soloErrorDetail !== soloErrorMessage ? (
                    <details className="mt-1.5">
                      <summary className="cursor-pointer text-[11px] text-[#FCA5A5]/80">
                        技术详情
                      </summary>
                      <pre className="scrollbar-sleek mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-words font-sans text-[11px] leading-relaxed text-[#FCA5A5]/80">
                        {soloErrorDetail}
                      </pre>
                    </details>
                  ) : null}
                </div>
              </div>
              <div className="flex shrink-0 flex-col gap-1.5">
                {soloRetryPrompt ? (
                  <button
                    type="button"
                    data-testid="solo-error-retry-btn"
                    disabled={inFlight}
                    onClick={() => void handleSubmit(soloRetryPrompt)}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.14] bg-[#1C1C1F] px-2.5 text-xs font-medium text-[#F4F4F5] hover:bg-[#27272B] disabled:opacity-40"
                  >
                    <RotateCcw size={11} aria-hidden />
                    <span>重试</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  data-testid="solo-error-switch-model-btn"
                  onClick={() => {
                    document
                      .querySelector<HTMLButtonElement>(
                        `[data-testid="solo-header-model-trigger-${paneId}"]`
                      )
                      ?.click()
                  }}
                  className="inline-flex h-7 items-center justify-center rounded-md border border-white/[0.14] bg-[#1C1C1F] px-2.5 text-xs font-medium text-[#F4F4F5] hover:bg-[#27272B]"
                >
                  换模型
                </button>
              </div>
            </div>
          ) : null}

          {/* Legacy Workflow Solo Read-Only View */}
          {!soloSnapshot && snapshot && legacyTurns.length === 0 && mainSpec ? (
            <div className="flex flex-col gap-5">
              <div className="ml-auto max-w-[82%] rounded-xl border border-white/[0.08] bg-[#1C1C1F] px-4 py-2.5 text-[13.5px] leading-relaxed text-[#F4F4F5] whitespace-pre-wrap">
                {mainSpec.prompt}
              </div>
            </div>
          ) : null}

          {!soloSnapshot
            ? legacyTurns.map((turn) => {
                const turnKey = String(turn.id)
                if (turn.turnKind === 'compact_summary') {
                  return (
                    <details
                      key={turnKey}
                      data-testid={`compact-turn-${turn.id}`}
                      className="rounded-xl border border-white/[0.08] bg-[#141416] px-3.5 py-2.5 text-xs"
                    >
                      <summary className="flex cursor-pointer list-none items-center gap-2 text-[#A1A1AA] hover:text-[#F4F4F5]">
                        <Minimize2 size={12} className="shrink-0 text-[#71717A]" aria-hidden />
                        <span>已精简上下文并开启全新窗口（点击展开交接摘要）</span>
                      </summary>
                      <div className="orca-orch-markdown mt-2.5 border-t border-white/[0.06] pt-2.5 text-xs">
                        <CommentMarkdownAsync content={turn.assistantSummary} />
                      </div>
                    </details>
                  )
                }
                return (
                  <div key={turnKey} className="flex flex-col gap-5">
                    <div className="ml-auto max-w-[82%] rounded-xl border border-white/[0.08] bg-[#1C1C1F] px-4 py-2.5 text-[13.5px] leading-relaxed text-[#F4F4F5] whitespace-pre-wrap">
                      {turn.userMessage}
                    </div>
                    {turn.assistantSummary ? (
                      <div className="flex flex-col gap-2">
                        <div className="orca-orch-markdown">
                          <CommentMarkdownAsync content={turn.assistantSummary} />
                        </div>
                        <div className="flex items-center gap-3 pt-1 text-[11px] text-[#71717A]">
                          <button
                            type="button"
                            onClick={() => handleCopy(turnKey, turn.assistantSummary)}
                            className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-[#1C1C1F] hover:text-[#D4D4D8]"
                          >
                            {copiedId === turnKey ? <Check size={11} /> : <Copy size={11} />}
                            <span>{copiedId === turnKey ? '已复制' : '复制'}</span>
                          </button>
                          <span>
                            {cliDisplayName(mainSpec?.cliId ?? activeCliId)}
                            {mainSpec?.model ? ` · ${mainSpec.model}` : ''}
                          </span>
                          {mainNode?.usage.durationMs ? (
                            <span>{formatDurationMs(mainNode.usage.durationMs)}</span>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </div>
                )
              })
            : null}

          {/* Legacy Workflow Solo Error Card (fixes empty error stage!) */}
          {legacyErrorMessage ? (
            <div
              data-testid="solo-error-card"
              className="flex items-start justify-between gap-3 rounded-xl border border-[#EF4444]/30 bg-[#EF4444]/10 px-4 py-3 text-xs text-[#FCA5A5]"
            >
              <div className="flex min-w-0 items-start gap-2.5">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
                <div className="min-w-0 flex-1 leading-relaxed">{legacyErrorMessage}</div>
              </div>
              {legacyRetryPrompt ? (
                <button
                  type="button"
                  data-testid="solo-error-retry-btn"
                  disabled={inFlight}
                  onClick={() => void handleSubmit(legacyRetryPrompt)}
                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-white/[0.14] bg-[#1C1C1F] px-2.5 text-xs font-medium text-[#F4F4F5] hover:bg-[#27272B] disabled:opacity-40"
                >
                  <RotateCcw size={11} aria-hidden />
                  <span>用当前模型重发</span>
                </button>
              ) : null}
            </div>
          ) : null}

          {/* Compact Code Change Summary Bar (when legacy single chat modified Git files) */}
          {!soloSnapshot && snapshot && mainNode && changedFiles.length > 0 ? (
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
                  activePolicy === 'isolated_worktree'
                    ? openApplyModal({ runId: snapshot.run.runId, nodeId: mainNode.nodeId })
                    : openInspector({ runId: snapshot.run.runId, nodeId: mainNode.nodeId })
                }
                className="inline-flex items-center gap-1 text-[#D4D4D8] hover:text-[#F4F4F5]"
              >
                <span>审查</span>
                <ArrowRight size={12} />
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {/* Bottom agy-style Composer Capsule */}
      <ComposerCapsule
        mode="single_chat"
        testIdPrefix={`single-chat-${paneId}`}
        value={messageText}
        onChange={setMessageText}
        onSubmit={() => void handleSubmit()}
        submitting={inFlight || isRunning}
        placeholder={hasContent ? '继续追问…' : '输入消息…'}
        submitLabel="发送"
        submitKind="send"
        workspacePolicy={activePolicy}
        workspaceLabel={activeWorkspaceLabel}
        repoPath={activeRepoPath}
        workspaceReadOnly={Boolean(isRunning)}
        onWorkspaceChange={(binding) => updatePaneDraft(paneId, binding)}
        clis={clis}
        clisLoading={clisLoading}
        onRefreshClis={() => void refreshClis(true)}
        cliId={activeCliId}
        model={activeModel}
        effort={activeEffort}
        modelReadOnly={Boolean(isRunning)}
        singleChatMetaSlot={
          soloSnapshot && latestSoloUsage ? (
            <ContextWatermarkBadge
              usage={latestSoloUsage}
              model={activeModel}
              testId={`single-chat-watermark-${paneId}`}
              canCompact={false}
              compacting={false}
              onCompact={() => {}}
            />
          ) : snapshot && mainNode ? (
            <ContextWatermarkBadge
              usage={mainNode.usage}
              model={activeModel}
              testId={`single-chat-watermark-${paneId}`}
              canCompact={!isRunning && legacyTurns.some((t) => t.turnKind !== 'compact_summary')}
              compacting={compacting}
              onCompact={() => void compactChatContext(snapshot.run.runId)}
            />
          ) : undefined
        }
        onModelChange={handleModelPick}
        attachments={attachments}
        onAddAttachments={(items) =>
          setScopedAttachments(draftScopeKey, (prev) => mergeAttachments(prev, items))
        }
        onRemoveAttachment={(path) =>
          setScopedAttachments(draftScopeKey, (prev) =>
            prev.filter((item) => item.sourcePath !== path)
          )
        }
      />
    </div>
  )
}
