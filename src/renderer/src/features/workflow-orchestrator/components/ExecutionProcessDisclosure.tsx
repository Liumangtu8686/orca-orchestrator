import React from 'react'
import { displayToolName } from '../../../../../shared/workflow/tool-display-name'
import type { ExecutionTimelineItem } from '../../../../../shared/workflow/execution-display'

function timelineItemKey(item: ExecutionTimelineItem, seen: Map<string, number>): string {
  const base = item.kind === 'tool' ? `tool:${item.name}` : `${item.kind}:${item.text}`
  const occurrence = (seen.get(base) ?? 0) + 1
  seen.set(base, occurrence)
  return `${base}:${occurrence}`
}

export function ExecutionProcessDisclosure({
  items
}: {
  items: readonly ExecutionTimelineItem[]
}): React.JSX.Element | null {
  if (items.length === 0) {
    return null
  }
  const seen = new Map<string, number>()
  return (
    <details
      data-testid="blueprint-execution-process"
      className="rounded-xl border border-white/[0.08] bg-[#141416]/70 px-3 py-2 text-xs"
    >
      <summary className="cursor-pointer text-[#A1A1AA]">执行过程</summary>
      <div className="mt-2 flex flex-col gap-2">
        {items.map((item) => {
          const key = timelineItemKey(item, seen)
          if (item.kind === 'thinking') {
            return (
              <div
                key={key}
                data-testid="blueprint-process-thinking"
                className="whitespace-pre-wrap text-[11.5px] leading-relaxed text-[#A1A1AA]"
              >
                {item.text}
              </div>
            )
          }
          if (item.kind === 'tool') {
            return (
              <div key={key} className="text-[11px] text-[#7DD3FC]">
                调用工具 {displayToolName(item.name)}
              </div>
            )
          }
          return (
            <div
              key={key}
              className="whitespace-pre-wrap text-[11.5px] leading-relaxed text-[#D4D4D8]"
            >
              {item.text}
            </div>
          )
        })}
      </div>
    </details>
  )
}
