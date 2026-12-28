import React, { useState } from 'react'
import { Check, Code2, Lock, ShieldAlert, Terminal, Users } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { extractFinalConclusionPreview } from '../../../../../shared/workflow/workflow-output-sanitizer'
import type {
  BlueprintNode,
  BlueprintRuntimeState,
  NodeRuntimeRecord,
  WorkflowNodeDetailResult
} from '../../../../../shared/workflow/workflow-types'
import { cliDisplayName, effortShortLabelZh, formatDurationMs } from './status-helpers'

type BlueprintNodeCardProps = {
  node: BlueprintNode
  runtime?: NodeRuntimeRecord
  detail?: WorkflowNodeDetailResult
  blueprintState?: BlueprintRuntimeState | null
  selected: boolean
  gateBusy: boolean
  onSelect: () => void
  onDecideGate: (decision: 'approve' | 'reject', comment: string) => void
}

function resolveCardStatusMeta(
  node: BlueprintNode,
  runtime: NodeRuntimeRecord | undefined,
  blueprintState: BlueprintRuntimeState | null | undefined
): { label: string; tone: 'done' | 'running' | 'gate' | 'breaker' | 'error' | 'idle' } {
  const breaker = blueprintState?.circuitBreaker
  if (breaker && breaker.nodeId === node.nodeId) {
    return { label: '熔断待确认', tone: 'breaker' }
  }
  const status = runtime?.status
  if (status === 'Done') {
    return { label: '已通过', tone: 'done' }
  }
  if (status === 'Running') {
    return { label: '运行中', tone: 'running' }
  }
  if (status === 'WaitingApproval') {
    return { label: node.nodeKind === 'human_gate' ? '待拍板' : '待确认', tone: 'gate' }
  }
  if (status === 'Error') {
    return { label: '未通过', tone: 'error' }
  }
  if (status === 'Paused') {
    return { label: '已暂停', tone: 'gate' }
  }
  return { label: '待运行', tone: 'idle' }
}

function formatNodeSubtitle(node: BlueprintNode): string {
  if (node.nodeKind === 'shell') {
    return '0 Token · Shell'
  }
  if (node.nodeKind === 'human_gate') {
    return '人工门禁'
  }
  const tool = cliDisplayName(node.cliId)
  const model = node.model ? ` · ${node.model}` : ''
  const eff = effortShortLabelZh(node.effort)
  return `${tool}${model}${eff ? ` (${eff})` : ''}`
}

