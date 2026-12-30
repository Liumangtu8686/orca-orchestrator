import React, { useEffect, useMemo, useState } from 'react'
import { Pin, Plus, Search, X } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { SoloUnifiedThreadListItem } from '../../../../../shared/workflow/workflow-phase6d-types'
import { groupRunsByThread } from '../store/orchestrator-draft-helpers'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import {
  cliDisplayName,
  effortShortLabelZh,
  formatRelativeTime,
  runStateDotClass
} from './status-helpers'

/** Solo Chat Left Sidebar: reverse-chronological chat history with search, pin, agent label, and clear error/pause/confirmation indicators. */
export function SessionSidebar(): React.JSX.Element {
  const runs = useWorkflowOrchestratorStore((s) => s.runs)
  const runsLoading = useWorkflowOrchestratorStore((s) => s.runsLoading)
  const soloThreads = useWorkflowOrchestratorStore((s) => s.soloThreads)
  const soloSnapshots = useWorkflowOrchestratorStore((s) => s.soloSnapshotsByThreadId)
  const soloThreadsLoading = useWorkflowOrchestratorStore((s) => s.soloThreadsLoading)
  const soloChatSearch = useWorkflowOrchestratorStore((s) => s.soloChatSearch)
  const setSoloChatSearch = useWorkflowOrchestratorStore((s) => s.setSoloChatSearch)
  const activePaneId = useWorkflowOrchestratorStore((s) => s.activePaneId)
  const primaryRunId = useWorkflowOrchestratorStore((s) => s.panes.primary.runId)
  const secondaryRunId = useWorkflowOrchestratorStore((s) => s.panes.secondary.runId)
  const primarySoloId = useWorkflowOrchestratorStore((s) => s.panes.primary.soloThreadId ?? null)
  const secondarySoloId = useWorkflowOrchestratorStore(
    (s) => s.panes.secondary.soloThreadId ?? null
  )
  const splitView = useWorkflowOrchestratorStore((s) => s.splitView)
  const inFlightActions = useWorkflowOrchestratorStore((s) => s.inFlightActions)
  const startNewDraftInPane = useWorkflowOrchestratorStore((s) => s.startNewDraftInPane)
  const selectRunInPane = useWorkflowOrchestratorStore((s) => s.selectRunInPane)
  const selectSoloThreadInPane = useWorkflowOrchestratorStore((s) => s.selectSoloThreadInPane)
  const deleteRunThread = useWorkflowOrchestratorStore((s) => s.deleteRunThread)
  const deleteSoloThread = useWorkflowOrchestratorStore((s) => s.deleteSoloThread)
  const toggleRunPinned = useWorkflowOrchestratorStore((s) => s.toggleRunPinned)
  const toggleSoloThreadPinned = useWorkflowOrchestratorStore((s) => s.toggleSoloThreadPinned)

  const [confirmItemId, setConfirmItemId] = useState<string | null>(null)

  const unifiedItems = useMemo((): SoloUnifiedThreadListItem[] => {
    const query = soloChatSearch.trim().toLowerCase()
    const source: SoloUnifiedThreadListItem[] =
      soloThreads.length > 0
        ? soloThreads
        : groupRunsByThread(runs.filter((r) => !r.blueprintId)).map((g) => ({
            id: g.latestRun.runId,
            kind:
              g.latestRun.orchestrationMode === 'autonomous'
                ? ('workflow_autonomous' as const)
                : ('legacy_workflow_solo' as const),
            threadId: null,
            runId: g.latestRun.runId,
            title: g.title,
            cliId: g.latestRun.primaryCliId ?? null,
            model: g.latestRun.primaryModel ?? null,
            effort: g.latestRun.primaryEffort ?? null,
            workspaceDir: g.latestRun.repoPath,
            status: g.state,
            hasError: g.rounds.some(
              (r) => Boolean(r.hasError) || r.state === 'Failed' || r.errorNodeCount > 0
            ),
            needsAttention: g.needsAttention,
            waitingUserReply: g.waitingUserReply,
            isPaused: g.state === 'Paused',
            pinned: g.rounds.some((r) => Boolean(r.pinned)),
            summaryPreview: g.latestRun.summaryPreview ?? '',
            createdAt: g.latestRun.createdAt,
            updatedAt: g.updatedAt
          }))

    const filtered = query
      ? source.filter(
          (item) =>
            item.title.toLowerCase().includes(query) ||
            (item.model ?? '').toLowerCase().includes(query) ||
            item.summaryPreview.toLowerCase().includes(query)
        )
      : source
    const overlaid = filtered.map((item) => {
      const active = item.threadId ? soloSnapshots[item.threadId]?.activeTurn : null
      if (!active) {
        return item
      }
      const waiting = active.status === 'waiting_approval'
      return {
        ...item,
        status: active.status,
        hasError: false,
        needsAttention: waiting,
        waitingUserReply: waiting,
        summaryPreview: active.assistantText.slice(0, 120) || active.userMessage.slice(0, 120)
      }
    })

    return overlaid.toSorted((a, b) => {
      if (a.pinned !== b.pinned) {
        return a.pinned ? -1 : 1
      }
      const aUrgent = a.needsAttention || a.hasError
      const bUrgent = b.needsAttention || b.hasError
      if (aUrgent !== bUrgent) {
        return aUrgent ? -1 : 1
      }
      return b.updatedAt.localeCompare(a.updatedAt)
    })
  }, [soloThreads, soloSnapshots, runs, soloChatSearch])

  useEffect(() => {
    if (!confirmItemId) {
      return
    }
    const timer = setTimeout(() => setConfirmItemId(null), 3000)
    return () => clearTimeout(timer)
  }, [confirmItemId])

  const loading = (runsLoading || soloThreadsLoading) && unifiedItems.length === 0

  return (
    <aside
      data-testid="solo-chat-sidebar"
      className="flex h-full w-[236px] shrink-0 flex-col border-r border-white/[0.08] bg-[#0F0F11]"
    >
      <div className="flex flex-col gap-2 p-3">
        <button
          type="button"
          data-testid="new-session-btn"
          onClick={() => startNewDraftInPane(activePaneId, 'single_chat')}
          className="flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#141416] text-xs font-medium text-[#F4F4F5] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] transition-colors hover:bg-[#1C1C1F]"
        >
          <Plus size={13} aria-hidden />
          <span>新建单聊</span>
        </button>

        <div className="relative">
          <Search
            size={12}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[#71717A]"
            aria-hidden
          />
          <input
            type="text"
            data-testid="solo-chat-search-input"
            value={soloChatSearch}
            onChange={(e) => setSoloChatSearch(e.target.value)}
            placeholder="搜索聊天历史…"
            className="h-8 w-full rounded-lg border border-white/[0.08] bg-[#141416] pl-7 pr-2.5 text-xs text-[#F4F4F5] placeholder:text-[#52525B] focus:border-white/[0.18] focus:outline-none"
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 scrollbar-sleek">
        {loading ? (
          <div className="px-3 py-6 text-center text-xs text-[#71717A]">加载中…</div>
        ) : null}

        {!loading && unifiedItems.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-[#71717A]">
            {soloChatSearch.trim() ? '没有匹配的聊天记录' : '暂无历史单聊'}
          </div>
        ) : null}

        <div className="flex flex-col gap-0.5">
          {unifiedItems.map((item) => {
            const isSoloThread = Boolean(item.threadId)
            const isPrimary = isSoloThread
              ? primarySoloId === item.threadId
              : Boolean(item.runId && primaryRunId === item.runId)
            const isSecondary =
              splitView &&
              (isSoloThread
                ? secondarySoloId === item.threadId
                : Boolean(item.runId && secondaryRunId === item.runId))
            const isActive = isPrimary || isSecondary
            const showVital =
              item.hasError ||
              item.needsAttention ||
              item.isPaused ||
              item.status === 'Running' ||
              item.status === 'running' ||
              item.status === 'connecting' ||
              item.status === 'waiting_approval' ||
              isActive
            const isConfirming = confirmItemId === item.id
            const deleting = isSoloThread
              ? Boolean(item.threadId && inFlightActions[`delete_solo:${item.threadId}`])
              : Boolean(item.runId && inFlightActions[`delete_run:${item.runId}`])
            const agentSubtitle = item.cliId
              ? `${cliDisplayName(item.cliId)}${item.model ? ` · ${item.model}` : ''}${
                  effortShortLabelZh(item.effort) ? ` (${effortShortLabelZh(item.effort)})` : ''
                }`
              : ''

            return (
              <div
                key={item.id}
                onMouseLeave={() => {
                  if (isConfirming) {
                    setConfirmItemId(null)
                  }
                }}
                className={cn(
                  'group relative flex w-full items-center rounded-lg border-l-2 transition-colors',
                  isActive
                    ? 'border-[#10B981] bg-[#1C1C1F] text-[#F4F4F5]'
                    : 'border-transparent text-[#A1A1AA] hover:bg-[#161619] hover:text-[#E4E4E7]'
                )}
              >
                <button
                  type="button"
                  data-testid={`session-item-${item.id}`}
                  onClick={() => {
                    setConfirmItemId(null)
                    if (isSoloThread && item.threadId) {
                      void selectSoloThreadInPane(activePaneId, item.threadId)
                    } else if (item.runId) {
                      void selectRunInPane(activePaneId, item.runId)
                    }
                  }}
                  className="flex min-w-0 flex-1 flex-col gap-0.5 px-2.5 py-2 text-left"
                >
                  <div className="flex w-full items-center gap-2">
                    <span
                      className={cn(
                        'h-1.5 w-1.5 shrink-0 rounded-full',
                        showVital
                          ? runStateDotClass(item.status, item.needsAttention, item.hasError)
                          : 'bg-transparent'
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
                      {item.title}
                    </span>
                    {item.pinned ? (
                      <span
                        data-testid={`session-pinned-badge-${item.id}`}
                        className="shrink-0 rounded bg-white/[0.08] px-1 py-0.5 text-[9.5px] text-[#D4D4D8]"
                      >
                        置顶
                      </span>
                    ) : null}
                    {item.isPaused ? (
                      <span
                        data-testid={`session-paused-badge-${item.id}`}
                        className="shrink-0 text-[10px] font-medium text-[#FCD34D]"
                      >
                        已暂停
                      </span>
                    ) : item.status === 'waiting_approval' ? (
                      <span className="shrink-0 text-[10px] font-medium text-[#F59E0B]">
                        待审批
                      </span>
                    ) : item.waitingUserReply ? (
                      <span className="shrink-0 text-[10px] font-medium text-[#F59E0B]">
                        待回复
                      </span>
                    ) : item.hasError ? (
                      <span
                        data-testid={`session-error-badge-${item.id}`}
                        className="shrink-0 text-[10px] font-medium text-[#FCA5A5]"
                      >
                        报错
                      </span>
                    ) : item.needsAttention ? (
                      <span className="shrink-0 text-[10px] font-medium text-[#F59E0B]">
                        待确认
                      </span>
                    ) : (
                      <span className="shrink-0 text-[10px] text-[#71717A] group-hover:hidden">
                        {formatRelativeTime(item.updatedAt)}
                      </span>
                    )}
                  </div>

                  {agentSubtitle ? (
                    <div className="truncate pl-3.5 text-[10.5px] text-[#71717A]">
                      {agentSubtitle}
                    </div>
                  ) : null}
                </button>

                {isConfirming ? (
                  <button
                    type="button"
                    disabled={deleting}
                    data-testid={`session-delete-confirm-${item.id}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      setConfirmItemId(null)
                      if (isSoloThread && item.threadId) {
                        void deleteSoloThread(item.threadId)
                      } else if (item.runId) {
                        void deleteRunThread(item.runId, true)
                      }
                    }}
                    className="mr-1.5 shrink-0 rounded-md border border-[#EF4444]/35 bg-[#EF4444]/15 px-1.5 py-0.5 text-[10.5px] font-medium text-[#FCA5A5] transition-colors hover:bg-[#EF4444]/25 disabled:opacity-40"
                  >
                    确认删除
                  </button>
                ) : (
                  <div className="mr-1 hidden shrink-0 items-center gap-0.5 group-hover:flex focus-within:flex">
                    <button
                      type="button"
                      data-testid={`session-pin-btn-${item.id}`}
                      aria-label={item.pinned ? '取消置顶' : '置顶会话'}
                      title={item.pinned ? '取消置顶' : '置顶会话'}
                      onClick={(e) => {
                        e.stopPropagation()
                        if (isSoloThread && item.threadId) {
                          void toggleSoloThreadPinned(item.threadId, !item.pinned)
                        } else if (item.runId) {
                          void toggleRunPinned(item.runId, !item.pinned)
                        }
                      }}
                      className={cn(
                        'rounded p-1 transition-colors hover:bg-white/[0.08]',
                        item.pinned ? 'text-[#10B981]' : 'text-[#71717A] hover:text-[#F4F4F5]'
                      )}
                    >
                      <Pin size={11} aria-hidden />
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      data-testid={`session-delete-btn-${item.id}`}
                      aria-label="删除会话"
                      title="删除会话"
                      onClick={(e) => {
                        e.stopPropagation()
                        setConfirmItemId(item.id)
                      }}
                      className="rounded p-1 text-[#71717A] transition-colors hover:bg-white/[0.08] hover:text-[#FCA5A5]"
                    >
                      <X size={12} aria-hidden />
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </aside>
  )
}
