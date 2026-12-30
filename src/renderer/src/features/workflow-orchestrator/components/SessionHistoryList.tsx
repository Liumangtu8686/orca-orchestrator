import React from 'react'
import { cn } from '@/lib/class-names'
import { aggregateSessions, type SessionPhase } from '../../../../../shared/workflow/session-model'
import type { WorkflowRunListItem } from '../../../../../shared/workflow/workflow-types'
import { formatRelativeTime } from './status-helpers'

const PHASE_DOT: Record<SessionPhase, string> = {
  RUNNING: 'orca-orch-vital-running',
  WAITING_INPUT: 'bg-[#F59E0B]',
  WAITING_GATE: 'orca-orch-vital-warn',
  COMPLETED: 'bg-[#10B981]',
  FAILED: 'bg-[#EF4444]',
  BLOCKED: 'bg-[#EF4444]',
  STOPPED: 'bg-[#71717A]'
}

type SessionHistoryListProps = {
  runs: readonly WorkflowRunListItem[]
  activeRunId: string | null
  onSelectRun: (runId: string) => void
}

export function SessionHistoryList({
  runs,
  activeRunId,
  onSelectRun
}: SessionHistoryListProps): React.JSX.Element {
  const sessions = aggregateSessions(runs)
  if (sessions.length === 0) {
    return (
      <div className="py-10 text-center text-xs text-[#71717A]">该工作模式暂无过往运行记录</div>
    )
  }
  return (
    <div className="flex flex-col gap-1.5">
      {sessions.map((session) => {
        const active = session.turns.some((turn) => turn.runId === activeRunId)
        return (
          <button
            key={session.sessionId}
            type="button"
            data-testid={`blueprint-history-item-${session.latestRunId}`}
            onClick={() => onSelectRun(session.latestRunId)}
            className={cn(
              'flex flex-col gap-1 rounded-xl border p-3 text-left transition-colors',
              active
                ? 'border-[#10B981]/50 bg-[#14231E]/60'
                : 'border-white/[0.08] bg-[#141416] hover:border-white/[0.14] hover:bg-[#1A1A1E]'
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="truncate text-xs font-medium text-[#F4F4F5]">{session.title}</div>
              <span className="shrink-0 text-[10px] text-[#71717A]">
                {formatRelativeTime(session.updatedAt)}
              </span>
            </div>
            {session.targetDir ? (
              <div className="truncate text-[11px] text-[#71717A]">{session.targetDir}</div>
            ) : null}
            <div className="flex items-center gap-2 text-[11px] text-[#A1A1AA]">
              <span
                className={cn('h-1.5 w-1.5 rounded-full', PHASE_DOT[session.phase])}
                aria-hidden
              />
              <span>{session.phaseLabel}</span>
              <span>·</span>
              <span>{session.turnCount} 轮</span>
            </div>
            {session.summary ? (
              <div className="line-clamp-2 text-[11px] text-[#71717A]">{session.summary}</div>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}
