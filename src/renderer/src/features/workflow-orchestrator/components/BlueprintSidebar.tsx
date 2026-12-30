import React, { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, FolderPlus, Plus, Trash2 } from 'lucide-react'
import { cn } from '@/lib/class-names'
import {
  UNGROUPED_BLUEPRINT_GROUP_ID,
  type WorkflowBlueprint
} from '../../../../../shared/workflow/workflow-types'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import { DRAFT_BLUEPRINT_ID } from '../utils/blueprint-distill'
import { BlueprintCreateGroupModal } from './BlueprintCreateModals'
import { BlueprintSidebarRow, readBlueprintDrag } from './BlueprintSidebarRow'

function GroupDropHeader({
  groupId,
  title,
  count,
  collapsed,
  onToggle,
  onDropBlueprint,
  trailing
}: {
  groupId: string
  title: string
  count: number
  collapsed: boolean
  onToggle: () => void
  onDropBlueprint: (blueprintId: string) => void
  trailing?: React.ReactNode
}): React.JSX.Element {
  const [over, setOver] = useState(false)
  return (
    <div
      data-testid={`blueprint-group-drop-${groupId}`}
      onDragOver={(event) => {
        event.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault()
        setOver(false)
        const blueprintId = readBlueprintDrag(event.dataTransfer)
        if (blueprintId) {
          onDropBlueprint(blueprintId)
        }
      }}
      className={cn(
        'group flex items-center justify-between rounded-md px-1.5 py-1',
        over ? 'bg-[#14231E]' : 'hover:bg-white/[0.04]'
      )}
    >
      <button
        type="button"
        data-testid={`blueprint-group-toggle-${groupId}`}
        onClick={onToggle}
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
      >
        {collapsed ? (
          <ChevronRight size={12} className="shrink-0 text-[#71717A]" aria-hidden />
        ) : (
          <ChevronDown size={12} className="shrink-0 text-[#71717A]" aria-hidden />
        )}
        <span className="truncate text-[12px] font-medium text-[#D4D4D8]">{title}</span>
        <span className="shrink-0 text-[11px] text-[#71717A]">({count})</span>
      </button>
      {trailing}
    </div>
  )
}

