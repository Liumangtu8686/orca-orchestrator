import React, { useState } from 'react'
import { Check, Square } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { SessionCommandModel } from '../../../../../shared/workflow/session-model'

type SessionCommandBarProps = {
  model: SessionCommandModel
  busy?: boolean
  progress?: string | null
  onStop?: () => void
  onApprove?: () => void
  onReturnLatest?: () => void
  onSubmit?: (text: string) => void
}

export function SessionCommandBar({
  model,
  busy = false,
  progress,
  onStop,
  onApprove,
  onReturnLatest,
  onSubmit
}: SessionCommandBarProps): React.JSX.Element {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const inputId = model.mode === 'gate' ? 'blueprint-gate-focus-comment' : 'session-command-input'

  const submit = (): void => {
    const trimmed = text.trim()
    if (!model.submitAction) {
      return
    }
    if (!trimmed) {
      if (model.mode === 'gate') {
        setError('请先填写修改意见，再打回上游重做')
      }
      return
    }
    setError(null)
    setText('')
    onSubmit?.(trimmed)
  }

  const runPrimary = (): void => {
    if (model.primaryAction === 'stop') {
      onStop?.()
    } else if (model.primaryAction === 'approve') {
      onApprove?.()
    } else if (model.primaryAction === 'return_latest') {
      onReturnLatest?.()
    }
  }

  return (
    <div className="shrink-0 px-5 pb-4 pt-2">
      <div
        data-testid="session-command-bar"
        data-mode={model.mode}
        className="orca-orch-elevated mx-auto flex w-full max-w-[780px] flex-col gap-2 rounded-2xl border border-white/[0.1] bg-[#141416]/95 px-4 py-3"
      >
        {model.prompt ? (
          <div data-testid="session-command-prompt" className="text-xs leading-5 text-[#D4D4D8]">
            {model.prompt}
          </div>
        ) : null}
        {model.mode === 'running' && progress ? (
          <div className="flex items-center gap-2 text-xs text-[#D4D4D8]">
            <span className="orca-orch-vital-running h-2 w-2 rounded-full" />
            <span>{progress}</span>
          </div>
        ) : null}
        <div className="flex items-center gap-2">
          {model.mode !== 'snapshot' && model.mode !== 'running' ? (
            <input
              type="text"
              data-testid={inputId}
              value={text}
              disabled={!model.inputEnabled || busy}
              placeholder={model.placeholder}
              onChange={(event) => {
                setText(event.target.value)
                if (error) {
                  setError(null)
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !isImeOwnedKeyboardEvent(event)) {
                  event.preventDefault()
                  submit()
                }
              }}
              className="h-9 min-w-0 flex-1 rounded-lg border border-white/[0.12] bg-[#0B0B0D] px-3 text-xs text-[#F4F4F5] placeholder:text-[#71717A] focus:border-[#10B981]/60 focus:outline-none disabled:opacity-50"
            />
          ) : null}
          {model.mode === 'running' ? (
            <div className="min-w-0 flex-1 text-xs text-[#A1A1AA]">{model.placeholder}</div>
          ) : null}
          {model.primaryLabel ? (
            <button
              type="button"
              data-testid={
                model.primaryAction === 'stop'
                  ? 'blueprint-cancel-run-btn'
                  : model.primaryAction === 'approve'
                    ? 'blueprint-gate-focus-approve'
                    : 'session-return-latest-btn'
              }
              disabled={busy}
              onClick={runPrimary}
              className={cn(
                'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold disabled:opacity-40',
                model.primaryAction === 'stop'
                  ? 'border border-[#EF4444]/40 bg-[#EF4444]/15 text-[#FCA5A5]'
                  : 'bg-[#10B981] text-[#052E20] hover:bg-[#34D399]'
              )}
            >
              {model.primaryAction === 'stop' ? (
                <Square size={11} fill="currentColor" aria-hidden />
              ) : model.primaryAction === 'approve' ? (
                <Check size={13} aria-hidden />
              ) : null}
              <span>{model.primaryLabel}</span>
            </button>
          ) : null}
          {model.submitAction === 'gate_reject' ? (
            <button
              type="button"
              data-testid="blueprint-gate-focus-reject"
              disabled={busy}
              onClick={submit}
              className="inline-flex h-9 shrink-0 items-center rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/15 px-3 text-xs font-medium text-[#FCA5A5] disabled:opacity-40"
            >
              打回上游
            </button>
          ) : null}
          {model.submitAction === 'reply' || model.submitAction === 'next_turn' ? (
            <button
              type="button"
              data-testid="session-command-send"
              disabled={busy || !text.trim()}
              onClick={submit}
              className="inline-flex h-9 shrink-0 items-center rounded-lg bg-[#10B981] px-3.5 text-xs font-semibold text-[#052E20] hover:bg-[#34D399] disabled:opacity-40"
            >
              发送
            </button>
          ) : null}
        </div>
        {error ? <div className="text-[11px] text-[#FCA5A5]">{error}</div> : null}
      </div>
    </div>
  )
}
