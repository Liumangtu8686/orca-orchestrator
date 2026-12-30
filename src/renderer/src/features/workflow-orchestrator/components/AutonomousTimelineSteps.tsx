import React from 'react'
import { FileDiff } from 'lucide-react'
import { CommentMarkdownAsync } from '@/components/comment-markdown/comment-markdown-lazy'
import { cn } from '@/lib/class-names'
import { formatFriendlyWorkflowError } from '../../../../../shared/workflow/workflow-error-copy'
import { extractFinalConclusionPreview } from '../../../../../shared/workflow/workflow-output-sanitizer'
import type {
  AutonomousStepRecord,
  NodeRuntimeRecord,
  WorkflowNodeDetailResult,
  WorkflowNodeSpec,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { nodeDetailKey } from '../store/orchestrator-store'
import type { InspectorTarget } from '../store/orchestrator-types'
import {
  cliDisplayName,
  formatDurationMs,
  nodeStatusDotClass,
  nodeStatusLabel
} from './status-helpers'

function AutonomousTaskCard({
  runId,
  spec,
  runtime,
  detail,
  onInspect
}: {
  runId: string
  spec: WorkflowNodeSpec
  runtime: NodeRuntimeRecord | undefined
  detail: WorkflowNodeDetailResult | undefined
  onInspect: (target: InspectorTarget) => void
}): React.JSX.Element {
  const status = runtime?.status ?? 'Idle'
  const changedCount =
    detail?.manifest?.changedFiles.length ??
    (typeof runtime?.changedFileCount === 'number' ? runtime.changedFileCount : 0)
  const preview =
    status === 'Error'
      ? formatFriendlyWorkflowError(runtime?.lastError?.message ?? '执行出错', spec.cliId).message
      : extractFinalConclusionPreview(detail?.manifest?.summary ?? '', 220)

  return (
    <div
      data-testid={`autonomous-task-card-${spec.nodeId}`}
      className="orca-orch-elevated flex flex-col gap-2 rounded-xl border border-white/[0.08] bg-[#141416] p-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', nodeStatusDotClass(status))} />
          <span className="truncate text-xs font-medium text-[#F4F4F5]">{spec.title}</span>
        </div>
        <button
          type="button"
          data-testid={`autonomous-task-inspect-${spec.nodeId}`}
          onClick={() => onInspect({ runId, nodeId: spec.nodeId })}
          className="shrink-0 text-[11px] text-[#A1A1AA] transition-colors hover:text-[#F4F4F5]"
        >
          查看详情
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#71717A]">
        <span>
          {spec.cliId === 'shell'
            ? '⚙ 命令 · 0 Token'
            : `${cliDisplayName(spec.cliId)}${spec.model ? ` · ${spec.model}` : ''}`}
        </span>
        <span>·</span>
        <span>{nodeStatusLabel(status)}</span>
        {runtime && runtime.usage.durationMs > 0 ? (
          <>
            <span>·</span>
            <span>{formatDurationMs(runtime.usage.durationMs)}</span>
          </>
        ) : null}
        {changedCount > 0 ? (
          <span className="inline-flex items-center gap-1 rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-[#D4D4D8]">
            <FileDiff size={10} aria-hidden />
            <span>{changedCount} 文件</span>
          </span>
        ) : null}
      </div>

      {preview ? (
        <div
          className={cn(
            'line-clamp-2 text-[11.5px] leading-relaxed',
            status === 'Error' ? 'text-[#FCA5A5]' : 'text-[#A1A1AA]'
          )}
        >
          {preview}
        </div>
      ) : null}
    </div>
  )
}

export function AutonomousStepBlock({
  step,
  snapshot,
  specById,
  runtimeById,
  nodeDetailsByKey,
  onInspect
}: {
  step: AutonomousStepRecord
  snapshot: WorkflowRunSnapshot
  specById: ReadonlyMap<string, WorkflowNodeSpec>
  runtimeById: ReadonlyMap<string, NodeRuntimeRecord>
  nodeDetailsByKey: Record<string, WorkflowNodeDetailResult>
  onInspect: (target: InspectorTarget) => void
}): React.JSX.Element | null {
  if (step.kind === 'dispatch') {
    const cards = step.nodeIds
      .map((id) => ({ spec: specById.get(id), runtime: runtimeById.get(id) }))
      .filter((x): x is { spec: WorkflowNodeSpec; runtime: NodeRuntimeRecord | undefined } =>
        Boolean(x.spec)
      )
    return (
      <div data-testid={`autonomous-step-${step.stepIndex}`} className="flex flex-col gap-2.5">
        <div className="flex items-baseline gap-2">
          <span className="text-xs font-medium text-[#F4F4F5]">
            第 {step.stepIndex} 步 · {step.title}
          </span>
          {cards.length > 1 ? (
            <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-[#A1A1AA]">
              {cards.length} 项并行
            </span>
          ) : null}
        </div>
        {step.rationale ? <div className="text-xs text-[#71717A]">{step.rationale}</div> : null}
        <div
          className={cn(
            'grid gap-2.5',
            cards.length === 1
              ? 'grid-cols-1'
              : cards.length === 2
                ? 'grid-cols-1 sm:grid-cols-2'
                : 'grid-cols-1 sm:grid-cols-3'
          )}
        >
          {cards.map(({ spec, runtime }) => (
            <AutonomousTaskCard
              key={spec.nodeId}
              runId={snapshot.run.runId}
              spec={spec}
              runtime={runtime}
              detail={nodeDetailsByKey[nodeDetailKey(snapshot.run.runId, spec.nodeId)]}
              onInspect={onInspect}
            />
          ))}
        </div>
      </div>
    )
  }

  if (step.kind === 'finish' && step.summary) {
    return (
      <div
        data-testid={`autonomous-step-${step.stepIndex}`}
        className="rounded-xl border border-[#10B981]/20 bg-[#141416] px-3.5 py-2.5 text-xs"
      >
        <div className="font-medium text-[#10B981]">第 {step.stepIndex} 步 · 已完成交付</div>
        <div className="orca-orch-markdown mt-1.5 text-[#E4E4E7]">
          <CommentMarkdownAsync content={step.summary} />
        </div>
      </div>
    )
  }

  if ((step.kind === 'ask_user' || step.kind === 'breaker_pause') && step.userReply) {
    const replySummary = [step.userReply.selectedOption, step.userReply.freeText]
      .filter(Boolean)
      .join(' · ')
    return (
      <div
        data-testid={`autonomous-step-${step.stepIndex}`}
        className="flex flex-col gap-1 rounded-xl border border-white/[0.06] bg-[#141416]/60 px-3.5 py-2.5 text-xs"
      >
        <div className="text-[#A1A1AA]">
          第 {step.stepIndex} 步 · {step.title}
        </div>
        <div className="text-[#F4F4F5]">已确认：{replySummary}</div>
      </div>
    )
  }

  return null
}
