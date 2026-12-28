import React from 'react'
import { cn } from '@/lib/class-names'
import type {
  CliRadarEntry,
  OrchestrationMode,
  WorkflowCliId,
  WorkflowEffort,
  WorkspacePolicy
} from '../../../../../shared/workflow/workflow-types'
import type { DraftAttachment, PaneId } from '../store/orchestrator-types'
import type { ResolvedWorkspaceBinding } from '../utils/workspace-probe'
import { ComposerCapsule } from './ComposerCapsule'
import { ModelEffortPopover } from './ModelEffortPopover'

export function OrchestrationModeToggle({
  paneId,
  mode,
  onChange
}: {
  paneId: PaneId
  mode: OrchestrationMode
  onChange: (next: OrchestrationMode) => void
}): React.JSX.Element {
  return (
    <div
      data-testid={`orchestration-mode-toggle-${paneId}`}
      className="inline-flex items-center rounded-lg border border-white/[0.08] bg-[#0F0F11] p-0.5 text-[11px]"
      role="tablist"
      aria-label="推进方式切换"
    >
      <button
        type="button"
        role="tab"
        aria-selected={mode === 'autonomous'}
        data-testid={`orch-mode-autonomous-${paneId}`}
        onClick={() => onChange('autonomous')}
        className={cn(
          'rounded-md px-2.5 py-0.5 font-medium transition-colors',
          mode === 'autonomous'
            ? 'bg-[#232327] text-[#F4F4F5]'
            : 'text-[#71717A] hover:text-[#D4D4D8]'
        )}
      >
        全自动
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={mode === 'plan'}
        data-testid={`orch-mode-plan-${paneId}`}
        onClick={() => onChange('plan')}
        className={cn(
          'rounded-md px-2.5 py-0.5 font-medium transition-colors',
          mode === 'plan' ? 'bg-[#232327] text-[#F4F4F5]' : 'text-[#71717A] hover:text-[#D4D4D8]'
        )}
      >
        先出方案
      </button>
    </div>
  )
}

type AutonomousDraftStageProps = {
  paneId: PaneId
  value: string
  onChange: (val: string) => void
  onSubmit: () => void
  submitting: boolean
  modeToggleSlot: React.ReactNode
  clis: CliRadarEntry[]
  clisLoading: boolean
  onRefreshClis: () => void
  coordinatorCliId: WorkflowCliId
  coordinatorModel: string | null
  coordinatorEffort: WorkflowEffort
  onCoordinatorChange: (next: {
    cliId: WorkflowCliId
    model: string | null
    effort: WorkflowEffort
  }) => void
  workspacePolicy: WorkspacePolicy
  workspaceLabel: string
  repoPath: string
  onWorkspaceChange: (binding: ResolvedWorkspaceBinding) => void
  attachments: DraftAttachment[]
  onAddAttachments: (items: DraftAttachment[]) => void
  onRemoveAttachment: (sourcePath: string) => void
}

export function AutonomousDraftStage({
  paneId,
  value,
  onChange,
  onSubmit,
  submitting,
  modeToggleSlot,
  clis,
  clisLoading,
  onRefreshClis,
  coordinatorCliId,
  coordinatorModel,
  coordinatorEffort,
  onCoordinatorChange,
  workspacePolicy,
  workspaceLabel,
  repoPath,
  onWorkspaceChange,
  attachments,
  onAddAttachments,
  onRemoveAttachment
}: AutonomousDraftStageProps): React.JSX.Element {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0A0A0B]">
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
        <div className="text-base font-medium tracking-tight text-[#F4F4F5]">全自动推进</div>
        <div className="mt-1.5 max-w-md text-xs text-[#71717A]">
          描述目标后自动拆解执行并验证；遇到关键决策会暂停等你确认
        </div>
      </div>
      <ComposerCapsule
        mode="dag_workflow"
        testIdPrefix={`dag-dispatch-${paneId}`}
        value={value}
        onChange={onChange}
        onSubmit={onSubmit}
        submitting={submitting}
        headerRightSlot={modeToggleSlot}
        autonomousModelSlot={
          <ModelEffortPopover
            placement="up"
            align="left"
            onlineOnly
            prefixLabel="主控"
            triggerTestId={`autonomous-model-trigger-${paneId}`}
            triggerClassName="h-7 border-white/[0.08] bg-[#1C1C1F] text-[#D4D4D8] hover:bg-[#232327]"
            clis={clis}
            clisLoading={clisLoading}
            onRefreshClis={onRefreshClis}
            cliId={coordinatorCliId}
            model={coordinatorModel}
            effort={coordinatorEffort}
            onChange={onCoordinatorChange}
          />
        }
        placeholder="描述你想完成的目标，全自动推进将按步骤拆解并交付…"
        submitLabel="开始推进"
        submitKind="start_dag"
        workspacePolicy={workspacePolicy}
        workspaceLabel={workspaceLabel}
        repoPath={repoPath}
        onWorkspaceChange={onWorkspaceChange}
        attachments={attachments}
        onAddAttachments={onAddAttachments}
        onRemoveAttachment={onRemoveAttachment}
      />
    </div>
  )
}