/** Orchestration Left Sidebar: zero-friction create, optional groups + ungrouped section, and item menu. */
export function BlueprintSidebar(): React.JSX.Element {
  const groups = useWorkflowOrchestratorStore((s) => s.blueprintGroups)
  const blueprints = useWorkflowOrchestratorStore((s) => s.blueprints)
  const draftBlueprint = useWorkflowOrchestratorStore((s) => s.draftBlueprint)
  const loading = useWorkflowOrchestratorStore((s) => s.blueprintsLoading)
  const selectedBlueprintId = useWorkflowOrchestratorStore((s) => s.selectedBlueprintId)
  const selectBlueprint = useWorkflowOrchestratorStore((s) => s.selectBlueprint)
  const startNewBlueprintDraft = useWorkflowOrchestratorStore((s) => s.startNewBlueprintDraft)
  const createBlueprintGroup = useWorkflowOrchestratorStore((s) => s.createBlueprintGroup)
  const deleteBlueprintGroup = useWorkflowOrchestratorStore((s) => s.deleteBlueprintGroup)
  const renameBlueprint = useWorkflowOrchestratorStore((s) => s.renameBlueprint)
  const moveBlueprintGroup = useWorkflowOrchestratorStore((s) => s.moveBlueprintGroup)
  const deleteBlueprint = useWorkflowOrchestratorStore((s) => s.deleteBlueprint)
  const restoreBuiltinBlueprints = useWorkflowOrchestratorStore((s) => s.restoreBuiltinBlueprints)
  const builtinExamplesRemoved = useWorkflowOrchestratorStore((s) => s.builtinExamplesRemoved)

  const [collapsedByGroup, setCollapsedByGroup] = useState<Record<string, boolean>>({})
  const [showGroupModal, setShowGroupModal] = useState(false)
  const [draggingBlueprint, setDraggingBlueprint] = useState(false)

  const groupIdSet = useMemo(() => new Set(groups.map((group) => group.groupId)), [groups])

  const { blueprintsByGroup, ungroupedBlueprints } = useMemo(() => {
    const map = new Map<string, WorkflowBlueprint[]>()
    const ungrouped: WorkflowBlueprint[] = []
    for (const bp of blueprints) {
      if (bp.groupId === UNGROUPED_BLUEPRINT_GROUP_ID || !groupIdSet.has(bp.groupId)) {
        ungrouped.push(bp)
      } else {
        const list = map.get(bp.groupId) ?? []
        list.push(bp)
        map.set(bp.groupId, list)
      }
    }
    return { blueprintsByGroup: map, ungroupedBlueprints: ungrouped }
  }, [blueprints, groupIdSet])

  const toggleGroup = (groupId: string): void => {
    setCollapsedByGroup((prev) => ({ ...prev, [groupId]: !prev[groupId] }))
  }

  return (
    <aside
      data-testid="blueprint-sidebar"
      className="flex h-full w-[236px] shrink-0 flex-col border-r border-white/[0.08] bg-[#0F0F11]"
    >
      <div className="flex items-center justify-between gap-1.5 border-b border-white/[0.06] px-3 py-2.5">
        <span className="text-[11px] font-semibold tracking-wider text-[#A1A1AA]">工作模式</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="blueprint-add-group-btn"
            onClick={() => setShowGroupModal(true)}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-white/[0.08] bg-[#141416] px-2 text-[11px] text-[#D4D4D8] transition-colors hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
          >
            <FolderPlus size={11} aria-hidden />
            <span>分组</span>
          </button>
          <button
            type="button"
            data-testid="blueprint-add-mode-btn"
            onClick={() => startNewBlueprintDraft()}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-[#10B981]/30 bg-[#10B981]/10 px-2 text-[11px] font-medium text-[#34D399] transition-colors hover:bg-[#10B981]/20"
          >
            <Plus size={11} aria-hidden />
            <span>新建</span>
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2.5 scrollbar-sleek">
        {loading && groups.length === 0 && blueprints.length === 0 ? (
          <div className="px-2 py-6 text-center text-xs text-[#71717A]">加载工作模式中…</div>
        ) : null}
        {!loading && groups.length === 0 && blueprints.length === 0 && !draftBlueprint ? (
          <div className="px-2 py-6 text-center text-xs text-[#71717A]">
            点击上方「+ 新建」直接开始编排，分组可选
          </div>
        ) : null}

        <div className="flex flex-col gap-2">
          {draftBlueprint ? (
            <div data-testid="blueprint-draft-section" className="flex flex-col gap-0.5">
              <BlueprintSidebarRow
                bp={draftBlueprint}
                active={selectedBlueprintId === DRAFT_BLUEPRINT_ID}
                isDraft
                groups={groups}
                onSelect={() => void selectBlueprint(DRAFT_BLUEPRINT_ID)}
                onRename={(name) => renameBlueprint(DRAFT_BLUEPRINT_ID, name)}
                onMoveGroup={(groupId) => moveBlueprintGroup(DRAFT_BLUEPRINT_ID, groupId)}
                onDelete={() => deleteBlueprint(DRAFT_BLUEPRINT_ID)}
                onDragChange={setDraggingBlueprint}
              />
            </div>
          ) : null}

          {ungroupedBlueprints.length > 0 || draggingBlueprint ? (
            <div data-testid={`blueprint-group-${UNGROUPED_BLUEPRINT_GROUP_ID}`}>
              <GroupDropHeader
                groupId={UNGROUPED_BLUEPRINT_GROUP_ID}
                title="未分组"
                count={ungroupedBlueprints.length}
                collapsed={Boolean(collapsedByGroup[UNGROUPED_BLUEPRINT_GROUP_ID])}
                onToggle={() => toggleGroup(UNGROUPED_BLUEPRINT_GROUP_ID)}
                onDropBlueprint={(blueprintId) =>
                  void moveBlueprintGroup(blueprintId, UNGROUPED_BLUEPRINT_GROUP_ID)
                }
              />
              {!collapsedByGroup[UNGROUPED_BLUEPRINT_GROUP_ID] ? (
                <div className="mt-0.5 flex flex-col gap-0.5 pl-1">
                  {ungroupedBlueprints.map((bp) => (
                    <BlueprintSidebarRow
                      key={bp.blueprintId}
                      bp={bp}
                      active={bp.blueprintId === selectedBlueprintId}
                      groups={groups}
                      onSelect={() => void selectBlueprint(bp.blueprintId)}
                      onRename={(name) => renameBlueprint(bp.blueprintId, name)}
                      onMoveGroup={(groupId) => moveBlueprintGroup(bp.blueprintId, groupId)}
                      onDelete={() => deleteBlueprint(bp.blueprintId)}
                      onDragChange={setDraggingBlueprint}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {groups.map((group) => {
            const items = blueprintsByGroup.get(group.groupId) ?? []
            const isCollapsed = Boolean(collapsedByGroup[group.groupId])
            return (
              <div key={group.groupId} data-testid={`blueprint-group-${group.groupId}`}>
                <GroupDropHeader
                  groupId={group.groupId}
                  title={group.name}
                  count={items.length}
                  collapsed={isCollapsed}
                  onToggle={() => toggleGroup(group.groupId)}
                  onDropBlueprint={(blueprintId) =>
                    void moveBlueprintGroup(blueprintId, group.groupId)
                  }
                  trailing={
                    items.length === 0 ? (
                      <button
                        type="button"
                        aria-label="删除空分组"
                        title="删除空分组"
                        onClick={() => void deleteBlueprintGroup(group.groupId)}
                        className="hidden rounded p-0.5 text-[#71717A] hover:bg-white/[0.08] hover:text-[#FCA5A5] group-hover:inline-flex"
                      >
                        <Trash2 size={11} aria-hidden />
                      </button>
                    ) : null
                  }
                />
                {!isCollapsed ? (
                  <div className="mt-0.5 flex flex-col gap-0.5 pl-1">
                    {items.length === 0 ? (
                      <div className="px-5 py-1.5 text-[11px] text-[#52525B]">暂无工作模式</div>
                    ) : null}
                    {items.map((bp) => (
                      <BlueprintSidebarRow
                        key={bp.blueprintId}
                        bp={bp}
                        active={bp.blueprintId === selectedBlueprintId}
                        groups={groups}
                        onSelect={() => void selectBlueprint(bp.blueprintId)}
                        onRename={(name) => renameBlueprint(bp.blueprintId, name)}
                        onMoveGroup={(groupId) => moveBlueprintGroup(bp.blueprintId, groupId)}
                        onDelete={() => deleteBlueprint(bp.blueprintId)}
                        onDragChange={setDraggingBlueprint}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      </div>

      {showGroupModal ? (
        <BlueprintCreateGroupModal
          onClose={() => setShowGroupModal(false)}
          onSubmit={(name, desc) => createBlueprintGroup(name, desc)}
          onRestoreExamples={
            builtinExamplesRemoved
              ? () => {
                  void restoreBuiltinBlueprints()
                }
              : undefined
          }
        />
      ) : null}
    </aside>
  )
}