export function BlueprintNodeCard({
  node,
  runtime,
  detail,
  blueprintState,
  selected,
  gateBusy,
  onSelect,
  onDecideGate
}: BlueprintNodeCardProps): React.JSX.Element {
  const [comment, setComment] = useState('')
  const statusMeta = resolveCardStatusMeta(node, runtime, blueprintState)
  const isWaitingGate = runtime?.status === 'WaitingApproval' && runtime.approvalPhase === null
  const breaker = blueprintState?.circuitBreaker
  const isBreakerOnNode = Boolean(breaker && breaker.nodeId === node.nodeId)
  const teardownBlocked = Boolean(breaker?.reason.startsWith('Process teardown'))
  const transitioning = Boolean(blueprintState?.transitioning)
  const canReject = Boolean(node.rejectPolicy) && !isBreakerOnNode

  const latestAttempt = blueprintState?.attempts.findLast((a) => a.nodeId === node.nodeId)
  const rawSummary =
    runtime?.status === 'Error'
      ? (runtime.lastError?.message ?? latestAttempt?.summary ?? '执行未通过')
      : (detail?.manifest?.summary ?? latestAttempt?.summary ?? '')
  const preview = extractFinalConclusionPreview(rawSummary, 96)
  const durationText =
    runtime && runtime.usage.durationMs > 0
      ? formatDurationMs(runtime.usage.durationMs)
      : latestAttempt && latestAttempt.durationMs > 0
        ? formatDurationMs(latestAttempt.durationMs)
        : node.nodeKind === 'human_gate' && isWaitingGate
          ? '等待中'
          : ''

  const borderClass = selected
    ? 'border-[#38BDF8] shadow-[0_0_0_1px_rgba(56,189,248,0.6),0_0_24px_rgba(56,189,248,0.18)]'
    : statusMeta.tone === 'done'
      ? 'border-[#10B981]/50'
      : statusMeta.tone === 'running'
        ? 'border-[#38BDF8]/65'
        : statusMeta.tone === 'gate' || statusMeta.tone === 'breaker'
          ? 'border-[#F59E0B]/70 bg-[#1B160F]'
          : statusMeta.tone === 'error'
            ? 'border-[#EF4444]/60'
            : 'border-white/[0.1]'

  const badgeClass =
    statusMeta.tone === 'done'
      ? 'bg-[#10B981]/15 text-[#34D399]'
      : statusMeta.tone === 'running'
        ? 'bg-[#38BDF8]/15 text-[#7DD3FC]'
        : statusMeta.tone === 'gate' || statusMeta.tone === 'breaker'
          ? 'bg-[#F59E0B]/20 text-[#FCD34D]'
          : statusMeta.tone === 'error'
            ? 'bg-[#EF4444]/15 text-[#FCA5A5]'
            : 'bg-white/[0.06] text-[#A1A1AA]'

  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={`blueprint-node-card-${node.nodeId}`}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect()
        }
      }}
      className={cn(
        'flex h-full w-full cursor-pointer flex-col justify-between rounded-xl border bg-[#141416] p-3 text-left transition-all hover:border-white/[0.24]',
        borderClass
      )}
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {node.nodeKind === 'shell' ? (
              <Terminal size={13} className="shrink-0 text-[#A1A1AA]" aria-hidden />
            ) : node.nodeKind === 'human_gate' ? (
              <Users size={13} className="shrink-0 text-[#F59E0B]" aria-hidden />
            ) : (
              <Code2 size={13} className="shrink-0 text-[#38BDF8]" aria-hidden />
            )}
            <span className="truncate text-[12.5px] font-semibold text-[#F4F4F5]">
              {node.title}
            </span>
          </div>
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium',
              badgeClass
            )}
          >
            <span
              className={cn(
                'h-1.5 w-1.5 rounded-full',
                statusMeta.tone === 'done'
                  ? 'bg-[#10B981]'
                  : statusMeta.tone === 'running'
                    ? 'orca-orch-vital-running'
                    : statusMeta.tone === 'gate' || statusMeta.tone === 'breaker'
                      ? 'orca-orch-vital-warn'
                      : statusMeta.tone === 'error'
                        ? 'bg-[#EF4444]'
                        : 'bg-[#71717A]'
              )}
            />
            <span>{statusMeta.label}</span>
          </span>
        </div>

        <div className="flex items-center justify-between gap-2 text-[11px] text-[#A1A1AA]">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate rounded bg-white/[0.05] px-1.5 py-0.5 text-[10.5px]">
              {formatNodeSubtitle(node)}
            </span>
            {node.nodeKind === 'ai' && node.readonly ? (
              <span
                title="只读隔离模式"
                className="inline-flex shrink-0 items-center gap-0.5 rounded bg-white/[0.05] px-1 py-0.5 text-[10px] text-[#A1A1AA]"
              >
                <Lock size={9} aria-hidden />
                <span>只读</span>
              </span>
            ) : null}
          </div>
          {durationText ? (
            <span className="shrink-0 font-mono text-[10.5px] text-[#71717A]">{durationText}</span>
          ) : null}
        </div>
      </div>

      {isWaitingGate ? (
        <div
          className="mt-2 flex flex-col gap-2 border-t border-white/[0.08] pt-2"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="line-clamp-2 text-[11px] text-[#E4E4E7]">
            {isBreakerOnNode ? (
              <span className="inline-flex items-center gap-1 text-[#FCD34D]">
                <ShieldAlert size={12} className="shrink-0" aria-hidden />
                <span>已达打回上限，请确认是否放行或终止重来</span>
              </span>
            ) : node.nodeKind === 'human_gate' && node.instructions ? (
              node.instructions
            ) : (
              '前置检查已就绪，请确认是否放行推进'
            )}
          </div>
          <input
            type="text"
            data-testid={`gate-comment-input-${node.nodeId}`}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="驳回意见（放行可留空）…"
            className="h-7 w-full rounded-md border border-white/[0.1] bg-[#0B0B0D] px-2 text-[11px] text-[#F4F4F5] placeholder:text-[#52525B] focus:border-[#F59E0B]/60 focus:outline-none"
          />
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={gateBusy || transitioning || teardownBlocked}
              data-testid={`gate-approve-btn-${node.nodeId}`}
              onClick={() => onDecideGate('approve', comment)}
              className="inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-md bg-[#10B981] px-2 text-[11px] font-semibold text-[#052E20] transition-colors hover:bg-[#34D399] disabled:opacity-40"
            >
              <Check size={12} aria-hidden />
              <span>放行推进</span>
            </button>
            {canReject ? (
              <button
                type="button"
                disabled={gateBusy || transitioning}
                data-testid={`gate-reject-btn-${node.nodeId}`}
                onClick={() => onDecideGate('reject', comment)}
                className="inline-flex h-7 items-center justify-center rounded-md border border-[#EF4444]/40 bg-[#EF4444]/15 px-3 text-[11px] font-medium text-[#FCA5A5] transition-colors hover:bg-[#EF4444]/25 disabled:opacity-40"
              >
                驳回
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="mt-2 line-clamp-2 text-[11.5px] leading-snug text-[#A1A1AA]">
          {preview ||
            (node.nodeKind === 'human_gate'
              ? '人工审阅并决定放行或附意见驳回'
              : node.nodeKind === 'shell'
                ? node.command
                : '点击节点可查看实况或编辑编排')}
        </div>
      )}
    </div>
  )
}
