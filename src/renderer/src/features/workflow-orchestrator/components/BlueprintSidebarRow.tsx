import React, { useEffect, useRef, useState } from 'react'
import { FolderInput, MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  UNGROUPED_BLUEPRINT_GROUP_ID,
  type WorkflowBlueprint,
  type WorkflowBlueprintGroup
} from '../../../../../shared/workflow/workflow-types'

let draggedBlueprintId: string | null = null

export function setDraggedBlueprintId(id: string | null): void {
  draggedBlueprintId = id
}

export function readBlueprintDrag(dt: DataTransfer | null): string | null {
  const fromTransfer = dt?.getData('text/plain') ?? ''
  return fromTransfer || draggedBlueprintId
}

type BlueprintSidebarRowProps = {
  bp: WorkflowBlueprint
  active: boolean
  isDraft?: boolean
  groups: WorkflowBlueprintGroup[]
  onSelect: () => void
  onRename: (nextName: string) => Promise<boolean>
  onMoveGroup: (groupId: string) => Promise<boolean>
  onDelete: () => Promise<boolean>
  onDragChange?: (dragging: boolean) => void
}

export function BlueprintSidebarRow({
  bp,
  active,
  isDraft = false,
  groups,
  onSelect,
  onRename,
  onMoveGroup,
  onDelete,
  onDragChange
}: BlueprintSidebarRowProps): React.JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false)
  const [moveOpen, setMoveOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [renameText, setRenameText] = useState(bp.name)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!renaming) {
      setRenameText(bp.name)
    }
  }, [bp.name, renaming])

  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const onPointerDown = (event: MouseEvent): void => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false)
        setMoveOpen(false)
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

  const beginRename = (): void => {
    setMenuOpen(false)
    setMoveOpen(false)
    setRenameText(bp.name)
    setRenaming(true)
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
            onChange={(event) => setRenameText(event.target.value)}
            onBlur={commitRename}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !isImeOwnedKeyboardEvent(event)) {
                event.preventDefault()
                commitRename()
              } else if (event.key === 'Escape') {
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
          draggable={!isDraft}
          data-testid={`blueprint-item-${bp.blueprintId}`}
          onClick={onSelect}
          onDoubleClick={(event) => {
            event.preventDefault()
            beginRename()
          }}
          onDragStart={(event) => {
            setDraggedBlueprintId(bp.blueprintId)
            event.dataTransfer?.setData('text/plain', bp.blueprintId)
            onDragChange?.(true)
          }}
          onDragEnd={() => {
            setDraggedBlueprintId(null)
            onDragChange?.(false)
          }}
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
            onClick={(event) => {
              event.stopPropagation()
              setMenuOpen((open) => !open)
              setMoveOpen(false)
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
              onClick={(event) => event.stopPropagation()}
              className="orca-orch-elevated absolute right-0 top-full z-40 mt-1 w-44 rounded-xl border border-white/[0.1] bg-[#141416] p-1 shadow-xl"
            >
              <button
                type="button"
                data-testid={`blueprint-menu-rename-${bp.blueprintId}`}
                onClick={beginRename}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[#D4D4D8] hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
              >
                <Pencil size={11} className="text-[#71717A]" aria-hidden />
                <span>重命名</span>
              </button>
              <div
                className="relative"
                onMouseEnter={() => setMoveOpen(true)}
                onMouseLeave={() => setMoveOpen(false)}
              >
                <button
                  type="button"
                  data-testid={`blueprint-menu-move-${bp.blueprintId}`}
                  onClick={() => setMoveOpen((open) => !open)}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[#D4D4D8] hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
                >
                  <FolderInput size={11} className="text-[#71717A]" aria-hidden />
                  <span>修改分组</span>
                </button>
                {moveOpen ? (
                  <div
                    data-testid={`blueprint-move-submenu-${bp.blueprintId}`}
                    className="absolute left-full top-0 z-50 ml-1 w-36 rounded-xl border border-white/[0.1] bg-[#141416] p-1 shadow-xl"
                  >
                    <button
                      type="button"
                      data-testid={`blueprint-move-ungrouped-${bp.blueprintId}`}
                      onClick={() => {
                        setMenuOpen(false)
                        setMoveOpen(false)
                        void onMoveGroup(UNGROUPED_BLUEPRINT_GROUP_ID)
                      }}
                      className={cn(
                        'flex w-full rounded-md px-2 py-1.5 text-left text-xs hover:bg-[#1C1C1F]',
                        bp.groupId === UNGROUPED_BLUEPRINT_GROUP_ID
                          ? 'text-[#34D399]'
                          : 'text-[#D4D4D8]'
                      )}
                    >
                      未分组
                    </button>
                    {groups.map((group) => (
                      <button
                        key={group.groupId}
                        type="button"
                        data-testid={`blueprint-move-group-${bp.blueprintId}-${group.groupId}`}
                        onClick={() => {
                          setMenuOpen(false)
                          setMoveOpen(false)
                          void onMoveGroup(group.groupId)
                        }}
                        className={cn(
                          'flex w-full rounded-md px-2 py-1.5 text-left text-xs hover:bg-[#1C1C1F]',
                          bp.groupId === group.groupId ? 'text-[#34D399]' : 'text-[#D4D4D8]'
                        )}
                      >
                        <span className="truncate">{group.name}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
              {!bp.isBuiltin ? (
                <button
                  type="button"
                  data-testid={
                    confirmDelete
                      ? `blueprint-delete-confirm-${bp.blueprintId}`
                      : `blueprint-menu-delete-${bp.blueprintId}`
                  }
                  onClick={() => {
                    if (!confirmDelete) {
                      setConfirmDelete(true)
                      return
                    }
                    setMenuOpen(false)
                    setConfirmDelete(false)
                    void onDelete()
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs',
                    confirmDelete
                      ? 'bg-[#EF4444]/20 font-medium text-[#FCA5A5]'
                      : 'text-[#FCA5A5] hover:bg-[#EF4444]/15'
                  )}
                >
                  <Trash2 size={11} aria-hidden />
                  <span>{confirmDelete ? '确认删除？' : '删除'}</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
