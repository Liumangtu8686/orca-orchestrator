import React, { useEffect, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  deriveSessionPhase,
  type SessionPhase,
  type SessionTurnRef
} from '../../../../../shared/workflow/session-model'
import {
  UNGROUPED_BLUEPRINT_GROUP_ID,
  type WorkflowBlueprint,
  type WorkflowBlueprintGroup,
  type WorkflowRunListItem,
  type WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import type { BlueprintAiPreview, BlueprintAutoSaveStatus } from '../store/orchestrator-types'
import type { BlueprintCanvasViewMode } from '../utils/blueprint-canvas-layout'
import { BlueprintAiAdjustPopover } from './BlueprintWorkspacePanels'
import { SessionTurnSwitcher } from './SessionTurnSwitcher'

function liveEntryLabel(item: WorkflowRunListItem): string {
  const phase = deriveSessionPhase(item)
  if (phase === 'WAITING_GATE') {
    return '待拍板 · 进入处理'
  }
  if (phase === 'WAITING_INPUT') {
    return '待补充 · 进入处理'
  }
  if (phase === 'BLOCKED') {
    return '已拦截 · 进入处理'
  }
  if (phase === 'FAILED') {
    return '已失败 · 进入处理'
  }
  return '有运行中实例 · 查看进度'
}

type BlueprintWorkspaceHeaderProps = {
  blueprint: WorkflowBlueprint
  groups: WorkflowBlueprintGroup[]
  viewMode: BlueprintCanvasViewMode
  isDraft: boolean
  isEmptyCanvas: boolean
  autoSaveStatus: BlueprintAutoSaveStatus
  liveRunItem: WorkflowRunListItem | null
  snapshot: WorkflowRunSnapshot | null
  isAiAdjusting: boolean
  activePreview: BlueprintAiPreview | null
  onRenameBlueprint: (name: string) => void
  onMoveGroup: (groupId: string) => void
  onEnterLiveRun: (runId: string) => void
  onBackToEdit: () => void
  onSelectTurn: (runId: string) => void
  sessionTurns: readonly SessionTurnRef[]
  sessionPhase: SessionPhase | null
  onPreviewAiAdjust: (prompt: string) => void
  onCancelAiPlan: () => void
  onDiscardPreview: () => void
  onApplyPreview: () => Promise<boolean>
  overlayDismissNonce: number
}

export function BlueprintWorkspaceHeader({
  blueprint,
  groups,
  viewMode,
  isDraft,
  isEmptyCanvas,
  autoSaveStatus,
  liveRunItem,
  snapshot,
  isAiAdjusting,
  activePreview,
  onRenameBlueprint,
  onMoveGroup,
  onEnterLiveRun,
  onBackToEdit,
  onSelectTurn,
  sessionTurns,
  sessionPhase,
  onPreviewAiAdjust,
  onCancelAiPlan,
  onDiscardPreview,
  onApplyPreview,
  overlayDismissNonce
}: BlueprintWorkspaceHeaderProps): React.JSX.Element {
  const [renamingTitle, setRenamingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [adjustPopoverOpen, setAdjustPopoverOpen] = useState(false)
  const [adjustPrompt, setAdjustPrompt] = useState('')

  useEffect(() => {
    if (overlayDismissNonce > 0) {
      setAdjustPopoverOpen(false)
    }
  }, [overlayDismissNonce])

  const currentGroupValue = groups.some((g) => g.groupId === blueprint.groupId)
    ? blueprint.groupId
    : UNGROUPED_BLUEPRINT_GROUP_ID

  const commitTitleRename = (): void => {
    const trimmed = titleDraft.trim()
    setRenamingTitle(false)
    if (trimmed && trimmed !== blueprint.name) {
      onRenameBlueprint(trimmed)
    }
  }

  return (
    <div className="relative flex h-11 shrink-0 items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0F0F11]/90 px-4">
      <div className="flex min-w-0 items-center gap-2.5">
        {renamingTitle && viewMode === 'edit' ? (
          <input
            type="text"
            autoFocus
            data-testid="blueprint-title-input"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={commitTitleRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !isImeOwnedKeyboardEvent(e)) {
                e.preventDefault()
                commitTitleRename()
              } else if (e.key === 'Escape') {
                setRenamingTitle(false)
              }
            }}
            className="h-7 w-56 rounded-md border border-[#10B981]/60 bg-[#0B0B0D] px-2 text-[13.5px] font-semibold text-[#F4F4F5] focus:outline-none"
          />
        ) : (
          <button
            type="button"
            disabled={viewMode !== 'edit'}
            data-testid="blueprint-title-display"
            title={viewMode === 'edit' ? '点击修改工作模式名称' : undefined}
            onClick={() => {
              if (viewMode !== 'edit') {
                return
              }
              setTitleDraft(blueprint.name)
              setRenamingTitle(true)
            }}
            className={cn(
              'max-w-[260px] truncate rounded px-1 py-0.5 text-left text-[13.5px] font-semibold text-[#F4F4F5]',
              viewMode === 'edit' && 'cursor-pointer hover:bg-white/[0.06]'
            )}
          >
            {blueprint.name}
          </button>
        )}

        {viewMode === 'edit' ? (
          <select
            aria-label="所属分组"
            data-testid="blueprint-group-select"
            value={currentGroupValue}
            onChange={(e) => onMoveGroup(e.target.value)}
            className="h-7 max-w-[140px] rounded-md border border-white/[0.08] bg-[#141416] px-2 text-[11.5px] text-[#A1A1AA] transition-colors hover:border-white/[0.16] hover:text-[#F4F4F5] focus:border-[#10B981]/60 focus:outline-none"
          >
            <option value={UNGROUPED_BLUEPRINT_GROUP_ID}>未分组</option>
            {groups.map((g) => (
              <option key={g.groupId} value={g.groupId}>
                {g.name}
              </option>
            ))}
          </select>
        ) : null}

        {viewMode === 'edit' && !isDraft && autoSaveStatus !== 'idle' ? (
          <span
            data-testid="blueprint-autosave-indicator"
            className="hidden text-[11px] text-[#71717A] md:inline"
          >
            {autoSaveStatus === 'saving'
              ? '保存中…'
              : autoSaveStatus === 'error'
                ? '保存失败'
                : '已自动保存'}
          </span>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {viewMode === 'edit' ? (
          <>
            {liveRunItem ? (
              <button
                type="button"
                data-testid="blueprint-live-run-entry"
                onClick={() => onEnterLiveRun(liveRunItem.runId)}
                className="inline-flex h-7 items-center gap-1.5 rounded-full border border-[#F59E0B]/40 bg-[#1C160D] px-3 text-[11px] font-medium text-[#FCD34D] transition-colors hover:bg-[#2A2011]"
              >
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    (liveRunItem.waitingGateCount ?? liveRunItem.waitingApprovalCount ?? 0) > 0
                      ? 'orca-orch-vital-warn'
                      : 'orca-orch-vital-running'
                  )}
                />
                <span>{liveEntryLabel(liveRunItem)}</span>
              </button>
            ) : null}

            {!isEmptyCanvas ? (
              <button
                type="button"
                data-testid="blueprint-ai-adjust-btn"
                aria-expanded={adjustPopoverOpen}
                onClick={() => setAdjustPopoverOpen((v) => !v)}
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors',
                  adjustPopoverOpen
                    ? 'border-[#10B981]/50 bg-[#14231E] text-[#34D399]'
                    : 'border-white/[0.1] bg-[#141416] text-[#D4D4D8] hover:bg-[#1C1C1F] hover:text-[#F4F4F5]'
                )}
              >
                <Sparkles size={12} aria-hidden />
                <span>AI 调整流程</span>
              </button>
            ) : null}
          </>
        ) : sessionPhase ? (
          <SessionTurnSwitcher
            turns={sessionTurns}
            selectedRunId={snapshot?.run.runId ?? ''}
            phase={sessionPhase}
            onSelectTurn={onSelectTurn}
            onBackToEdit={onBackToEdit}
          />
        ) : null}
      </div>

      {viewMode === 'edit' && adjustPopoverOpen && !isEmptyCanvas ? (
        <BlueprintAiAdjustPopover
          adjustPrompt={adjustPrompt}
          onChangePrompt={setAdjustPrompt}
          isAiAdjusting={isAiAdjusting}
          activePreview={activePreview}
          onSubmitAdjust={() => onPreviewAiAdjust(adjustPrompt)}
          onCancelAdjust={onCancelAiPlan}
          onDiscardPreview={onDiscardPreview}
          onApplyPreview={() => {
            void onApplyPreview().then((ok) => {
              if (ok) {
                setAdjustPrompt('')
                setAdjustPopoverOpen(false)
              }
            })
          }}
          onClose={() => setAdjustPopoverOpen(false)}
        />
      ) : null}
    </div>
  )
}
