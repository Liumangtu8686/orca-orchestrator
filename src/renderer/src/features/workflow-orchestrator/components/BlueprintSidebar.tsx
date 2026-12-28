import React, { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, FolderPlus, Plus, Trash2 } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import { buildStarterBlueprintDefinition } from '../utils/blueprint-distill'
import { BlueprintCreateGroupModal, BlueprintCreateModal } from './BlueprintCreateModals'

/** Orchestration Left Sidebar: exclusively displays user-customizable workflow mode groups tree. */
export function BlueprintSidebar(): React.JSX.Element {
  const groups = useWorkflowOrchestratorStore((s) => s.blueprintGroups)
  const blueprints = useWorkflowOrchestratorStore((s) => s.blueprints)
  const loading = useWorkflowOrchestratorStore((s) => s.blueprintsLoading)
  const selectedBlueprintId = useWorkflowOrchestratorStore((s) => s.selectedBlueprintId)
  const selectBlueprint = useWorkflowOrchestratorStore((s) => s.selectBlueprint)
  const createBlueprintGroup = useWorkflowOrchestratorStore((s) => s.createBlueprintGroup)
  const deleteBlueprintGroup = useWorkflowOrchestratorStore((s) => s.deleteBlueprintGroup)
  const createBlueprint = useWorkflowOrchestratorStore((s) => s.createBlueprint)
  const deleteBlueprint = useWorkflowOrchestratorStore((s) => s.deleteBlueprint)

  const [collapsedByGroup, setCollapsedByGroup] = useState<Record<string, boolean>>({})
  const [showGroupModal, setShowGroupModal] = useState(false)
  const [showBlueprintModal, setShowBlueprintModal] = useState(false)
  const [confirmDeleteBpId, setConfirmDeleteBpId] = useState<string | null>(null)

  const blueprintsByGroup = useMemo(() => {
    const map = new Map<string, typeof blueprints>()
    for (const bp of blueprints) {
      const list = map.get(bp.groupId) ?? []
      list.push(bp)
      map.set(bp.groupId, list)
    }
    return map
  }, [blueprints])

  const selectedBlueprint = blueprints.find((b) => b.blueprintId === selectedBlueprintId) ?? null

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
            disabled={groups.length === 0}
            onClick={() => setShowBlueprintModal(true)}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-white/[0.08] bg-[#141416] px-2 text-[11px] text-[#D4D4D8] transition-colors hover:bg-[#1C1C1F] hover:text-[#F4F4F5] disabled:opacity-40"
          >
            <Plus size={11} aria-hidden />
            <span>新建</span>
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2.5 scrollbar-sleek">
        {loading && groups.length === 0 ? (
          <div className="px-2 py-6 text-center text-xs text-[#71717A]">加载工作模式中…</div>
        ) : null}

        {!loading && groups.length === 0 ? (
          <div className="px-2 py-6 text-center text-xs text-[#71717A]">
            暂无分组，点击上方「+ 分组」开始组织工作模式
          </div>
        ) : null}

        <div className="flex flex-col gap-2">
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
                    {items.map((bp) => {
                      const active = bp.blueprintId === selectedBlueprintId
                      const confirming = confirmDeleteBpId === bp.blueprintId
                      return (
                        <div
                          key={bp.blueprintId}
                          onMouseLeave={() => {
                            if (confirming) {
                              setConfirmDeleteBpId(null)
                            }
                          }}
                          className={cn(
                            'group relative flex items-center rounded-lg border-l-2 transition-colors',
                            active
                              ? 'border-[#10B981] bg-[#14231E]/80 text-[#F4F4F5]'
                              : 'border-transparent text-[#A1A1AA] hover:bg-[#161619] hover:text-[#E4E4E7]'
                          )}
                        >
                          <button
                            type="button"
                            data-testid={`blueprint-item-${bp.blueprintId}`}
                            onClick={() => {
                              setConfirmDeleteBpId(null)
                              void selectBlueprint(bp.blueprintId)
                            }}
                            className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left"
                          >
                            <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">
                              {bp.name}
                            </span>
                          </button>

                          {confirming ? (
                            <button
                              type="button"
                              data-testid={`blueprint-delete-confirm-${bp.blueprintId}`}
                              onClick={() => {
                                setConfirmDeleteBpId(null)
                                void deleteBlueprint(bp.blueprintId)
                              }}
                              className="mr-1.5 shrink-0 rounded border border-[#EF4444]/35 bg-[#EF4444]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#FCA5A5] hover:bg-[#EF4444]/25"
                            >
                              删除
                            </button>
                          ) : (
                            <button
                              type="button"
                              aria-label="删除工作模式"
                              title="删除工作模式"
                              onClick={(e) => {
                                e.stopPropagation()
                                setConfirmDeleteBpId(bp.blueprintId)
                              }}
                              className="mr-1.5 hidden shrink-0 rounded p-1 text-[#71717A] hover:bg-white/[0.08] hover:text-[#FCA5A5] group-hover:inline-flex"
                            >
                              <Trash2 size={11} aria-hidden />
                            </button>
                          )}
                        </div>
                      )
                    })}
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

      {showBlueprintModal ? (
        <BlueprintCreateModal
          groups={groups}
          defaultGroupId={selectedBlueprint?.groupId ?? groups[0]?.groupId}
          onClose={() => setShowBlueprintModal(false)}
          onSubmit={async (gId, name, desc) => {
            const created = await createBlueprint(buildStarterBlueprintDefinition(gId, name, desc))
            return Boolean(created)
          }}
        />
      ) : null}
    </aside>
  )
}
