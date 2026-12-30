import React from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type {
  NodeMcpPolicy,
  WorkflowSkillSummary,
  WorkspacePolicy
} from '../../../../../shared/workflow/workflow-types'
import { SkillTagPicker } from './SkillTagPicker'

export function buildAdvancedSummary(args: {
  projectIsGit: boolean
  workspacePolicy?: WorkspacePolicy
  mcpPolicy: NodeMcpPolicy
  pinnedSkillsCount: number
}): string {
  const parts: string[] = []
  const isReadonly = args.projectIsGit && args.workspacePolicy === 'readonly_base'
  if (isReadonly) {
    parts.push('只读审阅')
  }
  const defaultMcp: NodeMcpPolicy = isReadonly ? 'disabled' : 'inherit'
  if (args.mcpPolicy !== defaultMcp) {
    parts.push(args.mcpPolicy === 'disabled' ? '禁用外部 MCP' : '启用外部 MCP')
  }
  if (args.pinnedSkillsCount > 0) {
    parts.push(`${args.pinnedSkillsCount} 技能`)
  }
  return parts.join(' · ')
}

export function NodeAdvancedSection({
  open,
  onToggle,
  summary,
  projectIsGit,
  sessionWorkspacePolicy,
  workspacePolicy,
  mcpPolicy,
  pinnedSkills,
  availableSkills,
  skillsLoading,
  onLoadSkills,
  onWorkspaceChange,
  onMcpChange,
  onSkillsChange
}: {
  open: boolean
  onToggle: () => void
  summary: string
  projectIsGit: boolean
  sessionWorkspacePolicy?: WorkspacePolicy
  workspacePolicy?: WorkspacePolicy
  mcpPolicy: NodeMcpPolicy
  pinnedSkills: string[]
  availableSkills: WorkflowSkillSummary[]
  skillsLoading: boolean
  onLoadSkills?: () => void
  onWorkspaceChange: (policy: WorkspacePolicy, nextMcp: NodeMcpPolicy) => void
  onMcpChange: (policy: NodeMcpPolicy) => void
  onSkillsChange: (skills: string[]) => void
}): React.JSX.Element {
  return (
    <div className="rounded-xl border border-white/[0.08] bg-[#0F0F11]">
      <button
        type="button"
        data-testid="node-edit-advanced-toggle"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs text-[#A1A1AA] transition-colors hover:text-[#F4F4F5]"
      >
        <span className="inline-flex items-center gap-1.5 font-medium">
          {open ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
          <span>高级设置</span>
        </span>
        {!open && summary ? (
          <span
            data-testid="node-edit-advanced-summary"
            className="truncate text-[11px] text-[#71717A]"
          >
            {summary}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          data-testid="node-edit-advanced-panel"
          className="flex flex-col gap-3 border-t border-white/[0.06] px-3 py-3"
        >
          {projectIsGit ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] text-[#71717A]">工作区策略</span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => onWorkspaceChange('isolated_worktree', 'inherit')}
                  className={cn(
                    'flex-1 rounded-lg border px-2 py-1.5 text-xs',
                    workspacePolicy !== 'readonly_base'
                      ? 'border-white/25 bg-[#232327] text-[#F4F4F5]'
                      : 'border-white/[0.08] bg-[#141416] text-[#A1A1AA]'
                  )}
                >
                  隔离沙箱
                </button>
                <button
                  type="button"
                  onClick={() => onWorkspaceChange('readonly_base', 'disabled')}
                  className={cn(
                    'flex-1 rounded-lg border px-2 py-1.5 text-xs',
                    workspacePolicy === 'readonly_base'
                      ? 'border-white/25 bg-[#232327] text-[#F4F4F5]'
                      : 'border-white/[0.08] bg-[#141416] text-[#A1A1AA]'
                  )}
                >
                  只读审阅
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#71717A]">工作区策略</span>
                <span className="rounded-md border border-white/[0.08] bg-[#141416] px-2 py-0.5 text-[11px] text-[#A1A1AA]">
                  {sessionWorkspacePolicy === 'ephemeral_dir' ? '临时目录' : '无项目'}
                </span>
              </div>
              {(sessionWorkspacePolicy ?? 'none') === 'none' ? (
                <span
                  data-testid="node-edit-no-project-hint"
                  className="text-[11px] leading-snug text-[#71717A]"
                >
                  绑定本地项目后可切换隔离沙箱 / 只读审阅
                </span>
              ) : null}
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-[#71717A]">外部 MCP</span>
            <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#141416] p-0.5 text-[11px]">
              <button
                type="button"
                data-testid="node-edit-mcp-inherit"
                onClick={() => onMcpChange('inherit')}
                className={cn(
                  'rounded-md px-2.5 py-0.5 transition-colors',
                  mcpPolicy === 'inherit'
                    ? 'bg-[#232327] text-[#F4F4F5]'
                    : 'text-[#71717A] hover:text-[#D4D4D8]'
                )}
              >
                跟随仓库
              </button>
              <button
                type="button"
                data-testid="node-edit-mcp-disabled"
                onClick={() => onMcpChange('disabled')}
                className={cn(
                  'rounded-md px-2.5 py-0.5 transition-colors',
                  mcpPolicy === 'disabled'
                    ? 'bg-[#232327] text-[#F4F4F5]'
                    : 'text-[#71717A] hover:text-[#D4D4D8]'
                )}
              >
                禁用外部
              </button>
            </div>
          </div>

          <SkillTagPicker
            selected={pinnedSkills}
            availableSkills={availableSkills}
            loading={skillsLoading}
            onOpen={onLoadSkills}
            onChange={onSkillsChange}
          />
        </div>
      ) : null}
    </div>
  )
}
