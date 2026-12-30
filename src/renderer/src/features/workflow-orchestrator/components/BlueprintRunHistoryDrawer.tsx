import React from 'react'
import { History, RotateCcw, X } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { WorkflowRunListItem } from '../../../../../shared/workflow/workflow-types'
import { formatRelativeTime, runStateDotClass } from './status-helpers'

type BlueprintRunHistoryDrawerProps = {
  blueprintName: string
  runs: WorkflowRunListItem[]
  activeRunId: string | null
  onSelectRun: (runId: string | null) => void
  onClose: () => void
}

function runStateLabelZh(state: WorkflowRunListItem['state']): string {
  switch (state) {
    case 'Running':
      return '执行中'
    case 'Blocked':
    case 'WaitingUserReply':
      return '待人工确认'
    case 'Paused':
      return '已暂停'
    case 'Completed':
      return '已完成'
    case 'Failed':
      return '失败'
    case 'Cancelled':
      return '已终止'
    default:
      return '已创建'
  }
}

export function BlueprintRunHistoryDrawer({
  blueprintName,
  runs,
  activeRunId,
  onSelectRun,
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

          {runs.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#71717A]">
              该工作模式暂无过往运行记录
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {runs.map((item) => {
                const isActive = item.runId === activeRunId
                return (
                  <button
                    key={item.runId}
                    type="button"
                    data-testid={`blueprint-history-item-${item.runId}`}
                    onClick={() => onSelectRun(item.runId)}
                    className={cn(
                      'flex flex-col gap-1 rounded-xl border p-3 text-left transition-colors',
                      isActive
                        ? 'border-[#10B981]/50 bg-[#14231E]/60'
                        : 'border-white/[0.08] bg-[#141416] hover:border-white/[0.14] hover:bg-[#1A1A1E]'
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={cn(
                            'h-1.5 w-1.5 shrink-0 rounded-full',
                            runStateDotClass(item.state, item.needsAttention)
                          )}
                        />
                        <span className="truncate text-xs font-medium text-[#F4F4F5]">
                          {item.title}
                        </span>
                      </div>
                      <span className="shrink-0 text-[10px] text-[#71717A]">
                        {formatRelativeTime(item.updatedAt)}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 text-[11px] text-[#A1A1AA]">
                      <span>{runStateLabelZh(item.state)}</span>
                      <span>·</span>
                      <span>
                        已完成 {item.doneNodeCount}/{item.nodeCount} 节点
                      </span>
                      {(item.waitingGateCount ?? 0) > 0 ? (
                        <span className="rounded bg-[#F59E0B]/15 px-1.5 py-0.5 text-[10px] text-[#FCD34D]">
                          待拍板
                        </span>
                      ) : null}
                    </div>

                    {item.summaryPreview ? (
                      <div className="line-clamp-2 text-[11px] text-[#71717A]">
                        {item.summaryPreview}
                      </div>
                    ) : null}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
