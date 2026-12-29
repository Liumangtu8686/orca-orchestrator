import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  FolderInput,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2
} from 'lucide-react'
import { cn } from '@/lib/class-names'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  UNGROUPED_BLUEPRINT_GROUP_ID,
  type WorkflowBlueprint,
  type WorkflowBlueprintGroup
} from '../../../../../shared/workflow/workflow-types'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import { DRAFT_BLUEPRINT_ID } from '../utils/blueprint-distill'
import { BlueprintCreateGroupModal } from './BlueprintCreateModals'

type SidebarItemRowProps = {
  bp: WorkflowBlueprint
  active: boolean
  isDraft?: boolean
  groups: WorkflowBlueprintGroup[]
  onSelect: () => void
  onRename: (nextName: string) => Promise<boolean>
  onMoveGroup: (groupId: string) => Promise<boolean>
  onDelete: () => Promise<boolean>
}

function BlueprintSidebarRow({
  bp,
  active,
  isDraft = false,
  groups,
  onSelect,
  onRename,
  onMoveGroup,
  onDelete
}: SidebarItemRowProps): React.JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false)
  const [movingGroup, setMovingGroup] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [renameText, setRenameText] = useState(bp.name)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const onPointerDown = (e: MouseEvent): void => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
        setMovingGroup(false)
        setConfirmDelete(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [menuOpen])

  const commitRename = (): void => {
    const trimmed = renameText.trim()
    setRenaming(false)
    if (trimmed && trimmed !== bp.name) {
      void onRename(trimmed)
    } else {
      setRenameText(bp.name)
    }
  }

  return (
    <div
      className={cn(
        'group relative flex items-center rounded-lg border-l-2 transition-colors',
        active
          ? 'border-[#10B981] bg-[#14231E]/80 text-[#F4F4F5]'
          : 'border-transparent text-[#A1A1AA] hover:bg-[#161619] hover:text-[#E4E4E7]'
      )}
    >
      {renaming ? (
        <div className="flex min-w-0 flex-1 items-center px-2 py-1.5">
          <input
            type="text"
            autoFocus
            data-testid={`blueprint-rename-input-${bp.blueprintId}`}
            value={renameText}
            onChange={(e) => setRenameText(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !isImeOwnedKeyboardEvent(e)) {
                e.preventDefault()
                commitRename()
              } else if (e.key === 'Escape') {
                setRenaming(false)
                setRenameText(bp.name)
              }
            }}
            className="h-6 w-full rounded border border-[#10B981]/60 bg-[#0B0B0D] px-1.5 text-xs text-[#F4F4F5] focus:outline-none"
          />
        </div>
      ) : (
        <button
          type="button"
          data-testid={`blueprint-item-${bp.blueprintId}`}
          onClick={onSelect}
          className="flex min-w-0 flex-1 items-center gap-1.5 px-3 py-2 text-left"
        >
          <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{bp.name}</span>
          {isDraft ? (
            <span className="shrink-0 rounded bg-white/[0.08] px-1.5 py-0.2 text-[10px] text-[#A1A1AA]">
              草稿
            </span>
          ) : null}
        </button>
      )}

      {!renaming && !isDraft ? (
        <div ref={menuRef} className="relative mr-1 shrink-0">
          <button
            type="button"
            data-testid={`blueprint-item-menu-btn-${bp.blueprintId}`}
            aria-label="更多操作"
            title={bp.isBuiltin ? '重命名 / 改分组' : '重命名 / 改分组 / 删除'}
            onClick={(e) => {
              e.stopPropagation()
              setMenuOpen((v) => !v)
              setMovingGroup(false)
              setConfirmDelete(false)
            }}
            className={cn(
              'rounded p-1 text-[#71717A] transition-colors hover:bg-white/[0.08] hover:text-[#F4F4F5]',
              menuOpen
                ? 'inline-flex bg-white/[0.08] text-[#F4F4F5]'
                : 'hidden group-hover:inline-flex'
            )}
          >
            <MoreHorizontal size={12} aria-hidden />
          </button>

          {menuOpen ? (
            <div
              data-testid={`blueprint-item-menu-${bp.blueprintId}`}
              onClick={(e) => e.stopPropagation()}
              className="orca-orch-elevated absolute right-0 top-full z-40 mt-1 w-40 rounded-xl border border-white/[0.1] bg-[#141416] p-1 shadow-xl"
            >
              {movingGroup ? (
                <div className="flex flex-col gap-0.5">
                  <div className="px-2 py-1 text-[10px] font-medium text-[#71717A]">移动到分组</div>
                  <button
                    type="button"
                    data-testid={`blueprint-move-ungrouped-${bp.blueprintId}`}
                    onClick={() => {
                      setMenuOpen(false)
                      setMovingGroup(false)
                      void onMoveGroup(UNGROUPED_BLUEPRINT_GROUP_ID)
                    }}
                    className={cn(
                      'flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs hover:bg-[#1C1C1F]',
                      bp.groupId === UNGROUPED_BLUEPRINT_GROUP_ID
                        ? 'text-[#34D399]'
                        : 'text-[#D4D4D8]'
                    )}
                  >
                    <span className="truncate">未分组</span>
                  </button>
                  {groups.map((g) => (
                    <button
                      key={g.groupId}
                      type="button"
                      data-testid={`blueprint-move-group-${bp.blueprintId}-${g.groupId}`}
                      onClick={() => {
                        setMenuOpen(false)
                        setMovingGroup(false)
                        void onMoveGroup(g.groupId)
                      }}
                      className={cn(
                        'flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs hover:bg-[#1C1C1F]',
                        bp.groupId === g.groupId ? 'text-[#34D399]' : 'text-[#D4D4D8]'
                      )}
                    >
                      <span className="truncate">{g.name}</span>
                    </button>
                  ))}
                </div>
              ) : confirmDelete && !bp.isBuiltin ? (
                <div className="flex flex-col gap-1 p-1">
                  <div className="px-1 text-[11px] text-[#FCA5A5]">确定删除此工作模式？</div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="flex-1 rounded-md border border-white/[0.08] py-1 text-[11px] text-[#A1A1AA] hover:bg-white/[0.06]"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      data-testid={`blueprint-delete-confirm-${bp.blueprintId}`}
                      onClick={() => {
                        setMenuOpen(false)
                        setConfirmDelete(false)
                        void onDelete()
                      }}
                      className="flex-1 rounded-md bg-[#EF4444]/20 py-1 text-[11px] font-medium text-[#FCA5A5] hover:bg-[#EF4444]/30"
                    >
                      确认删除
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-0.5">
                  <button
                    type="button"
                    data-testid={`blueprint-menu-rename-${bp.blueprintId}`}
                    onClick={() => {
                      setMenuOpen(false)
                      setRenameText(bp.name)
                      setRenaming(true)
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[#D4D4D8] hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
                  >
                    <Pencil size={11} className="text-[#71717A]" aria-hidden />
                    <span>重命名</span>
                  </button>
                  <button
                    type="button"
                    data-testid={`blueprint-menu-move-${bp.blueprintId}`}
                    onClick={() => setMovingGroup(true)}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[#D4D4D8] hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
                  >
                    <FolderInput size={11} className="text-[#71717A]" aria-hidden />
                    <span>修改分组</span>
                  </button>
                  {!bp.isBuiltin ? (
                    <button
                      type="button"
                      data-testid={`blueprint-menu-delete-${bp.blueprintId}`}
                      onClick={() => setConfirmDelete(true)}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[#FCA5A5] hover:bg-[#EF4444]/15"
                    >
                      <Trash2 size={11} aria-hidden />
                      <span>删除</span>
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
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

  const [collapsedByGroup, setCollapsedByGroup] = useState<Record<string, boolean>>({})
  const [showGroupModal, setShowGroupModal] = useState(false)

  const groupIdSet = useMemo(() => new Set(groups.map((g) => g.groupId)), [groups])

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
                onMoveGroup={(gId) => moveBlueprintGroup(DRAFT_BLUEPRINT_ID, gId)}
                onDelete={() => deleteBlueprint(DRAFT_BLUEPRINT_ID)}
              />
            </div>
          ) : null}

          {ungroupedBlueprints.length > 0 ? (
            <div data-testid={`blueprint-group-${UNGROUPED_BLUEPRINT_GROUP_ID}`}>
              <div className="flex items-center justify-between rounded-md px-1.5 py-1">
                <button
                  type="button"
                  data-testid={`blueprint-group-toggle-${UNGROUPED_BLUEPRINT_GROUP_ID}`}
                  onClick={() => toggleGroup(UNGROUPED_BLUEPRINT_GROUP_ID)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                >
                  {collapsedByGroup[UNGROUPED_BLUEPRINT_GROUP_ID] ? (
                    <ChevronRight size={12} className="shrink-0 text-[#71717A]" aria-hidden />
                  ) : (
                    <ChevronDown size={12} className="shrink-0 text-[#71717A]" aria-hidden />
                  )}
                  <span className="truncate text-[12px] font-medium text-[#A1A1AA]">未分组</span>
                  <span className="shrink-0 text-[11px] text-[#71717A]">
                    ({ungroupedBlueprints.length})
                  </span>
                </button>
              </div>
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
                      onMoveGroup={(gId) => moveBlueprintGroup(bp.blueprintId, gId)}
                      onDelete={() => deleteBlueprint(bp.blueprintId)}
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
                <div className="group flex items-center justify-between rounded-md px-1.5 py-1 hover:bg-white/[0.04]">
                  <button
                    type="button"
                    data-testid={`blueprint-group-toggle-${group.groupId}`}
                    onClick={() => toggleGroup(group.groupId)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    {isCollapsed ? (
                      <ChevronRight size={12} className="shrink-0 text-[#71717A]" aria-hidden />
                    ) : (
                      <ChevronDown size={12} className="shrink-0 text-[#71717A]" aria-hidden />
                    )}
                    <span className="truncate text-[12px] font-medium text-[#D4D4D8]">
                      {group.name}
                    </span>
                    <span className="shrink-0 text-[11px] text-[#71717A]">({items.length})</span>
                  </button>

                  {items.length === 0 && !group.isBuiltin ? (
                    <button
                      type="button"
                      aria-label="删除空分组"
                      title="删除空分组"
                      onClick={() => void deleteBlueprintGroup(group.groupId)}
                      className="hidden rounded p-0.5 text-[#71717A] hover:bg-white/[0.08] hover:text-[#FCA5A5] group-hover:inline-flex"
                    >
                      <Trash2 size={11} aria-hidden />
                    </button>
                  ) : null}
                </div>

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
                        onMoveGroup={(gId) => moveBlueprintGroup(bp.blueprintId, gId)}
                        onDelete={() => deleteBlueprint(bp.blueprintId)}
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
        />
      ) : null}
    </aside>
  )
}
