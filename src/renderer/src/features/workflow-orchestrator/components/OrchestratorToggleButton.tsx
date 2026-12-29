import React from 'react'
import { Workflow } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'

export function OrchestratorToggleButton(): React.JSX.Element | null {
  const open = useWorkflowOrchestratorStore((s) => s.consoleOpen)
  const toggleConsoleOpen = useWorkflowOrchestratorStore((s) => s.toggleConsoleOpen)

  // Unmount the classic titlebar toggle while orchestrator takeover is open so it never sits
  // occluded underneath OrchestratorTopBar; OrchestratorTopBar renders the unified back button.
  if (open) {
    return null
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={toggleConsoleOpen}
          aria-pressed={false}
          aria-label="打开多模型编排工作台"
          data-testid="orchestrator-console-toggle"
          className={cn(
            'titlebar-icon-button inline-flex h-6 items-center gap-1 rounded-md px-2 text-2xs font-medium transition-colors',
            'text-muted-foreground hover:bg-accent/70 hover:text-foreground'
          )}
        >
          <Workflow size={13} aria-hidden />
          <span>编排台</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        打开多模型编排工作台 (Ctrl+Alt+Shift+O)
      </TooltipContent>
    </Tooltip>
  )
}
