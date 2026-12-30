import React from 'react'
import { ArrowLeft } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { SessionPhase, SessionTurnRef } from '../../../../../shared/workflow/session-model'
import { SESSION_PHASE_LABEL } from '../../../../../shared/workflow/session-model'

const PHASE_DOT: Record<SessionPhase, string> = {
  RUNNING: 'orca-orch-vital-running',
  WAITING_INPUT: 'bg-[#F59E0B]',
  WAITING_GATE: 'orca-orch-vital-warn',
  COMPLETED: 'bg-[#10B981]',
  FAILED: 'bg-[#EF4444]',
  BLOCKED: 'bg-[#EF4444]',
  STOPPED: 'bg-[#71717A]'
}

type SessionTurnSwitcherProps = {
  turns: readonly SessionTurnRef[]
  selectedRunId: string
  phase: SessionPhase
  onSelectTurn: (runId: string) => void
  onBackToEdit: () => void
}

export function SessionTurnSwitcher({
  turns,
  selectedRunId,
  phase,
  onSelectTurn,
  onBackToEdit
}: SessionTurnSwitcherProps): React.JSX.Element {
  const latest = turns.reduce((max, turn) => Math.max(max, turn.roundIndex), 1)
  return (
    <div className="flex min-w-0 items-center gap-2">
      <div
        data-testid="session-turn-switcher"
        className="flex max-w-[420px] items-center gap-1 overflow-x-auto"
      >
        {turns.map((turn) => {
          const selected = turn.runId === selectedRunId
          const isLatest = turn.roundIndex === latest
          return (
            <button
              key={turn.runId}
              type="button"
              data-testid={`session-turn-${turn.roundIndex}`}
              aria-pressed={selected}
              onClick={() => onSelectTurn(turn.runId)}
              className={cn(
                'inline-flex h-7 shrink-0 items-center rounded-full border px-2.5 text-[11px] font-medium',
                selected
                  ? 'border-white/[0.16] bg-[#232327] text-[#F4F4F5]'
                  : 'border-transparent text-[#71717A] hover:bg-white/[0.04] hover:text-[#D4D4D8]'
              )}
            >
              第 {turn.roundIndex} 轮{isLatest ? ' · 最新' : ''}
            </button>
          )
        })}
      </div>
      <span
        data-testid="blueprint-header-status-pill"
        className="inline-flex h-7 items-center gap-1.5 rounded-full border border-white/[0.1] bg-[#141416] px-2.5 text-[11px] font-medium text-[#D4D4D8]"
      >
        <span className={cn('h-1.5 w-1.5 rounded-full', PHASE_DOT[phase])} />
        <span>{SESSION_PHASE_LABEL[phase]}</span>
      </span>
      <button
        type="button"
        data-testid="blueprint-back-to-edit-btn"
        onClick={onBackToEdit}
        className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-[#71717A] hover:bg-white/[0.04] hover:text-[#D4D4D8]"
      >
        <ArrowLeft size={12} aria-hidden />
        <span>返回编排</span>
      </button>
    </div>
  )
}
