import React from 'react'
import {
  isLiveAttemptStatus,
  liveRoundLabel,
  resolveAttemptDurationMs
} from '../../../../../shared/workflow/blueprint-live-attempt'
import { projectExecutionView } from '../../../../../shared/workflow/execution-display'
import {
  stripCliStartupNoise,
  stripCliStartupNoiseChunks
} from '../../../../../shared/workflow/cli-startup-noise'
import { Code2, Lock, Plug, ShieldAlert, Terminal, Trash2, Users } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { formatFriendlyWorkflowError } from '../../../../../shared/workflow/workflow-error-copy'
import { extractFinalConclusionPreview } from '../../../../../shared/workflow/workflow-output-sanitizer'
import {
  extractVerdict,
  highSignalSummary,
  nodeExecutorChip,
  nodeRoleLabel,
  projectNodeArtifacts,
  summarizeArtifactCapsules
} from '../../../../../shared/workflow/typed-artifacts'
import type {
  BlueprintNode,
  BlueprintRuntimeState,
  CliRadarEntry,
  NodeRuntimeRecord,
  WorkflowNodeDetailResult
} from '../../../../../shared/workflow/workflow-types'
import type { BlueprintCanvasViewMode } from '../utils/blueprint-canvas-layout'
import { cliDisplayName, formatDurationMs } from './status-helpers'
import { useLiveClock } from './use-live-clock'
import { useStepActivity } from './use-step-activity'

const EMPTY_CHUNKS: readonly string[] = []

type BlueprintNodeCardProps = {
  node: BlueprintNode
  viewMode: BlueprintCanvasViewMode
  clis?: CliRadarEntry[]
  runtime?: NodeRuntimeRecord
  detail?: WorkflowNodeDetailResult
  blueprintState?: BlueprintRuntimeState | null
  selected: boolean
  gateBusy: boolean
  canDelete?: boolean
  onSelect: () => void
  onDelete?: () => void
  onDecideGate: (decision: 'approve' | 'reject', comment: string) => void
  liveChunks?: readonly string[]
}

function resolveCardStatusMeta(
  node: BlueprintNode,
  runtime: NodeRuntimeRecord | undefined,
  blueprintState: BlueprintRuntimeState | null | undefined
): { label: string; tone: 'done' | 'running' | 'gate' | 'breaker' | 'error' | 'idle' } {
  const breaker = blueprintState?.circuitBreaker
  if (breaker && breaker.nodeId === node.nodeId) {
    return { label: '已达退回上限', tone: 'breaker' }
  }
  const status = runtime?.status
  if (status === 'Done') {
    return { label: '已完成', tone: 'done' }
  }
  if (status === 'Running') {
    return { label: liveRoundLabel(runtime?.attemptSeq ?? 1, status) ?? '运行中', tone: 'running' }
  }
  if (status === 'WaitingApproval') {
    return {
      label: liveRoundLabel(runtime?.attemptSeq ?? 1, status) ?? '待复核',
      tone: 'gate'
    }
  }
  if (status === 'Error') {
    return { label: '未通过', tone: 'error' }
  }
  if (status === 'Paused') {
    return { label: '已暂停', tone: 'gate' }
  }
  return { label: '待执行', tone: 'idle' }
}

