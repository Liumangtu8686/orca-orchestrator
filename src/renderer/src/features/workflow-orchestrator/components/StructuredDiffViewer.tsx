import React, { useMemo, useState } from 'react'
import { FileCode2 } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { parseUnifiedDiff, type DiffFileStatus, type ParsedDiffFile } from '../utils/diff-parser'

const MAX_RENDERED_LINES_PER_FILE = 400

function statusBadgeStyle(status: DiffFileStatus): { label: string; className: string } {
  switch (status) {
    case 'added':
      return {
        label: '新增',
        className: 'border-[#10B981]/30 bg-[#10B981]/15 text-[#6EE7B7]'
      }
    case 'deleted':
      return {
        label: '删除',
        className: 'border-[#EF4444]/30 bg-[#EF4444]/15 text-[#FCA5A5]'
      }
    case 'renamed':
      return {
        label: '重命名',
        className: 'border-white/[0.14] bg-white/[0.06] text-[#D4D4D8]'
      }
    case 'modified':
      return {
        label: '修改',
        className: 'border-[#38BDF8]/30 bg-[#38BDF8]/12 text-[#7DD3FC]'
      }
  }
}

function DiffFileCard({ file }: { file: ParsedDiffFile }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const badge = statusBadgeStyle(file.status)
  const totalLines = useMemo(
    () => file.hunks.reduce((sum, h) => sum + h.lines.length, 0),
    [file.hunks]
  )

  let renderedCount = 0

  return (
    <div
      data-testid="structured-diff-file-card"
      className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#141416]"
    >
      {/* File Header */}
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] bg-[#161619] px-3 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              'shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium leading-none',
              badge.className
            )}
          >
            {badge.label}
          </span>
          <span className="truncate font-mono text-[11.5px] text-[#F4F4F5]">
            {file.displayPath}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 font-mono text-[11px]">
          {file.addedCount > 0 ? <span className="text-[#34D399]">+{file.addedCount}</span> : null}
          {file.deletedCount > 0 ? (
            <span className="text-[#F87171]">-{file.deletedCount}</span>
          ) : null}
        </div>
      </div>

      {/* File Diff Body */}
      {file.isBinary ? (
        <div className="px-3 py-3 text-xs text-[#71717A]">二进制文件变更（不展示文本差异）</div>
      ) : file.hunks.length === 0 ? (
        <div className="px-3 py-3 text-xs text-[#71717A]">仅元数据或空文件变更</div>
      ) : (
        <div className="scrollbar-sleek max-h-72 overflow-auto bg-[#0A0A0B] font-mono text-[11.5px] leading-[1.55]">
          <table className="w-full border-collapse">
            <tbody>
              {file.hunks.map((hunk, hIdx) => {
                if (!expanded && renderedCount >= MAX_RENDERED_LINES_PER_FILE) {
                  return null
                }
                const remaining = expanded
                  ? hunk.lines.length
                  : Math.max(0, MAX_RENDERED_LINES_PER_FILE - renderedCount)
                const slice = hunk.lines.slice(0, remaining)
                renderedCount += slice.length

                return (
                  <React.Fragment key={`${hIdx}_${hunk.header}`}>
                    <tr className="bg-white/[0.03] text-[#71717A]">
                      <td
                        colSpan={4}
                        className="border-y border-white/[0.06] px-3 py-1 text-[11px]"
                      >
                        {hunk.header}
                      </td>
                    </tr>
                    {slice.map((line, lIdx) => {
                      const isAdd = line.kind === 'add'
                      const isDel = line.kind === 'del'
                      const isMeta = line.kind === 'meta'
                      return (
                        <tr
                          key={`${hIdx}_${lIdx}`}
                          className={cn(
                            isAdd && 'bg-[#10B981]/[0.11] text-[#6EE7B7]',
                            isDel && 'bg-[#EF4444]/[0.11] text-[#FCA5A5]',
                            isMeta && 'text-[#71717A]',
                            !isAdd && !isDel && !isMeta && 'text-[#D4D4D8]'
                          )}
                        >
                          <td className="w-10 select-none border-r border-white/[0.05] px-2 text-right text-[10.5px] text-[#52525B]">
                            {line.oldLine ?? ''}
                          </td>
                          <td className="w-10 select-none border-r border-white/[0.05] px-2 text-right text-[10.5px] text-[#52525B]">
                            {line.newLine ?? ''}
                          </td>
                          <td className="w-5 select-none pl-2 text-center">
                            {isAdd ? '+' : isDel ? '-' : ' '}
                          </td>
                          <td className="whitespace-pre pr-3">{line.content || ' '}</td>
                        </tr>
                      )
                    })}
                  </React.Fragment>
                )
              })}
            </tbody>
          </table>
          {!expanded && totalLines > MAX_RENDERED_LINES_PER_FILE ? (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="w-full border-t border-white/[0.08] bg-[#141416] py-1.5 text-center font-sans text-xs text-[#A1A1AA] hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
            >
              展开剩余 {totalLines - MAX_RENDERED_LINES_PER_FILE} 行
            </button>
          ) : null}
        </div>
      )}
    </div>
  )
}

type StructuredDiffViewerProps = {
  diffText: string | null | undefined
  emptyText?: string
  maxContainerHeightClass?: string
}

/** Unified file-grouped Diff viewer shared by ApplyResultModal and SpotlightCommandModal. */
export function StructuredDiffViewer({
  diffText,
  emptyText = '当前暂无代码差异',
  maxContainerHeightClass = 'max-h-[340px]'
}: StructuredDiffViewerProps): React.JSX.Element {
  const files = useMemo(() => parseUnifiedDiff(diffText), [diffText])

  if (files.length === 0) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-white/[0.1] bg-[#0F0F11] px-4 py-7 text-xs text-[#71717A]">
        <FileCode2 size={14} aria-hidden />
        <span>{emptyText}</span>
      </div>
    )
  }

  return (
    <div
      data-testid="structured-diff-viewer"
      className={cn(
        'scrollbar-sleek flex flex-col gap-3 overflow-y-auto pr-0.5',
        maxContainerHeightClass
      )}
    >
      {files.map((file, idx) => (
        <DiffFileCard key={`${file.displayPath}_${idx}`} file={file} />
      ))}
    </div>
  )
}
