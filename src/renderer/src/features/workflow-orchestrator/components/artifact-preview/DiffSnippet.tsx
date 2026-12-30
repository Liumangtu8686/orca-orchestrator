import React, { useState } from 'react'
import type { ParsedDiffLine } from '../../utils/diff-parser'
import { foldUnchangedContext } from '../../utils/artifact-preview-policy'

const LINE_CLASS = {
  add: 'bg-[#10B981]/15 text-[#34D399]',
  del: 'bg-[#EF4444]/15 text-[#FCA5A5]',
  meta: 'bg-white/[0.04] text-[#A1A1AA]',
  context: 'text-[#E4E4E7]'
} as const

function kindAttr(kind: ParsedDiffLine['kind']): 'add' | 'del' | 'hunk' | 'context' {
  if (kind === 'add') {
    return 'add'
  }
  if (kind === 'del') {
    return 'del'
  }
  if (kind === 'meta') {
    return 'hunk'
  }
  return 'context'
}

function DiffLine({ line }: { line: ParsedDiffLine }): React.JSX.Element {
  const kind = kindAttr(line.kind)
  const prefix =
    line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : line.kind === 'meta' ? '' : ' '
  const text = line.kind === 'meta' ? line.content : `${prefix}${line.content}`
  return (
    <div
      data-diff-kind={kind}
      className={`w-max min-w-full whitespace-pre px-2 ${LINE_CLASS[line.kind]}`}
    >
      {text.length > 0 ? text : ' '}
    </div>
  )
}

export function DiffSnippet({ lines }: { lines: readonly ParsedDiffLine[] }): React.JSX.Element {
  const rows = foldUnchangedContext(lines)
  const [open, setOpen] = useState<Readonly<Record<string, boolean>>>({})
  return (
    <div className="scrollbar-sleek overflow-x-auto rounded-lg border border-white/[0.08] bg-[#0A0A0B] font-mono text-[11px] leading-[1.55]">
      {rows.map((row) => {
        if (row.kind === 'line') {
          return <DiffLine key={row.key} line={row.line} />
        }
        if (open[row.key]) {
          return (
            <React.Fragment key={row.key}>
              {row.lines.map((line, index) => (
                <DiffLine key={`${row.key}-${index}`} line={line} />
              ))}
            </React.Fragment>
          )
        }
        return (
          <button
            key={row.key}
            type="button"
            data-testid="artifact-context-fold"
            onClick={() => setOpen((current) => ({ ...current, [row.key]: true }))}
            className="block w-full border-y border-white/[0.06] bg-white/[0.03] px-2 py-1 text-left text-[11px] text-[#A1A1AA] hover:bg-white/[0.06] hover:text-[#F4F4F5]"
          >
            +{row.count} 行
          </button>
        )
      })}
    </div>
  )
}
