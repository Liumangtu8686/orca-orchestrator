import React, { useState } from 'react'
import { ArrowUp } from 'lucide-react'

type AutonomousFollowUpBarProps = {
  busy: boolean
  onSend: (message: string) => Promise<boolean>
  modelSlot?: React.ReactNode
}

function plainEnter(e: React.KeyboardEvent<HTMLTextAreaElement>): boolean {
  return (
    !e.nativeEvent.isComposing &&
    e.keyCode !== 229 &&
    (e.key === 'Enter' || e.key === 'NumpadEnter') &&
    !e.shiftKey &&
    !e.altKey &&
    !e.ctrlKey &&
    !e.metaKey
  )
}

export function AutonomousFollowUpBar({
  busy,
  onSend,
  modelSlot
}: AutonomousFollowUpBarProps): React.JSX.Element {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const trimmed = text.trim()
  const canSend = !busy && trimmed.length > 0
  const submit = async (): Promise<void> => {
    if (!canSend) {
      return
    }
    const message = trimmed
    setText('')
    setError(null)
    try {
      const ok = await onSend(message)
      if (!ok) {
        setText(message)
        setError('发送失败，主控没有继续。请看顶部错误提示后重试。')
      }
    } catch (err) {
      setText(message)
      setError(err instanceof Error ? err.message : '发送失败，主控没有继续。')
    }
  }
  return (
    <form
      data-testid="autonomous-followup-bar"
      className="flex flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {modelSlot ? <div className="flex items-center gap-1.5">{modelSlot}</div> : null}
      <div className="flex items-end gap-2">
        <textarea
          rows={2}
          data-testid="autonomous-followup-input"
          disabled={busy}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (!plainEnter(e)) {
              return
            }
            e.preventDefault()
            void submit()
          }}
          placeholder="继续补充需求、修改结果，或开始下一阶段..."
          className="max-h-28 min-h-[40px] min-w-0 flex-1 resize-none rounded-lg border border-white/[0.08] bg-[#141416] px-3 py-2 text-xs text-[#F4F4F5] placeholder:text-[#71717A] focus:border-white/25 focus:outline-none"
        />
        <button
          type="button"
          data-testid="autonomous-followup-send"
          disabled={!canSend}
          onClick={() => void submit()}
          className="orca-orch-cta inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-3 text-xs disabled:opacity-40"
        >
          <ArrowUp size={12} aria-hidden />
          <span>{busy ? '发送中…' : '发送'}</span>
        </button>
      </div>
      {error ? (
        <div data-testid="autonomous-followup-error" className="text-[11px] text-[#FCA5A5]">
          {error}
        </div>
      ) : null}
    </form>
  )
}
