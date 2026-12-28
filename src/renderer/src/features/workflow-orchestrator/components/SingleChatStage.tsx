import React, { useMemo, useState } from 'react'
import { ArrowRight, Check, Copy, FileDiff, Minimize2 } from 'lucide-react'
import { CommentMarkdownAsync } from '@/components/comment-markdown/comment-markdown-lazy'
import type { WorkflowRunSnapshot } from '../../../../../shared/workflow/workflow-types'
import { nodeDetailKey, useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import type { DraftAttachment, LiveLogLine, PaneId } from '../store/orchestrator-types'
import { mergeAttachments } from '../utils/attachment-picker'
import { ComposerCapsule } from './ComposerCapsule'
import { ContextWatermarkBadge } from './ContextWatermarkBadge'
import { cliDisplayName, countDiffStats, formatDurationMs } from './status-helpers'

const EMPTY_LIVE_LOGS: LiveLogLine[] = []

type SingleChatStageProps = {
  paneId: PaneId
  snapshot: WorkflowRunSnapshot | null
}

export function SingleChatStage({ paneId, snapshot }: SingleChatStageProps): React.JSX.Element {
  const pane = useWorkflowOrchestratorStore((s) => s.panes[paneId])
  const clis = useWorkflowOrchestratorStore((s) => s.clis)
  const clisLoading = useWorkflowOrchestratorStore((s) => s.clisLoading)
  const refreshClis = useWorkflowOrchestratorStore((s) => s.refreshClis)
  const updatePaneDraft = useWorkflowOrchestratorStore((s) => s.updatePaneDraft)
  const sendSingleChatMessage = useWorkflowOrchestratorStore((s) => s.sendSingleChatMessage)
  const compactChatContext = useWorkflowOrchestratorStore((s) => s.compactChatContext)
  const openApplyModal = useWorkflowOrchestratorStore((s) => s.openApplyModal)
  const openInspector = useWorkflowOrchestratorStore((s) => s.openInspector)
  const inFlight = useWorkflowOrchestratorStore((s) =>
    Boolean(s.inFlightActions[`send_chat:${paneId}`])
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
  const liveLogs = useWorkflowOrchestratorStore((s) =>
    snapshot && mainNode
      ? (s.snapshotsByRunId[snapshot.run.runId]?.liveLogsByNode[mainNode.nodeId] ?? EMPTY_LIVE_LOGS)
      : EMPTY_LIVE_LOGS
  )

  const draftScopeKey = snapshot ? `run:${snapshot.run.runId}` : `draft:${paneId}`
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

  const turns = useMemo(() => detail?.chatTurns ?? [], [detail])
  const isRunning = mainNode?.status === 'Running'
  const liveStreamText = useMemo(
    () =>
      liveLogs
        .filter((l) => l.stream === 'stdout')
        .slice(-24)
        .map((l) => l.chunk)
        .join(''),
    [liveLogs]
  )

  const handleSubmit = async (): Promise<void> => {
    const trimmed = messageText.trim()
    if (!trimmed || inFlight) {
      return
    }
    const targetScopeKey = draftScopeKey
    const currentAttachments = attachments
    const ok = await sendSingleChatMessage(paneId, trimmed, currentAttachments)
    if (ok) {
      setDraftsByScope((prev) => ({ ...prev, [targetScopeKey]: '' }))
      setAttachmentsByScope((prev) => ({ ...prev, [targetScopeKey]: [] }))
    }
  }

  const handleCopy = (id: string, text: string): void => {
    void navigator.clipboard?.writeText(text)
    setCopiedId(id)
    setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1400)
  }

  const activeCliId = mainSpec?.cliId ?? pane.draft.singleCliId
  const activeModel = mainSpec?.model ?? pane.draft.singleModel
  const activeEffort = mainSpec?.effort ?? pane.draft.singleEffort
  const activePolicy = mainSpec?.workspacePolicy ?? pane.draft.workspacePolicy
  const activeRepoPath = snapshot?.run.repoPath ?? pane.draft.repoPath
  const activeWorkspaceLabel = snapshot?.run.repoPath
    ? snapshot.run.repoPath.split(/[\\/]/).at(-1) || snapshot.run.repoPath
    : pane.draft.workspaceLabel

  const changedFiles = detail?.manifest?.changedFiles ?? []
  const diffStats = useMemo(() => countDiffStats(detail?.diff.content), [detail?.diff.content])

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0A0A0B]">
      {/* Frameless Document Stream */}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6 scrollbar-sleek">
        <div className="mx-auto flex w-full max-w-[780px] flex-col gap-6">
          {!snapshot ? <div className="h-[26vh]" /> : null}

          {snapshot && turns.length === 0 && mainSpec ? (
            <div className="flex flex-col gap-5">
              <div className="ml-auto max-w-[82%] rounded-xl border border-white/[0.08] bg-[#1C1C1F] px-4 py-2.5 text-[13.5px] leading-relaxed text-[#F4F4F5] whitespace-pre-wrap">
                {mainSpec.prompt}
              </div>

              {isRunning ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center gap-2 text-xs text-[#A1A1AA]">
                    <span className="orca-orch-vital-running h-1.5 w-1.5 rounded-full" />
                    <span className="font-medium text-[#F4F4F5]">
                      {cliDisplayName(activeCliId)}
                    </span>
                    {activeModel ? <span>· {activeModel}</span> : null}
                  </div>
                  {liveStreamText ? (
                    <div className="orca-orch-markdown">
                      <CommentMarkdownAsync content={liveStreamText} />
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {turns.map((turn) => {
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
                {/* Restrained User Message Block */}
                <div className="ml-auto max-w-[82%] rounded-xl border border-white/[0.08] bg-[#1C1C1F] px-4 py-2.5 text-[13.5px] leading-relaxed text-[#F4F4F5] whitespace-pre-wrap">
                  {turn.userMessage}
                </div>

                {/* Frameless Assistant Document Output (reusing Orca's native CommentMarkdownAsync) */}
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
                        {cliDisplayName(activeCliId)}
                        {activeModel ? ` · ${activeModel}` : ''}
                      </span>
                      {mainNode?.usage.durationMs ? (
                        <span>{formatDurationMs(mainNode.usage.durationMs)}</span>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            )
          })}

          {/* Compact Code Change Summary Bar (when single chat modified Git files) */}
          {snapshot && mainNode && changedFiles.length > 0 ? (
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
        submitting={inFlight}
        placeholder={snapshot ? '继续追问…' : '输入消息…'}
        submitLabel="发送"
        submitKind="send"
        workspacePolicy={activePolicy}
        workspaceLabel={activeWorkspaceLabel}
        repoPath={activeRepoPath}
        workspaceReadOnly={Boolean(snapshot)}
        onWorkspaceChange={(binding) => updatePaneDraft(paneId, binding)}
        clis={clis}
        clisLoading={clisLoading}
        onRefreshClis={() => void refreshClis(true)}
        cliId={activeCliId}
        model={activeModel}
        effort={activeEffort}
        modelReadOnly={Boolean(snapshot)}
        singleChatMetaSlot={
          snapshot && mainNode ? (
            <ContextWatermarkBadge
              usage={mainNode.usage}
              model={activeModel}
              testId={`single-chat-watermark-${paneId}`}
              canCompact={!isRunning && turns.some((t) => t.turnKind !== 'compact_summary')}
              compacting={compacting}
              onCompact={() => void compactChatContext(snapshot.run.runId)}
            />
          ) : undefined
        }
        onModelChange={(next) =>
          updatePaneDraft(paneId, {
            singleCliId: next.cliId,
            singleModel: next.model,
            singleEffort: next.effort
          })
        }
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
