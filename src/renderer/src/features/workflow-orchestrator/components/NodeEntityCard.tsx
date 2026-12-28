import React from 'react'
import { Eye, Lock, Settings } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { computeContextWatermark } from '../../../../../shared/workflow/cli-context-limits'
import type {
  ApprovalPolicy,
  NodeStatus,
  NodeUsageMetrics,
  WorkflowCliId,
  WorkspacePolicy
} from '../../../../../shared/workflow/workflow-types'
import { cliDisplayName, nodeStatusDotClass, nodeStatusLabel } from './status-helpers'

type NodeEntityCardProps = {
  title: string
  cliId: WorkflowCliId
  model: string | null
  promptPreview?: string
  workspacePolicy: WorkspacePolicy
  approvalPolicy: ApprovalPolicy
  pinnedSkillsCount?: number
  usage?: NodeUsageMetrics | null
  handoffTruncated?: boolean
  status?: NodeStatus
  selected?: boolean
  draggable?: boolean
  testId?: string
  onClick: () => void
  onDragStart?: (e: React.DragEvent) => void
  onDragEnd?: () => void
}

function workspacePolicyTag(policy: WorkspacePolicy): string | null {
  switch (policy) {
    case 'readonly_base':
      return '只读审阅'
    case 'ephemeral_dir':
      return '临时目录'
    case 'isolated_worktree':
      return '隔离沙箱'
    case 'none':
      return null
  }
}

function approvalPolicyTag(policy: ApprovalPolicy): string | null {
  switch (policy) {
    case 'after_run':
      return '跑完暂停'
    case 'before_run':
      return '跑前暂停'
    case 'both':
      return '双向暂停'
    case 'auto':
      return null
  }
}

export function NodeEntityCard({
  title,
  cliId,
  model,
  promptPreview,
  workspacePolicy,
  approvalPolicy,
  pinnedSkillsCount = 0,
  usage,
  handoffTruncated = false,
  status,
  selected = false,
  draggable = false,
  testId,
  onClick,
  onDragStart,
  onDragEnd
}: NodeEntityCardProps): React.JSX.Element {
  const isShell = cliId === 'shell'
  const isReadonly = !isShell && workspacePolicy === 'readonly_base'
  const needsApprovalGate = approvalPolicy !== 'auto'
  const watermark = !isShell ? computeContextWatermark(usage, model) : null
  const highWatermark = watermark?.level === 'warning' || watermark?.level === 'critical'
  const subtleHintTitle = [
    highWatermark && watermark?.percent !== null ? `上下文水位 ${watermark.percent}%` : null,
    handoffTruncated ? '输入上下文已精简并落盘' : null
  ]
    .filter(Boolean)
    .join(' · ')
  const firstCommandLine = isShell
    ? (promptPreview ?? '')
        .split(/\r?\n/)
        .find((l) => l.trim().length > 0)
        ?.trim() || ''
    : ''

  const workspaceTag = workspacePolicyTag(workspacePolicy)
  const secondaryTag = status ? nodeStatusLabel(status) : approvalPolicyTag(approvalPolicy)
  const hasSkillsBadge = !isShell && pinnedSkillsCount > 0
  const hasAnyPill = Boolean(workspaceTag || secondaryTag || hasSkillsBadge)

  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={testId}
      draggable={draggable}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onClick()
        }
      }}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className={cn(
        'orca-orch-card group flex w-[212px] shrink-0 flex-col gap-2 rounded-xl px-3.5 py-3 text-left transition-colors',
        draggable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer',
        selected ? 'border-white/25 bg-[#1C1C1F]' : 'hover:border-white/[0.15] hover:bg-[#19191C]'
      )}
    >
      {/* Top Line: CLI · model (or ⚙ 命令 · 0 Token) + restrained indicator */}
      <div className="flex items-center justify-between gap-2">
        {isShell ? (
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-[12px] font-medium text-[#F4F4F5]">
            <Settings size={12} className="shrink-0 text-[#A1A1AA]" aria-hidden />
            <span className="truncate">
              命令 <span className="text-[#71717A]">· 0 Token</span>
            </span>
          </span>
        ) : (
          <span className="min-w-0 truncate text-[12px] font-medium text-[#F4F4F5]">
            {cliDisplayName(cliId)}
            {model ? <span className="text-[#A1A1AA]"> · {model}</span> : null}
          </span>
        )}

        <span className="flex shrink-0 items-center gap-1.5">
          {!isShell && (highWatermark || handoffTruncated) ? (
            <span
              data-testid={testId ? `${testId}-context-hint` : undefined}
              title={subtleHintTitle}
              className={cn(
                'h-1.5 w-1.5 rounded-full',
                watermark?.level === 'critical' ? 'bg-[#EF4444]/85' : 'bg-[#F59E0B]/80'
              )}
            />
          ) : null}
          {status ? (
            <span
              className={cn('h-1.5 w-1.5 rounded-full', nodeStatusDotClass(status))}
              title={nodeStatusLabel(status)}
            />
          ) : isReadonly ? (
            <Eye size={13} className="text-[#71717A]" aria-hidden />
          ) : needsApprovalGate ? (
            <Lock size={12} className="text-[#F59E0B]/80" aria-hidden />
          ) : null}
        </span>
      </div>

      {/* Middle: Short role title */}
      <div className="truncate text-xs text-[#A1A1AA]">{title}</div>

      {isShell && firstCommandLine ? (
        <div
          title={promptPreview}
          className="truncate rounded-md border border-white/[0.06] bg-[#0A0A0B] px-2 py-0.5 font-mono text-[10.5px] text-[#A1A1AA]"
        >
          {firstCommandLine}
        </div>
      ) : null}

      {/* Bottom: Exception-only policy pills (default unconstrained tags stay hidden) */}
      {hasAnyPill ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {workspaceTag ? (
            <span className="rounded-md border border-white/[0.08] bg-[#1C1C1F] px-2 py-0.5 text-[10.5px] text-[#A1A1AA]">
              {workspaceTag}
            </span>
          ) : null}
          {secondaryTag ? (
            <span
              className={cn(
                'rounded-md border px-2 py-0.5 text-[10.5px]',
                secondaryTag === '跑完暂停' || secondaryTag === '待确认'
                  ? 'border-[#F59E0B]/30 bg-[#F59E0B]/10 text-[#FCD34D]'
                  : 'border-white/[0.08] bg-[#1C1C1F] text-[#A1A1AA]'
              )}
            >
              {secondaryTag}
            </span>
          ) : null}
          {hasSkillsBadge ? (
            <span
              data-testid={testId ? `${testId}-skills-badge` : undefined}
              className="rounded-md border border-white/[0.08] bg-[#1C1C1F] px-1.5 py-0.5 text-[10px] text-[#A1A1AA]"
            >
              {pinnedSkillsCount} 技能
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
