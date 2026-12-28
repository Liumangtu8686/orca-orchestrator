import React, { useEffect, useRef, useState } from 'react'
import { Loader2, Minimize2 } from 'lucide-react'
import { cn } from '@/lib/class-names'
import {
  computeContextWatermark,
  formatCompactTokenCount
} from '../../../../../shared/workflow/cli-context-limits'
import type { NodeUsageMetrics } from '../../../../../shared/workflow/workflow-types'

type ContextWatermarkBadgeProps = {
  usage: NodeUsageMetrics | null | undefined
  model?: string | null
  testId?: string
  canCompact?: boolean
  compacting?: boolean
  onCompact?: () => void
}

function buildTooltip(
  usage: NodeUsageMetrics | null | undefined,
  usedTokens: number | null,
  windowTokens: number | null,
  percent: number | null
): string {
  const parts: string[] = []
  if (usedTokens !== null) {
    parts.push(
      windowTokens
        ? `当前上下文：${usedTokens.toLocaleString()} / ${windowTokens.toLocaleString()} (${percent}%)`
        : `当前上下文：${usedTokens.toLocaleString()}`
    )
  }
  if (typeof usage?.inputTokens === 'number') {
    parts.push(`累计输入：${usage.inputTokens.toLocaleString()}`)
  }
  if (typeof usage?.outputTokens === 'number') {
    parts.push(`累计输出：${usage.outputTokens.toLocaleString()}`)
  }
  if (typeof usage?.cachedInputTokens === 'number' && usage.cachedInputTokens > 0) {
    parts.push(`缓存命中：${usage.cachedInputTokens.toLocaleString()}`)
  }
  return parts.join(' · ') || '暂无上下文统计'
}

/** Understated context window watermark pill with optional single-chat compaction popover. */
export function ContextWatermarkBadge({
  usage,
  model,
  testId = 'context-watermark-badge',
  canCompact = false,
  compacting = false,
  onCompact
}: ContextWatermarkBadgeProps): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) {
      return
    }
    const onMouseDown = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setOpen(false)
      }
    }
    window.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const watermark = computeContextWatermark(usage, model)
  const hasAnyTokenData =
    watermark.usedTokens !== null ||
    typeof usage?.inputTokens === 'number' ||
    typeof usage?.outputTokens === 'number'

  if (!hasAnyTokenData && !onCompact) {
    return null
  }

  const labelText =
    watermark.usedTokens !== null && watermark.windowTokens !== null
      ? `↑ ${formatCompactTokenCount(watermark.usedTokens)} / ${formatCompactTokenCount(watermark.windowTokens)} (${watermark.percent}%)`
      : hasAnyTokenData
        ? `↑ ${formatCompactTokenCount(watermark.usedTokens ?? usage?.inputTokens)} · ↓ ${formatCompactTokenCount(usage?.outputTokens)}`
        : '上下文'

  const toneClass =
    watermark.level === 'critical'
      ? 'border-[#EF4444]/35 bg-[#EF4444]/10 text-[#FCA5A5]'
      : watermark.level === 'warning'
        ? 'border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#FCD34D]'
        : 'border-white/[0.08] bg-[#1C1C1F] text-[#A1A1AA]'

  const tooltip = buildTooltip(
    usage,
    watermark.usedTokens,
    watermark.windowTokens,
    watermark.percent
  )
  const showDirectCompactHint =
    Boolean(onCompact) &&
    canCompact &&
    (watermark.level === 'warning' || watermark.level === 'critical')

  if (!onCompact) {
    return (
      <span
        data-testid={testId}
        title={tooltip}
        className={cn(
          'inline-flex h-5 items-center rounded-md border px-1.5 font-mono text-[10.5px]',
          toneClass
        )}
      >
        {labelText}
      </span>
    )
  }

  return (
    <div ref={rootRef} className="relative inline-flex items-center gap-1.5">
      <button
        type="button"
        data-testid={testId}
        title={tooltip}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'inline-flex h-7 items-center gap-1 rounded-lg border px-2 font-mono text-[11px] transition-colors hover:border-white/[0.16] hover:text-[#F4F4F5]',
          toneClass
        )}
      >
        <span>{labelText}</span>
      </button>

      {showDirectCompactHint ? (
        <button
          type="button"
          data-testid="single-chat-compact-hint-btn"
          disabled={compacting}
          onClick={onCompact}
          className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 px-2 text-[11px] text-[#FCD34D] transition-colors hover:bg-[#F59E0B]/20 disabled:opacity-40"
        >
          {compacting ? <Loader2 size={11} className="animate-spin" /> : <Minimize2 size={11} />}
          <span>精简续聊</span>
        </button>
      ) : null}

      {open ? (
        <div
          data-testid="context-watermark-popover"
          className="orca-orch-spotlight absolute bottom-9 left-0 z-40 flex w-[252px] flex-col gap-2.5 rounded-xl p-3 text-xs"
        >
          <div className="flex flex-col gap-1 text-[11px] text-[#A1A1AA]">
            <div className="flex items-center justify-between">
              <span>窗口占用</span>
              <span className="font-mono text-[#F4F4F5]">
                {watermark.usedTokens !== null
                  ? watermark.windowTokens
                    ? `${formatCompactTokenCount(watermark.usedTokens)} / ${formatCompactTokenCount(watermark.windowTokens)} (${watermark.percent}%)`
                    : formatCompactTokenCount(watermark.usedTokens)
                  : '—'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>累计输入 / 输出</span>
              <span className="font-mono text-[#D4D4D8]">
                {formatCompactTokenCount(usage?.inputTokens)} /{' '}
                {formatCompactTokenCount(usage?.outputTokens)}
              </span>
            </div>
            {typeof usage?.cachedInputTokens === 'number' && usage.cachedInputTokens > 0 ? (
              <div className="flex items-center justify-between">
                <span>缓存命中</span>
                <span className="font-mono text-[#D4D4D8]">
                  {formatCompactTokenCount(usage.cachedInputTokens)}
                </span>
              </div>
            ) : null}
          </div>

          <button
            type="button"
            data-testid="context-compact-action-btn"
            disabled={!canCompact || compacting}
            onClick={() => {
              setOpen(false)
              onCompact()
            }}
            className="flex h-7 w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#1C1C1F] text-xs text-[#F4F4F5] transition-colors hover:bg-[#232327] disabled:opacity-40"
          >
            {compacting ? <Loader2 size={12} className="animate-spin" /> : <Minimize2 size={12} />}
            <span>{compacting ? '正在精简上下文…' : '精简并新开上下文'}</span>
          </button>
        </div>
      ) : null}
    </div>
  )
}
