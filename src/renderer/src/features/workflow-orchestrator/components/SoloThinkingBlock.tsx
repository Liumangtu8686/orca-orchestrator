import React, { useEffect, useState } from 'react'

type SoloThinkingBlockProps = {
  text: string
  startedAt?: string | null
  assistantStarted: boolean
  frozenMs?: number
}

function secondsLabel(ms: number): string {
  if (ms <= 0) {
    return '已思考'
  }
  return `已思考 ${(ms / 1000).toFixed(1)}s`
}

export function SoloThinkingBlock({
  text,
  startedAt,
  assistantStarted,
  frozenMs = 0
}: SoloThinkingBlockProps): React.JSX.Element | null {
  const trimmed = text.trim()
  const [open, setOpen] = useState(!assistantStarted)
  const [elapsed, setElapsed] = useState(frozenMs)
  useEffect(() => {
    if (assistantStarted) {
      setOpen(false)
      if (frozenMs > 0) {
        setElapsed(frozenMs)
        return
      }
      if (!startedAt) {
        return
      }
      const start = Date.parse(startedAt)
      if (Number.isFinite(start)) {
        setElapsed(Math.max(0, Date.now() - start))
      }
      return
    }
    setOpen(true)
    if (!startedAt) {
      return
    }
    const start = Date.parse(startedAt)
    if (!Number.isFinite(start)) {
      return
    }
    const tick = (): void => setElapsed(Math.max(0, Date.now() - start))
    tick()
    const timer = setInterval(tick, 200)
    return () => clearInterval(timer)
  }, [assistantStarted, frozenMs, startedAt])
  if (!trimmed) {
    return null
  }
  return (
    <div data-testid="solo-thinking-block" className="text-[12px] leading-relaxed text-[#71717A]">
      <button
        type="button"
        data-testid="solo-thinking-toggle"
        onClick={() => setOpen((value) => !value)}
        className="text-left text-[#A1A1AA] hover:text-[#D4D4D8]"
      >
        {assistantStarted ? secondsLabel(elapsed) : '思考过程'}
      </button>
      {open ? (
        <div data-testid="solo-live-thinking" className="mt-1 whitespace-pre-wrap">
          {trimmed}
        </div>
      ) : null}
    </div>
  )
}
