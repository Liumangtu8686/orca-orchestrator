import React, { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Folder, FolderOpen, GitBranch, X } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { WorkspacePolicy } from '../../../../../shared/workflow/workflow-types'
import {
  formatWorkspaceChipText,
  listOrcaRecentProjects,
  pickLocalWorkspaceDirectory,
  probeDirectoryBinding,
  type RecentProjectOption,
  type ResolvedWorkspaceBinding
} from '../utils/workspace-probe'

type WorkspaceBindPopoverProps = {
  workspacePolicy: WorkspacePolicy
  workspaceLabel: string
  repoPath: string
  readOnly?: boolean
  onChange: (binding: ResolvedWorkspaceBinding) => void
}

export function WorkspaceBindPopover({
  workspacePolicy,
  workspaceLabel,
  repoPath,
  readOnly = false,
  onChange
}: WorkspaceBindPopoverProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [recentProjects, setRecentProjects] = useState<RecentProjectOption[]>([])
  const [manualPath, setManualPath] = useState('')
  const [probing, setProbing] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) {
      return
    }
    let cancelled = false
    void listOrcaRecentProjects().then((items) => {
      if (!cancelled) {
        setRecentProjects(items)
      }
    })
    const onPointerDown = (e: MouseEvent): void => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => {
      cancelled = true
      document.removeEventListener('mousedown', onPointerDown)
    }
  }, [open])

  const chipLabel = formatWorkspaceChipText(workspacePolicy, workspaceLabel, repoPath)
  const isGit = workspacePolicy === 'isolated_worktree' || workspacePolicy === 'readonly_base'
  const hasBoundWorkspace = workspacePolicy !== 'none' && Boolean(repoPath.trim())

  const handlePickNativeFolder = async (): Promise<void> => {
    setProbing(true)
    try {
      const picked = await pickLocalWorkspaceDirectory()
      if (picked) {
        onChange(picked)
        setOpen(false)
      }
    } finally {
      setProbing(false)
    }
  }

  const handleManualApply = async (): Promise<void> => {
    const trimmed = manualPath.trim()
    if (!trimmed) {
      return
    }
    setProbing(true)
    try {
      const resolved = await probeDirectoryBinding(trimmed)
      onChange(resolved)
      setManualPath('')
      setOpen(false)
    } finally {
      setProbing(false)
    }
  }

  return (
    <div ref={containerRef} className="relative inline-flex items-center gap-1">
      <button
        type="button"
        disabled={readOnly}
        data-testid="workspace-bind-trigger"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'inline-flex h-7 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#1C1C1F] px-2.5 text-xs transition-colors',
          readOnly
            ? 'cursor-default text-[#A1A1AA]'
            : 'text-[#D4D4D8] hover:border-white/[0.15] hover:bg-[#232327] hover:text-[#F4F4F5]'
        )}
      >
        {isGit ? (
          <GitBranch size={12} className="shrink-0 text-[#A1A1AA]" aria-hidden />
        ) : (
          <Folder size={12} className="shrink-0 text-[#A1A1AA]" aria-hidden />
        )}
        <span className="max-w-[220px] truncate font-medium">{chipLabel}</span>
        {!readOnly ? (
          <ChevronDown size={12} className="shrink-0 text-[#71717A]" aria-hidden />
        ) : null}
      </button>

      {hasBoundWorkspace && !readOnly ? (
        <button
          type="button"
          data-testid="workspace-bind-clear-btn"
          aria-label="清除已选仓库"
          title="清除已选仓库"
          onClick={(e) => {
            e.stopPropagation()
            onChange({
              workspacePolicy: 'none',
              workspaceLabel: '',
              repoPath: '',
              baseRef: 'HEAD'
            })
            setOpen(false)
          }}
          className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-white/[0.08] bg-[#1C1C1F] text-[#71717A] transition-colors hover:bg-[#232327] hover:text-[#F4F4F5]"
        >
          <X size={11} aria-hidden />
        </button>
      ) : null}

      {open && !readOnly ? (
        <div
          data-testid="workspace-bind-popover"
          className="orca-orch-elevated absolute bottom-full left-0 z-50 mb-2 w-[310px] rounded-xl p-1.5"
        >
          <button
            type="button"
            onClick={() => {
              onChange({
                workspacePolicy: 'none',
                workspaceLabel: '',
                repoPath: '',
                baseRef: 'HEAD'
              })
              setOpen(false)
            }}
            className={cn(
              'flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition-colors',
              workspacePolicy === 'none'
                ? 'bg-[#232327] text-[#F4F4F5]'
                : 'text-[#D4D4D8] hover:bg-[#1C1C1F]'
            )}
          >
            <span>无项目</span>
            {workspacePolicy === 'none' ? <Check size={13} className="text-[#F4F4F5]" /> : null}
          </button>

          {recentProjects.length > 0 ? (
            <div className="my-1 border-t border-white/[0.08] pt-1">
              <div className="px-2.5 py-1 text-[10px] font-medium text-[#71717A]">最近项目</div>
              <div className="max-h-40 overflow-y-auto scrollbar-sleek">
                {recentProjects.map((proj) => {
                  const selected = repoPath === proj.path && workspacePolicy !== 'none'
                  return (
                    <button
                      key={proj.id}
                      type="button"
                      onClick={() => {
                        onChange({
                          workspacePolicy:
                            proj.kind === 'git' ? 'isolated_worktree' : 'ephemeral_dir',
                          workspaceLabel: proj.displayName,
                          repoPath: proj.path,
                          baseRef: proj.baseRef
                        })
                        setOpen(false)
                      }}
                      className={cn(
                        'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
                        selected
                          ? 'bg-[#232327] text-[#F4F4F5]'
                          : 'text-[#D4D4D8] hover:bg-[#1C1C1F]'
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        {proj.kind === 'git' ? (
                          <GitBranch size={12} className="shrink-0 text-[#71717A]" />
                        ) : (
                          <Folder size={12} className="shrink-0 text-[#71717A]" />
                        )}
                        <span className="truncate">{proj.displayName}</span>
                      </span>
                      <span className="shrink-0 text-[10px] text-[#71717A]">
                        {proj.kind === 'git' ? 'Git' : '目录'}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}

          <div className="mt-1 border-t border-white/[0.08] pt-1.5">
            <button
              type="button"
              disabled={probing}
              onClick={() => void handlePickNativeFolder()}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[#D4D4D8] transition-colors hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
            >
              <FolderOpen size={13} className="shrink-0 text-[#A1A1AA]" />
              <span>{probing ? '正在识别目录…' : '打开本地目录…'}</span>
            </button>
            <div className="mt-1.5 flex items-center gap-1.5 px-1 pb-0.5">
              <input
                type="text"
                value={manualPath}
                onChange={(e) => setManualPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !isImeOwnedKeyboardEvent(e)) {
                    e.preventDefault()
                    void handleManualApply()
                  }
                }}
                placeholder="或粘贴本地目录路径后回车"
                className="min-w-0 flex-1 rounded-md border border-white/[0.08] bg-[#0A0A0B] px-2 py-1 text-[11px] text-[#F4F4F5] placeholder:text-[#52525B] focus:border-white/25 focus:outline-none"
              />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
