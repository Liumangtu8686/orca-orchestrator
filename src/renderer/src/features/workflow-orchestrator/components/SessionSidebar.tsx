import React, { useEffect, useMemo, useState } from 'react'
import { Pin, Plus, Search, X } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { groupRunsByThread } from '../store/orchestrator-draft-helpers'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import {
  cliDisplayName,
  effortShortLabelZh,
  formatRelativeTime,
  runStateDotClass
} from './status-helpers'

/** Solo Chat Left Sidebar: reverse-chronological chat history with search, pin, agent label, and confirmation indicators. */
export function SessionSidebar(): React.JSX.Element {
  const runs = useWorkflowOrchestratorStore((s) => s.runs)
  const runsLoading = useWorkflowOrchestratorStore((s) => s.runsLoading)
  const soloChatSearch = useWorkflowOrchestratorStore((s) => s.soloChatSearch)
  const setSoloChatSearch = useWorkflowOrchestratorStore((s) => s.setSoloChatSearch)
  const activePaneId = useWorkflowOrchestratorStore((s) => s.activePaneId)
  const primaryRunId = useWorkflowOrchestratorStore((s) => s.panes.primary.runId)
  const secondaryRunId = useWorkflowOrchestratorStore((s) => s.panes.secondary.runId)
  const splitView = useWorkflowOrchestratorStore((s) => s.splitView)
  const inFlightActions = useWorkflowOrchestratorStore((s) => s.inFlightActions)
  const startNewDraftInPane = useWorkflowOrchestratorStore((s) => s.startNewDraftInPane)
  const selectRunInPane = useWorkflowOrchestratorStore((s) => s.selectRunInPane)
  const deleteRunThread = useWorkflowOrchestratorStore((s) => s.deleteRunThread)
  const toggleRunPinned = useWorkflowOrchestratorStore((s) => s.toggleRunPinned)

  const [confirmThreadId, setConfirmThreadId] = useState<string | null>(null)

  const threadGroups = useMemo(() => {
    const soloRuns = runs.filter((r) => !r.blueprintId)
    const grouped = groupRunsByThread(soloRuns)
    const query = soloChatSearch.trim().toLowerCase()
    const filtered = query
      ? grouped.filter(
          (g) =>
            g.title.toLowerCase().includes(query) ||
            (g.latestRun.primaryModel ?? '').toLowerCase().includes(query) ||
            (g.latestRun.summaryPreview ?? '').toLowerCase().includes(query)
        )
      : grouped

    return filtered.toSorted((a, b) => {
      const aPinned = a.rounds.some((r) => Boolean(r.pinned))
      const bPinned = b.rounds.some((r) => Boolean(r.pinned))
      if (aPinned !== bPinned) {
        return aPinned ? -1 : 1
      }
      return b.updatedAt.localeCompare(a.updatedAt)
    })
  }, [runs, soloChatSearch])

  useEffect(() => {
    if (!confirmThreadId) {
      return
    }
    const timer = setTimeout(() => setConfirmThreadId(null), 3000)
    return () => clearTimeout(timer)
  }, [confirmThreadId])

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
        {runsLoading && threadGroups.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-[#71717A]">加载中…</div>
        ) : null}

        {!runsLoading && threadGroups.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-[#71717A]">
            {soloChatSearch.trim() ? '没有匹配的聊天记录' : '暂无历史单聊'}
          </div>
        ) : null}

        <div className="flex flex-col gap-0.5">
          {threadGroups.map((group) => {
            const runIdsInThread = new Set(group.rounds.map((r) => r.runId))
            const isPrimary = primaryRunId ? runIdsInThread.has(primaryRunId) : false
            const isSecondary =
              splitView && secondaryRunId ? runIdsInThread.has(secondaryRunId) : false
            const isActive = isPrimary || isSecondary
            const isPinned = group.rounds.some((r) => Boolean(r.pinned))
            const showVital =
              group.needsAttention ||
              group.state === 'Running' ||
              group.state === 'Failed' ||
              isActive
            const isConfirming = confirmThreadId === group.threadId
            const deleting = Boolean(inFlightActions[`delete_run:${group.latestRun.runId}`])
            const agentSubtitle = group.latestRun.primaryCliId
              ? `${cliDisplayName(group.latestRun.primaryCliId)}${
                  group.latestRun.primaryModel ? ` · ${group.latestRun.primaryModel}` : ''
                }${
                  effortShortLabelZh(group.latestRun.primaryEffort)
                    ? ` (${effortShortLabelZh(group.latestRun.primaryEffort)})`
                    : ''
                }`
              : ''

            return (
              <div
                key={group.threadId}
                onMouseLeave={() => {
                  if (isConfirming) {
                    setConfirmThreadId(null)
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
                  data-testid={`session-item-${group.latestRun.runId}`}
                  onClick={() => {
                    setConfirmThreadId(null)
                    void selectRunInPane(activePaneId, group.latestRun.runId)
                  }}
                  className="flex min-w-0 flex-1 flex-col gap-0.5 px-2.5 py-2 text-left"
                >
                  <div className="flex w-full items-center gap-2">
                    <span
                      className={cn(
                        'h-1.5 w-1.5 shrink-0 rounded-full',
                        showVital
                          ? runStateDotClass(group.state, group.needsAttention)
                          : 'bg-transparent'
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
                      {group.title}
                    </span>
                    {isPinned ? (
                      <span
                        data-testid={`session-pinned-badge-${group.latestRun.runId}`}
                        className="shrink-0 rounded bg-white/[0.08] px-1 py-0.5 text-[9.5px] text-[#D4D4D8]"
                      >
                        置顶
                      </span>
                    ) : null}
                    {group.waitingUserReply ? (
                      <span className="shrink-0 text-[10px] font-medium text-[#F59E0B]">
                        待回复
                      </span>
                    ) : group.needsAttention ? (
                      <span className="shrink-0 text-[10px] font-medium text-[#F59E0B]">
                        待确认
                      </span>
                    ) : (
                      <span className="shrink-0 text-[10px] text-[#71717A] group-hover:hidden">
                        {formatRelativeTime(group.updatedAt)}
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
                    data-testid={`session-delete-confirm-${group.latestRun.runId}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      setConfirmThreadId(null)
                      void deleteRunThread(group.latestRun.runId, true)
                    }}
                    className="mr-1.5 shrink-0 rounded-md border border-[#EF4444]/35 bg-[#EF4444]/15 px-1.5 py-0.5 text-[10.5px] font-medium text-[#FCA5A5] transition-colors hover:bg-[#EF4444]/25 disabled:opacity-40"
                  >
                    确认删除
                  </button>
                ) : (
                  <div className="mr-1 hidden shrink-0 items-center gap-0.5 group-hover:flex focus-within:flex">
                    <button
                      type="button"
                      data-testid={`session-pin-btn-${group.latestRun.runId}`}
                      aria-label={isPinned ? '取消置顶' : '置顶会话'}
                      title={isPinned ? '取消置顶' : '置顶会话'}
                      onClick={(e) => {
                        e.stopPropagation()
                        void toggleRunPinned(group.latestRun.runId, !isPinned)
                      }}
                      className={cn(
                        'rounded p-1 transition-colors hover:bg-white/[0.08]',
                        isPinned ? 'text-[#10B981]' : 'text-[#71717A] hover:text-[#F4F4F5]'
                      )}
                    >
                      <Pin size={11} aria-hidden />
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      data-testid={`session-delete-btn-${group.latestRun.runId}`}
                      aria-label="删除会话"
                      title="删除会话"
                      onClick={(e) => {
                        e.stopPropagation()
                        setConfirmThreadId(group.threadId)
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
