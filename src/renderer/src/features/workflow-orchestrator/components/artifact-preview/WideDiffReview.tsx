import React, { useMemo, useState } from 'react'
import {
  baseName,
  diffFileLines,
  reviewDiffFiles,
  statusLetter
} from '../../utils/artifact-preview-policy'
import { DiffSnippet } from './DiffSnippet'

const MARKER_CLASS = {
  A: 'text-[#34D399]',
  M: 'text-[#7DD3FC]',
  D: 'text-[#FCA5A5]',
  R: 'text-[#A1A1AA]'
} as const

export function WideDiffReview({ diffContent }: { diffContent: string }): React.JSX.Element {
  const files = useMemo(() => reviewDiffFiles(diffContent), [diffContent])
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(files[0]?.displayPath ?? '')
  const needle = query.trim().toLowerCase()
  const shown = needle
    ? files.filter((file) => file.displayPath.toLowerCase().includes(needle))
    : files
  const current =
    files.find((file) => file.displayPath === selected && shown.includes(file)) ?? shown[0] ?? null
  return (
    <div data-testid="artifact-wide-diff" className="flex min-h-[360px] gap-3">
      <aside className="flex w-60 shrink-0 flex-col gap-2">
        <input
          data-testid="artifact-diff-filter"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="筛选文件名"
          className="rounded-md border border-white/[0.08] bg-[#141416] px-2 py-1.5 text-[11px] text-[#F4F4F5] outline-none placeholder:text-[#71717A]"
        />
        <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col overflow-auto rounded-lg border border-white/[0.08]">
          {shown.length === 0 ? (
            <div className="px-2 py-3 text-[11px] text-[#71717A]">无匹配文件</div>
          ) : (
            shown.map((file) => {
              const letter = statusLetter(file.status)
              const active = current?.displayPath === file.displayPath
              return (
                <button
                  key={file.displayPath}
                  type="button"
                  data-testid="artifact-wide-diff-file"
                  data-path={file.displayPath}
                  aria-current={active ? 'true' : undefined}
                  title={file.displayPath}
                  onClick={() => setSelected(file.displayPath)}
                  className={
                    active
                      ? 'flex items-center gap-2 bg-white/[0.06] px-2 py-1.5 text-left'
                      : 'flex items-center gap-2 px-2 py-1.5 text-left hover:bg-white/[0.04]'
                  }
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
                  <span className="shrink-0 font-mono text-[10px] text-[#A1A1AA]">
                    +{file.addedCount} -{file.deletedCount}
                  </span>
                </button>
              )
            })
          )}
        </div>
      </aside>
      <div data-testid="artifact-wide-diff-pane" className="min-w-0 flex-1">
        {current ? (
          current.isBinary ? (
            <div className="text-xs text-[#71717A]">二进制文件变更（不展示文本差异）</div>
          ) : (
            <DiffSnippet lines={diffFileLines(current)} />
          )
        ) : (
          <div className="text-xs text-[#71717A]">当前暂无代码差异</div>
        )}
      </div>
    </div>
  )
}
