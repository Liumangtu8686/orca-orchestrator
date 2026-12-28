import React, { useState } from 'react'
import { Check, ChevronDown, ChevronRight, Copy, FileText } from 'lucide-react'
import type { NodeHandoffMetadata } from '../../../../../shared/workflow/workflow-types'
import { formatBytes } from './status-helpers'

type HandoffNoticeStripProps = {
  handoff: NodeHandoffMetadata | null | undefined
}

/** Collapsible input-envelope notice shown in Spotlight when upstream context was disk-offloaded. */
export function HandoffNoticeStrip({ handoff }: HandoffNoticeStripProps): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(false)
  const [copiedPath, setCopiedPath] = useState<string | null>(null)

  if (!handoff || !handoff.handoffTruncated) {
    return null
  }

  const copyPath = (filePath: string): void => {
    void navigator.clipboard?.writeText(filePath)
    setCopiedPath(filePath)
    setTimeout(() => setCopiedPath((cur) => (cur === filePath ? null : cur)), 1400)
  }

  return (
    <div
      data-testid="spotlight-handoff-strip"
      className="rounded-xl border border-white/[0.08] bg-[#0F0F11] px-3 py-2 text-xs"
    >
      <button
        type="button"
        data-testid="spotlight-handoff-toggle"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left"
      >
        <div className="flex min-w-0 items-center gap-2">
          {expanded ? (
            <ChevronDown size={12} className="shrink-0 text-[#71717A]" />
          ) : (
            <ChevronRight size={12} className="shrink-0 text-[#71717A]" />
          )}
          <span className="text-[#A1A1AA]">输入上下文 / 信封</span>
          <span
            data-testid="spotlight-handoff-badge"
            className="rounded-md border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-1.5 py-0.5 text-[10.5px] text-[#FCD34D]"
          >
            上下文已精简（完整内容已落盘）
          </span>
        </div>
        <span className="shrink-0 font-mono text-[10.5px] text-[#71717A]">
          {formatBytes(handoff.handoffInjectedBytes)} / {formatBytes(handoff.handoffOriginalBytes)}
        </span>
      </button>

      {expanded && handoff.handoffArtifactPaths.length > 0 ? (
        <div className="mt-2 flex flex-col gap-1.5 border-t border-white/[0.06] pt-2">
          {handoff.handoffArtifactPaths.map((p) => (
            <div
              key={p}
              className="flex items-center justify-between gap-2 rounded-lg bg-[#141416] px-2.5 py-1.5"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <FileText size={11} className="shrink-0 text-[#71717A]" aria-hidden />
                <span className="truncate font-mono text-[11px] text-[#D4D4D8]" title={p}>
                  {p}
                </span>
              </div>
              <button
                type="button"
                onClick={() => copyPath(p)}
                className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-[#A1A1AA] hover:bg-[#232327] hover:text-[#F4F4F5]"
              >
                {copiedPath === p ? <Check size={11} /> : <Copy size={11} />}
                <span>{copiedPath === p ? '已复制' : '复制路径'}</span>
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}
