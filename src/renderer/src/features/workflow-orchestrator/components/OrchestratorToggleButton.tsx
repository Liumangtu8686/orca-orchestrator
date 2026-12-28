import React from 'react'
import { Workflow } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'

export function OrchestratorToggleButton(): React.JSX.Element {
  const open = useWorkflowOrchestratorStore((s) => s.consoleOpen)
  const toggleConsoleOpen = useWorkflowOrchestratorStore((s) => s.toggleConsoleOpen)

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={toggleConsoleOpen}
          aria-pressed={open}
          aria-label="切换多模型编排工作台"
          data-testid="orchestrator-console-toggle"
          className={cn(
            'titlebar-icon-button inline-flex h-6 items-center gap-1 rounded-md px-2 text-2xs font-medium transition-colors',
            open
              ? 'bg-accent text-accent-foreground'
              : 'text-muted-foreground hover:bg-accent/70 hover:text-foreground'
          )}
        >
          <Workflow size={13} aria-hidden />
          <span>编排台</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {open ? '返回 Orca 原生工作区' : '打开多模型编排工作台 (Ctrl+Alt+Shift+O)'}
      </TooltipContent>
    </Tooltip>
  )
}
