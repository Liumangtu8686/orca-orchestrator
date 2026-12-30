import type {
  CliRadarEntry,
  NodeStatus,
  WorkflowCliId,
  WorkflowEffort,
  WorkflowRunState
} from '../../../../../shared/workflow/workflow-types'
import { parseUnifiedDiff } from '../utils/diff-parser'

export function effortShortLabelZh(effort: WorkflowEffort | undefined): string {
  switch (effort) {
    case 'low':
      return '低'
    case 'medium':
      return '中'
    case 'high':
      return '高'
    case 'xhigh':
      return '超高'
    case 'max':
      return '极高'
    default:
      return ''
  }
}

export function effortMenuLabelZh(effort: WorkflowEffort): string {
  switch (effort) {
    case 'low':
      return '低 · 快速'
    case 'medium':
      return '中 · 均衡'
    case 'high':
      return '高 · 深度'
    case 'xhigh':
      return '超高'
    case 'max':
      return '极高'
    default:
      return '默认'
  }
}

export function extractCleanDispatchText(prompt: string | null | undefined, fallback = ''): string {
  if (!prompt) {
    return fallback
  }
  const withoutPrev = prompt.split('\n\n[上一轮（第')[0] ?? prompt
  const withoutRole = withoutPrev.split('\n\n[本阶段职责：')[0] ?? withoutPrev
  return withoutRole.trim() || fallback
}

export function nodeStatusLabel(status: NodeStatus): string {
  switch (status) {
    case 'Idle':
      return '待处理'
    case 'Running':
      return '运行中'
    case 'Paused':
      return '已暂停'
    case 'WaitingApproval':
      return '待确认'
    case 'Done':
      return '已完成'
    case 'Error':
      return '报错'
    case 'Skipped':
      return '已跳过'
  }
}

export function nodeStatusDotClass(status: NodeStatus): string {
  switch (status) {
    case 'Done':
      return 'bg-[#10B981]'
    case 'Running':
      return 'orca-orch-vital-running'
    case 'WaitingApproval':
    case 'Paused':
      return 'orca-orch-vital-warn'
    case 'Error':
      return 'bg-[#EF4444]'
    case 'Idle':
    case 'Skipped':
      return 'bg-[#52525B]'
  }
}

export function runStateDotClass(
  state: WorkflowRunState | string,
  needsAttention: boolean,
  hasError = false
): string {
  if (hasError || state === 'Failed' || state === 'error' || state === 'interrupted') {
    return 'bg-[#EF4444]'
  }
  if (
    needsAttention ||
    state === 'Blocked' ||
    state === 'WaitingUserReply' ||
    state === 'waiting_approval'
  ) {
    return 'orca-orch-vital-warn'
  }
  if (state === 'Paused' || state === 'paused') {
    return 'bg-[#F59E0B]'
  }
  if (state === 'Running' || state === 'running' || state === 'connecting') {
    return 'orca-orch-vital-running'
  }
  if (state === 'Completed' || state === 'idle') {
    return 'bg-[#10B981]'
  }
  return 'bg-[#52525B]'
}

export function isInstalledRegisteredAiCli(entry: CliRadarEntry): boolean {
  return entry.adapterRegistered && entry.installed && entry.id !== 'shell' && entry.id !== 'custom'
}

export function cliDisplayName(cliId: WorkflowCliId | string): string {
  switch (cliId) {
    case 'codex':
      return 'Codex'
    case 'agy':
      return 'agy'
    case 'kiro':
      return 'Kiro'
    case 'grok':
      return 'Grok'
    case 'cursor':
      return 'Cursor'
    case 'gemini':
      return 'Gemini'
    case 'claude':
      return 'Claude'
    case 'shell':
      return '命令'
    default:
      return cliId
  }
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || ms <= 0) {
    return '—'
  }
  if (ms < 1000) {
    return `${ms}ms`
  }
  const sec = ms / 1000
  if (sec < 60) {
    return `${sec.toFixed(1)}s`
  }
  const min = Math.floor(sec / 60)
  const rem = Math.round(sec % 60)
  return `${min}m${rem}s`
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || bytes < 0) {
    return '0 B'
  }
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function countDiffStats(diffContent: string | null | undefined): {
  added: number
  deleted: number
} {
  if (!diffContent) {
    return { added: 0, deleted: 0 }
  }
  const files = parseUnifiedDiff(diffContent)
  if (files.length > 0) {
    return files.reduce(
      (acc, f) => ({ added: acc.added + f.addedCount, deleted: acc.deleted + f.deletedCount }),
      { added: 0, deleted: 0 }
    )
  }
  let added = 0
  let deleted = 0
  for (const line of diffContent.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      added += 1
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      deleted += 1
    }
  }
  return { added, deleted }
}

export function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) {
    return ''
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) {
    return '刚刚'
  }
  if (diffSec < 3600) {
    return `${Math.floor(diffSec / 60)}m`
  }
  if (diffSec < 86_400) {
    return `${Math.floor(diffSec / 3600)}h`
  }
  return `${Math.floor(diffSec / 86_400)}d`
}
