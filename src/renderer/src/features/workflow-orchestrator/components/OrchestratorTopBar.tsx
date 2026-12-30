import React from 'react'
import { ArrowLeft, Columns2, History, Layers } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import type { WorkbenchMode } from '../store/orchestrator-types'
import { aggregateSessions } from '../../../../../shared/workflow/session-model'
import { DRAFT_BLUEPRINT_ID } from '../utils/blueprint-distill'

export function OrchestratorTopBar(): React.JSX.Element {
  const workbenchMode = useWorkflowOrchestratorStore((s) => s.workbenchMode)
  const setWorkbenchMode = useWorkflowOrchestratorStore((s) => s.setWorkbenchMode)
  const selectedBlueprintId = useWorkflowOrchestratorStore((s) => s.selectedBlueprintId)
  const blueprintRunCount = useWorkflowOrchestratorStore((s) =>
    s.selectedBlueprintId
      ? aggregateSessions(s.blueprintRunsByBlueprintId[s.selectedBlueprintId] ?? []).length
      : 0
  )
  const historyOpen = useWorkflowOrchestratorStore((s) => s.blueprintRunHistoryOpen)
  const setHistoryOpen = useWorkflowOrchestratorStore((s) => s.setBlueprintRunHistoryOpen)
  const splitView = useWorkflowOrchestratorStore((s) => s.splitView)
  const setSplitView = useWorkflowOrchestratorStore((s) => s.setSplitView)
  const setConsoleOpen = useWorkflowOrchestratorStore((s) => s.setConsoleOpen)

  const switchMode = (nextMode: WorkbenchMode): void => {
    if (nextMode === workbenchMode) {
      return
    }
    setWorkbenchMode(nextMode)
  }

  const isMacPlatform =
    typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent)

  return (
    <header
      className={cn(
        'grid h-11 shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b border-white/[0.08] bg-[#0A0A0B] pl-3.5',
        'pr-[max(142px,var(--window-controls-width,142px))] [-webkit-app-region:no-drag]'
      )}
    >
      {/* Left: OS window-controls safe-area + Unified Back to Classic Orca + Brand Title + Drag Spacer */}
      <div className="flex h-full min-w-0 items-center gap-2.5">
        <div className="flex min-w-0 shrink-0 items-center gap-2.5 [-webkit-app-region:no-drag]">
          {isMacPlatform ? (
            <div className="titlebar-traffic-light-pad" aria-hidden />
          ) : (
            <div className="window-controls-leading-spacer" aria-hidden />
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-testid="orchestrator-back-btn"
                aria-label="返回经典 Orca"
                onClick={() => setConsoleOpen(false)}
                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#141416] px-2.5 text-xs font-medium text-[#D4D4D8] transition-colors hover:bg-[#232327] hover:text-[#F4F4F5] [-webkit-app-region:no-drag]"
              >
                <ArrowLeft size={13} aria-hidden />
                <span>返回 Orca</span>
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              返回经典 Orca (Ctrl+Alt+Shift+O)
            </TooltipContent>
          </Tooltip>
          <span className="h-3.5 w-px shrink-0 bg-white/[0.1]" aria-hidden />
          <div className="flex min-w-0 items-center gap-1.5">
            <Layers size={14} className="shrink-0 text-[#10B981]" aria-hidden />
            <span className="truncate text-[13px] font-medium tracking-tight text-[#F4F4F5]">
              Orca 编排台
            </span>
          </div>
        </div>
        <div
          data-testid="orchestrator-topbar-drag-left"
          className="h-full min-w-3 flex-1 [-webkit-app-region:drag]"
          aria-hidden
        />
      </div>

      {/* Center: Solo Chat | Orchestration Segmented Control (no transform, no drag ancestor) */}
      <div
        className="flex shrink-0 items-center rounded-lg border border-white/[0.08] bg-[#141416] p-0.5 [-webkit-app-region:no-drag]"
        role="tablist"
        aria-label="工作模式切换"
      >
        <button
          type="button"
          role="tab"
          aria-selected={workbenchMode === 'solo'}
          data-testid="mode-switch-single-chat"
          onClick={() => switchMode('solo')}
          className={cn(
            'rounded-md px-3.5 py-1 text-xs font-medium transition-colors [-webkit-app-region:no-drag]',
            workbenchMode === 'solo'
              ? 'bg-[#232327] text-[#F4F4F5] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
              : 'text-[#71717A] hover:text-[#D4D4D8]'
          )}
        >
          单聊
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={workbenchMode === 'orchestrate'}
          data-testid="mode-switch-dag-workflow"
          onClick={() => switchMode('orchestrate')}
          className={cn(
            'rounded-md px-3.5 py-1 text-xs font-medium transition-colors [-webkit-app-region:no-drag]',
            workbenchMode === 'orchestrate'
              ? 'bg-[#232327] text-[#F4F4F5] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
              : 'text-[#71717A] hover:text-[#D4D4D8]'
          )}
        >
          编排
        </button>
      </div>

      {/* Right: Drag Spacer + Blueprint Run History (orchestrate) + Split View (solo) */}
      <div className="flex h-full min-w-0 items-center justify-end gap-1.5">
        <div
          data-testid="orchestrator-topbar-drag-right"
          className="h-full min-w-3 flex-1 [-webkit-app-region:drag]"
          aria-hidden
        />
        <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
          {workbenchMode === 'orchestrate' &&
          selectedBlueprintId &&
          selectedBlueprintId !== DRAFT_BLUEPRINT_ID ? (
            <button
              type="button"
              data-testid="blueprint-history-toggle"
              aria-pressed={historyOpen}
              onClick={() => setHistoryOpen(!historyOpen)}
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors [-webkit-app-region:no-drag]',
                historyOpen
                  ? 'border-white/[0.18] bg-[#232327] text-[#F4F4F5]'
                  : 'border-white/[0.08] bg-[#141416] text-[#D4D4D8] hover:bg-[#232327] hover:text-[#F4F4F5]'
              )}
            >
              <History size={12} aria-hidden />
              <span>运行记录 ({blueprintRunCount})</span>
            </button>
          ) : null}

          {workbenchMode === 'solo' ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  data-testid="split-view-toggle"
                  aria-pressed={splitView}
                  aria-label="双窗分屏"
                  onClick={() => setSplitView(!splitView)}
                  className={cn(
                    'inline-flex h-7 w-7 items-center justify-center rounded-md border transition-colors [-webkit-app-region:no-drag]',
                    splitView
                      ? 'border-white/[0.16] bg-[#232327] text-[#F4F4F5]'
                      : 'border-white/[0.08] bg-[#141416] text-[#A1A1AA] hover:bg-[#232327] hover:text-[#F4F4F5]'
                  )}
                >
                  <Columns2 size={14} aria-hidden />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>
                {splitView ? '关闭双窗分屏' : '双窗分屏'}
              </TooltipContent>
            </Tooltip>
          ) : null}
        </div>
      </div>
    </header>
  )
}
