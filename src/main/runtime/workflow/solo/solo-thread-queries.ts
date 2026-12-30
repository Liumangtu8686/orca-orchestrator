import type {
  SoloThreadStatus,
  SoloThreadTransientStatus,
  SoloUnifiedThreadListItem
} from '../../../../shared/workflow/workflow-phase6d-types'
import type { WorkflowCliId, WorkflowEffort } from '../../../../shared/workflow/workflow-types'
import type { WorkflowDb } from '../db/workflow-db'
import { listRunsSummary } from '../engine/workflow-query-service'

export function autonomousSidebarFlags(run: {
  orchestrationMode?: string | null
  state: string
  hasError?: boolean
  needsAttention?: boolean
  waitingUserReply?: boolean
}): {
  hasError: boolean
  needsAttention: boolean
  isPaused: boolean
  waitingUserReply: boolean
} {
  const isAutonomous = run.orchestrationMode === 'autonomous'
  const isPaused = run.state === 'Paused'
  const waitingUserReply = Boolean(run.waitingUserReply) && !isPaused
  const settled = isAutonomous && run.state === 'Completed'
  const suppressError = isAutonomous && (isPaused || waitingUserReply || settled)
  return {
    isPaused,
    waitingUserReply,
    hasError: Boolean(run.hasError) && !suppressError,
    needsAttention: Boolean(run.needsAttention) && !isPaused && !settled
  }
}

export type ActiveSoloSummaryView = {
  status: SoloThreadTransientStatus
  assistantText: string
  userMessage: string
}

export function listUnifiedSoloThreads(
  db: WorkflowDb,
  activeTurns: ReadonlyMap<string, ActiveSoloSummaryView>,
  params: { search?: string; limit?: number } = {}
): SoloUnifiedThreadListItem[] {
  const query = params.search?.trim().toLowerCase() ?? ''
  const limit = Math.min(200, Math.max(1, params.limit ?? 100))
  const supersededRunIds = db.solo.listSupersededRunIds()
  const items: SoloUnifiedThreadListItem[] = []

  for (const thread of db.solo.listThreads()) {
    const active = activeTurns.get(thread.threadId)
    const status: SoloThreadStatus = active ? active.status : thread.lastStatus
    const hasError =
      !active && (thread.lastStatus === 'error' || thread.lastStatus === 'interrupted')
    const waitingApproval = active?.status === 'waiting_approval'
    const summaryPreview = active
      ? active.assistantText.slice(0, 120) || active.userMessage.slice(0, 120)
      : (thread.lastError?.message ?? '')
    items.push({
      id: thread.threadId,
      kind: thread.kind,
      threadId: thread.threadId,
      runId: thread.runId,
      title: thread.title,
      cliId: thread.cliId,
      model: thread.model,
      effort: thread.effort,
      workspaceDir: thread.workspaceDir,
      status,
      hasError,
      needsAttention: hasError || waitingApproval,
      waitingUserReply: waitingApproval,
      isPaused: false,
      pinned: thread.pinned,
      summaryPreview,
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt
    })
  }

  const legacyRuns = listRunsSummary(db, { scope: 'solo_chat', limit: 200 }).runs
  for (const run of legacyRuns) {
    if (supersededRunIds.has(run.runId)) {
      continue
    }
    const flags = autonomousSidebarFlags(run)
    const { isPaused, waitingUserReply, hasError } = flags
    items.push({
      id: run.runId,
      kind: run.orchestrationMode === 'autonomous' ? 'workflow_autonomous' : 'legacy_workflow_solo',
      threadId: null,
      runId: run.runId,
      title: run.title,
      cliId: run.primaryCliId ?? null,
      model: run.primaryModel ?? null,
      effort: run.primaryEffort ?? null,
      workspaceDir: run.repoPath,
      status: run.state,
      hasError,
      needsAttention: flags.needsAttention,
      waitingUserReply,
      isPaused,
      pinned: Boolean(run.pinned),
      summaryPreview: run.summaryPreview ?? '',
      createdAt: run.createdAt,
      updatedAt: run.updatedAt
    })
  }

  const filtered = query
    ? items.filter(
        (item) =>
          item.title.toLowerCase().includes(query) ||
          (item.model ?? '').toLowerCase().includes(query) ||
          item.summaryPreview.toLowerCase().includes(query)
      )
    : items

  filtered.sort((a, b) => {
    if (a.pinned !== b.pinned) {
      return a.pinned ? -1 : 1
    }
    const aUrgent = a.needsAttention || a.hasError
    const bUrgent = b.needsAttention || b.hasError
    if (aUrgent !== bUrgent) {
      return aUrgent ? -1 : 1
    }
    return b.updatedAt.localeCompare(a.updatedAt)
  })

  return filtered.slice(0, limit)
}

export function buildLegacyRunHandoffSummary(
  db: WorkflowDb,
  runId: string
): {
  summary: string | null
  title: string
  cliId: WorkflowCliId
  model: string | null
  effort: WorkflowEffort
  workspaceDir: string | null
} | null {
  const run = db.getRun(runId)
  if (!run) {
    return null
  }
  const mainSpec = run.spec.nodes[0]
  const turns = mainSpec ? db.listChatTurns(runId, mainSpec.nodeId, 20, 0) : []
  const lines = turns.map(
    (t) =>
      `用户：${t.userMessage.slice(0, 600)}\n助手：${t.assistantSummary.slice(0, 900) || '（无输出）'}`
  )
  if (lines.length === 0 && mainSpec?.prompt) {
    lines.push(`用户：${mainSpec.prompt.slice(0, 600)}`)
  }
  const summary =
    lines.length > 0
      ? `[前序单聊上下文摘要，请无缝延续以下对话回答用户最新消息]\n\n${lines.join('\n\n---\n\n')}`
      : null
  return {
    summary,
    title: run.title,
    cliId: mainSpec?.cliId ?? 'agy',
    model: mainSpec?.model ?? null,
    effort: mainSpec?.effort ?? null,
    workspaceDir: run.repoPath
  }
}
