import React, { useEffect, useState } from 'react'
import {
  Check,
  ClipboardList,
  Copy,
  ExternalLink,
  FileText,
  Pin,
  PinOff,
  Trash2,
  X
} from 'lucide-react'
import { cn } from '@/lib/class-names'
import type {
  RunBoardEntry,
  RunBoardEntryKind
} from '../../../../../shared/workflow/workflow-types'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import { formatRelativeTime } from './status-helpers'

function kindBadgeLabel(kind: RunBoardEntryKind): string {
  switch (kind) {
    case 'contract':
      return '约定'
    case 'decision':
      return '决策'
    case 'risk':
      return '风险'
    case 'artifact':
      return '产物'
    case 'note':
      return '记录'
  }
}

async function openPathWithSystem(filePath: string): Promise<void> {
  const shellApi = window.api?.shell
  if (!shellApi) {
    return
  }
  try {
    if (shellApi.openInFileManager) {
      await shellApi.openInFileManager(filePath, 'local')
      return
    }
    await shellApi.openPath(filePath, 'local')
  } catch {
    // Ignore OS open errors on missing paths
  }
}

function BoardNoteRow({
  entry,
  onTogglePin,
  onDelete
}: {
  entry: RunBoardEntry
  onTogglePin: () => void
  onDelete: () => void
}): React.JSX.Element {
  return (
    <div
      data-testid={`board-entry-${entry.id}`}
      className={cn(
        'group flex flex-col gap-1.5 rounded-xl border px-3 py-2.5 text-xs',
        entry.pinned ? 'border-white/[0.16] bg-[#19191C]' : 'border-white/[0.07] bg-[#141416]'
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={cn(
              'rounded px-1.5 py-0.5 text-[10px] font-medium',
              entry.kind === 'risk'
                ? 'bg-[#F59E0B]/15 text-[#FCD34D]'
                : entry.kind === 'contract'
                  ? 'bg-white/[0.1] text-[#F4F4F5]'
                  : 'bg-white/[0.06] text-[#A1A1AA]'
            )}
          >
            {kindBadgeLabel(entry.kind)}
          </span>
          <span className="truncate text-[11px] font-medium text-[#D4D4D8]">
            {entry.authorLabel}
          </span>
          <span className="shrink-0 text-[10.5px] text-[#71717A]">
            {formatRelativeTime(entry.createdAt)}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100">
          <button
            type="button"
            onClick={onTogglePin}
            title={entry.pinned ? '取消置顶' : '置顶（跨轮次继承）'}
            className={cn(
              'rounded p-1 hover:bg-[#232327]',
              entry.pinned ? 'text-[#F4F4F5]' : 'text-[#71717A] hover:text-[#F4F4F5]'
            )}
          >
            {entry.pinned ? <PinOff size={12} /> : <Pin size={12} />}
          </button>
          <button
            type="button"
            onClick={onDelete}
            title="删除条目"
            className="rounded p-1 text-[#71717A] hover:bg-[#EF4444]/15 hover:text-[#FCA5A5]"
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>
      <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-[#D4D4D8]">
        {entry.content}
      </p>
    </div>
  )
}

function BoardArtifactRow({
  art,
  copied,
  onCopyPath
}: {
  art: RunBoardEntry
  copied: boolean
  onCopyPath: (path: string) => void
}): React.JSX.Element {
  return (
    <div
      data-testid={`board-artifact-${art.id}`}
      className="flex flex-col gap-1.5 rounded-xl border border-white/[0.07] bg-[#141416] px-3 py-2.5 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <FileText size={12} className="shrink-0 text-[#71717A]" aria-hidden />
          <span className="truncate font-medium text-[#F4F4F5]">{art.authorLabel}</span>
        </div>
        {art.artifactMime ? (
          <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-[#71717A]">
            {art.artifactMime}
          </span>
        ) : null}
      </div>
      <div className="text-[12px] text-[#D4D4D8]">{art.content}</div>
      {art.artifactPath ? (
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <span
            className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-[#71717A]"
            title={art.artifactPath}
          >
            {art.artifactPath}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => onCopyPath(art.artifactPath!)}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-[#A1A1AA] hover:bg-[#232327] hover:text-[#F4F4F5]"
            >
              {copied ? <Check size={11} /> : <Copy size={11} />}
              <span>{copied ? '已复制' : '复制'}</span>
            </button>
            <button
              type="button"
              onClick={() => void openPathWithSystem(art.artifactPath!)}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-[#A1A1AA] hover:bg-[#232327] hover:text-[#F4F4F5]"
            >
              <ExternalLink size={11} />
              <span>打开</span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** Read-only right-side Run Notes & Artifacts drawer, positioned below top bar to avoid OS window controls. */
export function RunBoardDrawer(): React.JSX.Element | null {
  const runId = useWorkflowOrchestratorStore((s) => s.boardDrawerRunId)
  const board = useWorkflowOrchestratorStore((s) =>
    runId ? (s.boardByRunId[runId] ?? null) : null
  )
  const closeBoardDrawer = useWorkflowOrchestratorStore((s) => s.closeBoardDrawer)
  const updateBoardEntry = useWorkflowOrchestratorStore((s) => s.updateBoardEntry)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  useEffect(() => {
    if (!runId) {
      return
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault()
        closeBoardDrawer()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [runId, closeBoardDrawer])

  if (!runId) {
    return null
  }

  const entries = board?.entries ?? []
  const noteEntries = entries.filter((e) => e.kind !== 'artifact')
  const artifactEntries = entries.filter((e) => e.kind === 'artifact')

  const copyText = (key: string, value: string): void => {
    void navigator.clipboard?.writeText(value)
    setCopiedKey(key)
    setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1400)
  }

  return (
    <div
      data-testid="run-board-backdrop"
      className="fixed inset-x-0 top-11 bottom-0 z-40 flex justify-end bg-black/45 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          closeBoardDrawer()
        }
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        data-testid="run-board-drawer"
        className="flex h-full w-[400px] max-w-[92vw] flex-col border-l border-white/[0.08] bg-[#0F0F11] shadow-2xl"
      >
        <div className="flex flex-col gap-1 border-b border-white/[0.08] px-4 py-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#F4F4F5]">
              <ClipboardList size={14} className="text-[#A1A1AA]" aria-hidden />
              <span>纪要与产物</span>
              {entries.length > 0 ? (
                <span className="rounded bg-white/[0.07] px-1.5 py-0.5 font-mono text-[10.5px] text-[#A1A1AA]">
                  {entries.length}
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-1">
              {board?.boardPath ? (
                <button
                  type="button"
                  data-testid="board-copy-md-path"
                  onClick={() => copyText('board_md', board.boardPath)}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[#A1A1AA] hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
                  title={board.boardPath}
                >
                  {copiedKey === 'board_md' ? <Check size={11} /> : <Copy size={11} />}
                  <span>{copiedKey === 'board_md' ? '已复制' : 'board.md'}</span>
                </button>
              ) : null}
              <button
                type="button"
                data-testid="board-close-btn"
                onClick={closeBoardDrawer}
                className="rounded-md p-1 text-[#A1A1AA] hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
                aria-label="关闭纪要与产物"
              >
                <X size={14} />
              </button>
            </div>
          </div>
          <p className="text-[11px] leading-snug text-[#71717A]">
            AI 自动沉淀的结论与落盘文件，供后续节点与下一轮共享
          </p>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4 scrollbar-sleek">
          {noteEntries.length > 0 ? (
            <section className="flex flex-col gap-2.5">
              <div className="text-[11px] font-medium text-[#A1A1AA]">
                沉淀纪要 ({noteEntries.length})
              </div>
              <div className="flex flex-col gap-2">
                {noteEntries.map((entry) => (
                  <BoardNoteRow
                    key={entry.id}
                    entry={entry}
                    onTogglePin={() =>
                      void updateBoardEntry({ runId, entryId: entry.id, pinned: !entry.pinned })
                    }
                    onDelete={() =>
                      void updateBoardEntry({ runId, entryId: entry.id, delete: true })
                    }
                  />
                ))}
              </div>
            </section>
          ) : null}

          {artifactEntries.length > 0 ? (
            <section className="flex flex-col gap-2.5">
              <div className="text-[11px] font-medium text-[#A1A1AA]">
                落盘产物 ({artifactEntries.length})
              </div>
              <div className="flex flex-col gap-2">
                {artifactEntries.map((art) => (
                  <BoardArtifactRow
                    key={art.id}
                    art={art}
                    copied={copiedKey === art.id}
                    onCopyPath={(p) => copyText(art.id, p)}
                  />
                ))}
              </div>
            </section>
          ) : null}

          {entries.length === 0 ? (
            <p className="rounded-xl border border-dashed border-white/[0.08] px-3 py-6 text-center text-xs text-[#71717A]">
              暂无纪要与产物
            </p>
          ) : null}
        </div>
      </aside>
    </div>
  )
}