function formatEditDutySummary(node: BlueprintNode): string {
  if (node.nodeKind === 'human_gate') {
    return node.instructions?.trim() || '人工复核结果，决定放行或附意见退回'
  }
  if (node.nodeKind === 'shell') {
    return node.command.trim() || '运行本地校验命令'
  }
  const stripped = node.prompt
    .replace(/\{\{[^{}]+\}\}/g, '')
    .replace(/(打回意见|退回说明|上阶段摘要|上阶段|任务需求)[:：]\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return stripped || '按本次任务需求执行当前步骤'
}

export function BlueprintNodeCard({
  node,
  viewMode,
  clis,
  runtime,
  detail,
  blueprintState,
  selected,
  canDelete = false,
  onSelect,
  onDelete,
  liveChunks = EMPTY_CHUNKS
}: BlueprintNodeCardProps): React.JSX.Element {
  const isEditMode = viewMode === 'edit'
  const statusMeta = !isEditMode ? resolveCardStatusMeta(node, runtime, blueprintState) : null
  const isWaitingGate =
    viewMode === 'run_live' &&
    runtime?.status === 'WaitingApproval' &&
    runtime.approvalPhase === null
  const breaker = blueprintState?.circuitBreaker
  const isBreakerOnNode = Boolean(!isEditMode && breaker && breaker.nodeId === node.nodeId)
  const liveAttempt = Boolean(runtime && isLiveAttemptStatus(runtime.status))
  const nowMs = useLiveClock(liveAttempt)
  const latestAttempt = !isEditMode
    ? blueprintState?.attempts.findLast((a) => a.nodeId === node.nodeId)
    : undefined
  const nodeCliId = node.nodeKind === 'ai' ? node.cliId : 'shell'
  const isCliMissingOnHost = Boolean(
    isEditMode &&
    node.nodeKind === 'ai' &&
    node.cliId !== 'custom' &&
    clis?.some((c) => c.id === node.cliId && !c.installed)
  )
  const visibleChunks = stripCliStartupNoiseChunks(liveChunks)
  const cardRunning = Boolean(liveAttempt && runtime?.status === 'Running')
  const step = useStepActivity(visibleChunks, cardRunning, nowMs)
  const storedSummary = !isEditMode
    ? (detail?.manifest?.summary ?? latestAttempt?.summary ?? '')
    : ''
  const errorText =
    !isEditMode && runtime?.status === 'Error'
      ? node.nodeKind === 'ai'
        ? formatFriendlyWorkflowError(
            runtime.lastError?.message ?? storedSummary ?? '执行未通过',
            node.cliId
          ).message
        : (runtime.lastError?.message ?? storedSummary ?? '执行未通过')
      : null
  const executionView = !isEditMode
    ? projectExecutionView({
        chunks: visibleChunks,
        phase: cardRunning ? 'running' : errorText ? 'error' : 'settled',
        settledText: storedSummary,
        errorMessage: errorText
      })
    : null
  const rawSummary = executionView ? executionView.fullText || storedSummary || errorText || '' : ''
  const runPreview = extractFinalConclusionPreview(
    stripCliStartupNoise(executionView?.summary || rawSummary),
    84
  )
  const dutyPreview = isEditMode
    ? formatEditDutySummary(node)
    : runPreview ||
      (liveAttempt
        ? '本轮输出生成中'
        : node.nodeKind === 'human_gate'
          ? '等待人工复核并决定放行或退回'
          : node.nodeKind === 'shell'
            ? node.command
            : '等待上游阶段完成')
  const role = nodeRoleLabel(node)
  const executorChip = nodeExecutorChip(node)
  const verdict = !isEditMode ? extractVerdict(rawSummary) : null
  const summaryText = highSignalSummary(dutyPreview)
  const capsules = isEditMode
    ? []
    : summarizeArtifactCapsules(
        projectNodeArtifacts({
          nodeId: node.nodeId,
          nodeTitle: node.title,
          nodeKind: node.nodeKind,
          summary: stripCliStartupNoise(rawSummary),
          diffContent: detail?.diff?.content,
          changedFiles: detail?.manifest?.changedFiles,
          artifacts: detail?.manifest?.artifacts ?? latestAttempt?.artifacts ?? []
        })
      )

  const durationMs =
    !isEditMode && runtime
      ? resolveAttemptDurationMs({
          status: runtime.status,
          attemptStartedAt: runtime.attemptStartedAt,
          usageDurationMs: runtime.usage.durationMs,
          previousDurationMs: latestAttempt?.durationMs ?? 0,
          nowMs
        })
      : 0
  const durationText =
    !isEditMode && runtime && (liveAttempt || durationMs > 0)
      ? liveAttempt && durationMs < 1000
        ? '0s'
        : formatDurationMs(durationMs)
      : ''

  const borderClass = selected
    ? 'border-[#38BDF8] shadow-[0_0_0_1px_rgba(56,189,248,0.55),0_0_20px_rgba(56,189,248,0.16)]'
    : isEditMode
      ? 'border-white/[0.1] hover:border-white/[0.24]'
      : statusMeta?.tone === 'done'
        ? 'border-[#10B981]/50'
        : statusMeta?.tone === 'running'
          ? 'border-[#38BDF8]/65'
          : statusMeta?.tone === 'gate' || statusMeta?.tone === 'breaker'
            ? 'border-[#F59E0B]/70 bg-[#1B160F]'
            : statusMeta?.tone === 'error'
              ? 'border-[#EF4444]/60'
              : 'border-white/[0.1]'

  const badgeClass =
    statusMeta?.tone === 'done'
      ? 'bg-[#10B981]/15 text-[#34D399]'
      : statusMeta?.tone === 'running'
        ? 'bg-[#38BDF8]/15 text-[#7DD3FC]'
        : statusMeta?.tone === 'gate' || statusMeta?.tone === 'breaker'
          ? 'bg-[#F59E0B]/20 text-[#FCD34D]'
          : statusMeta?.tone === 'error'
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
        'group flex h-full w-full cursor-pointer flex-col gap-1.5 rounded-xl border bg-[#141416] px-3 py-2.5 text-left transition-all',
        borderClass
      )}
    >
      {/* Row 1: Icon + Title + (Edit: hover delete | Run: status pill) */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {role === '本地脚本' ? (
            <Terminal size={13} className="shrink-0 text-[#A1A1AA]" aria-hidden />
          ) : role === '人工门禁' ? (
            <Users size={13} className="shrink-0 text-[#F59E0B]" aria-hidden />
          ) : role === 'MCP' ? (
            <Plug size={13} className="shrink-0 text-[#A78BFA]" aria-hidden />
          ) : (
            <Code2 size={13} className="shrink-0 text-[#38BDF8]" aria-hidden />
          )}
          <span className="truncate text-[12.5px] font-semibold text-[#F4F4F5]">{node.title}</span>
        </div>

        {isEditMode ? (
          onDelete ? (
            <button
              type="button"
              data-testid={`blueprint-node-delete-${node.nodeId}`}
              aria-label={`删除节点 ${node.title}`}
              title={
                canDelete
                  ? '删除节点'
                  : '工作模式至少保留 1 个节点；如需删除整个工作模式，请在左侧栏菜单操作'
              }
              onClick={(e) => {
                e.stopPropagation()
                onDelete()
              }}
              className={cn(
                'hidden shrink-0 rounded p-0.5 transition-colors group-hover:inline-flex',
                canDelete
                  ? 'text-[#71717A] hover:bg-[#EF4444]/15 hover:text-[#FCA5A5]'
                  : 'text-[#52525B] hover:bg-white/[0.06] hover:text-[#A1A1AA]'
              )}
            >
              <Trash2 size={11} aria-hidden />
            </button>
          ) : null
        ) : statusMeta ? (
          <span
            data-testid={`blueprint-node-status-${node.nodeId}`}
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
        ) : null}
      </div>

      {/* Row 2: Role / Model Tag + Optional Readonly / Duration */}
      <div className="flex items-center justify-between gap-2 text-[11px] text-[#A1A1AA]">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            data-testid={`blueprint-node-role-${node.nodeId}`}
            className="truncate rounded bg-white/[0.05] px-1.5 py-0.5 text-[10.5px]"
          >
            {executorChip}
          </span>
          {node.nodeKind === 'ai' && node.readonly ? (
            <span
              title="只读审阅模式"
              className="inline-flex shrink-0 items-center gap-0.5 rounded bg-white/[0.05] px-1 py-0.5 text-[10px] text-[#A1A1AA]"
            >
              <Lock size={9} aria-hidden />
              <span>只读</span>
            </span>
          ) : null}
          {isCliMissingOnHost ? (
            <span
              data-testid={`blueprint-node-cli-missing-${node.nodeId}`}
              title={`本机未安装 ${cliDisplayName(nodeCliId)}，点击切换执行器`}
              className="inline-flex shrink-0 items-center rounded bg-[#F59E0B]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#FCD34D]"
            >
              未安装
            </span>
          ) : null}
        </div>
        {durationText ? (
          <span className="shrink-0 font-mono text-[10.5px] text-[#71717A]">{durationText}</span>
        ) : null}
      </div>
      {cardRunning ? (
        <div className="flex flex-col gap-0.5">
          <div
            data-testid={`blueprint-node-step-${node.nodeId}`}
            className="truncate text-[10.5px] text-[#7DD3FC]"
          >
            {step.line}
          </div>
          {step.warning ? (
            <div
              data-testid={`blueprint-node-silence-${node.nodeId}`}
              className="truncate text-[10.5px] text-[#FCD34D]"
            >
              {step.warning}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Row 3: Concise 1-line Duty/Result OR Live Human Gate Controls */}
      {isWaitingGate ? (
        <div className="line-clamp-2 text-[11px] text-[#E4E4E7]">
          {isBreakerOnNode ? (
            <span className="inline-flex items-center gap-1 text-[#FCD34D]">
              <ShieldAlert size={12} className="shrink-0" aria-hidden />
              <span>已达退回上限，请在底部悬浮条确认放行或停止重来</span>
            </span>
          ) : node.nodeKind === 'human_gate' && node.instructions ? (
            node.instructions
          ) : (
            '前置步骤已完成，请在底部悬浮条复核并放行'
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-col gap-1">
          {capsules.length > 0 ? (
            <div
              data-testid={`blueprint-node-capsules-${node.nodeId}`}
              className="flex flex-wrap items-center gap-1"
            >
              {capsules.map((capsule) => (
                <span
                  key={capsule.kind}
                  className="inline-flex items-center gap-1 rounded-full bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-[#D4D4D8]"
                >
                  {capsule.thumbPath ? (
                    <img
                      src={capsule.thumbPath}
                      alt=""
                      className="h-3.5 w-3.5 rounded-sm object-cover"
                    />
                  ) : null}
                  {capsule.label}
                </span>
              ))}
            </div>
          ) : null}
          {verdict ? (
            <span
              data-testid={`blueprint-verdict-badge-${node.nodeId}`}
              className={
                verdict === 'PASS'
                  ? 'w-fit rounded-full bg-[#10B981]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#34D399]'
                  : verdict === 'NEEDS_INPUT'
                    ? 'w-fit rounded-full bg-[#F59E0B]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#FCD34D]'
                    : 'w-fit rounded-full bg-[#EF4444]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#FCA5A5]'
              }
            >
              VERDICT: {verdict}
            </span>
          ) : null}
          <div
            className="line-clamp-2 text-[11.5px] leading-snug text-[#8A8A93]"
            title={summaryText}
          >
            {summaryText}
          </div>
        </div>
      )}
    </div>
  )
}
