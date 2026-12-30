import React from 'react'
import { History, RotateCcw, X } from 'lucide-react'
import type { WorkflowRunListItem } from '../../../../../shared/workflow/workflow-types'
import { SessionHistoryList } from './SessionHistoryList'

type BlueprintRunHistoryDrawerProps = {
  blueprintName: string
  runs: WorkflowRunListItem[]
  activeRunId: string | null
  onSelectRun: (runId: string | null) => void
  onDeleteRun: (runId: string) => void
  onClose: () => void
}

export function BlueprintRunHistoryDrawer({
  blueprintName,
  runs,
  activeRunId,
  onSelectRun,
  onDeleteRun,
  onClose
}: BlueprintRunHistoryDrawerProps): React.JSX.Element {
  return (
    <div
      data-testid="blueprint-history-backdrop"
      className="fixed inset-x-0 top-11 bottom-0 z-40 flex justify-end bg-black/45"
      onClick={onClose}
    >
      <div
        data-testid="blueprint-history-drawer"
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-[340px] max-w-[92vw] flex-col border-l border-white/[0.1] bg-[#111114] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <History size={14} className="shrink-0 text-[#A1A1AA]" aria-hidden />
            <div className="min-w-0">
              <div className="truncate text-xs font-medium text-[#F4F4F5]">运行记录</div>
              <div className="truncate text-[11px] text-[#71717A]">{blueprintName}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭运行记录"
            className="rounded p-1 text-[#71717A] hover:bg-white/[0.08] hover:text-[#F4F4F5]"
          >
            <X size={14} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-3 scrollbar-sleek">
          {activeRunId ? (
            <button
              type="button"
              data-testid="blueprint-history-clear-active"
              onClick={() => onSelectRun(null)}
              className="mb-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#141416] px-3 py-1.5 text-xs text-[#A1A1AA] hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
            >
              <RotateCcw size={12} aria-hidden />
              <span>返回编排视图</span>
            </button>
          ) : null}

          <SessionHistoryList
            runs={runs}
            activeRunId={activeRunId}
            onSelectRun={onSelectRun}
            onDeleteRun={onDeleteRun}
          />
        </div>
      </div>
    </div>
  )
}
