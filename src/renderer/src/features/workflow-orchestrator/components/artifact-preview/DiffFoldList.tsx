import React, { useMemo, useState } from 'react'
import {
  baseName,
  diffFileLines,
  hiddenDiffFileCount,
  reviewDiffFiles,
  statusLetter,
  visibleDiffFileCount
} from '../../utils/artifact-preview-policy'
import { countDiffStats } from '../status-helpers'
import { DiffSnippet } from './DiffSnippet'

const MARKER_CLASS = {
  A: 'text-[#34D399]',
  M: 'text-[#7DD3FC]',
  D: 'text-[#FCA5A5]',
  R: 'text-[#A1A1AA]'
} as const

export function DiffFoldList({
  diffContent,
  onOpenWide
}: {
  diffContent: string
  onOpenWide: () => void
}): React.JSX.Element | null {
  const files = useMemo(() => reviewDiffFiles(diffContent), [diffContent])
  const [listOpen, setListOpen] = useState(true)
  const [openKey, setOpenKey] = useState<string | null>(null)
  const [showRest, setShowRest] = useState(false)
  if (files.length === 0) {
    return null
  }
  const stats = countDiffStats(diffContent)
  const visible = visibleDiffFileCount(files.length, showRest)
  const hidden = hiddenDiffFileCount(files.length, showRest)
  const shown = files.slice(0, visible)
  return (
    <div
      data-testid="artifact-diff-fold"
      className="rounded-xl border border-white/[0.08] bg-[#141416]"
    >
      <div className="flex items-center gap-2 px-2.5 py-2">
        <button
          type="button"
          data-testid="artifact-diff-summary"
          aria-expanded={listOpen}
          onClick={() => setListOpen((open) => !open)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-[11px] text-[#E4E4E7]"
        >
          <span className="truncate">
            已更改 {files.length} 个文件
            <span className="ml-2 font-mono text-[#34D399]">+{stats.added}</span>
            <span className="ml-1 font-mono text-[#F87171]">-{stats.deleted}</span>
          </span>
        </button>
        <button
          type="button"
          data-testid="artifact-diff-wide"
          onClick={onOpenWide}
          className="shrink-0 text-[11px] text-[#7DD3FC] hover:underline"
        >
          宽屏审查 ↗
        </button>
      </div>
      {listOpen ? (
        <div data-testid="artifact-diff-list" className="border-t border-white/[0.06]">
          {shown.map((file, index) => {
            const key = `${file.displayPath}:${index}`
            const letter = statusLetter(file.status)
            const open = openKey === key
            return (
              <div key={key} className="border-b border-white/[0.04] last:border-b-0">
                <button
                  type="button"
                  data-testid="artifact-diff-file"
                  data-path={file.displayPath}
                  data-status={letter}
                  aria-expanded={open}
                  title={file.displayPath}
                  onClick={() => setOpenKey(open ? null : key)}
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-white/[0.04]"
                >
                  <span
                    className={`w-4 shrink-0 font-mono text-[11px] font-semibold ${MARKER_CLASS[letter]}`}
                  >
                    {letter}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[#F4F4F5]">
                    {baseName(file.displayPath)}
                  </span>
                  {file.isBinary ? (
                    <span className="shrink-0 text-[10px] text-[#A1A1AA]">二进制</span>
                  ) : null}
                  <span className="shrink-0 font-mono text-[10px]">
                    {file.addedCount > 0 ? (
                      <span className="text-[#34D399]">+{file.addedCount}</span>
                    ) : null}
                    {file.deletedCount > 0 ? (
                      <span className="ml-1 text-[#F87171]">-{file.deletedCount}</span>
                    ) : null}
                  </span>
                </button>
                {open ? (
                  <div data-testid="artifact-diff-body" className="px-2 pb-2">
                    {file.isBinary ? (
                      <div className="text-[11px] text-[#71717A]">
                        二进制文件变更（不展示文本差异）
                      </div>
                    ) : (
                      <DiffSnippet lines={diffFileLines(file)} />
                    )}
                  </div>
                ) : null}
              </div>
            )
          })}
          {hidden > 0 ? (
            <div className="flex items-center justify-between gap-2 px-2.5 py-2">
              <button
                type="button"
                data-testid="artifact-diff-rest"
                onClick={() => setShowRest(true)}
                className="text-[11px] text-[#A1A1AA] hover:text-[#F4F4F5]"
              >
                展开其余 {hidden} 个文件
              </button>
              <button
                type="button"
                data-testid="artifact-diff-wide-more"
                onClick={onOpenWide}
                className="text-[11px] text-[#7DD3FC] hover:underline"
              >
                宽屏审查
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
