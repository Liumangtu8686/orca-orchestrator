import type { AgentSessionSubscribeEvent } from '../agent-session/agent-session-wire'
import type { AgentSessionContextUsage } from '../agent-session/conversation-context/agent-session-context-usage'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../agent-session/journal/agent-session-journal-types'
import { createAgentSessionTextAppendReader } from '../agent-session/view/live-read/agent-session-text-append'
import { STOP_NOTE_CANCELLATION_REQUESTED } from '../agent-session/view/structured-agent-session-stop-note-identity'
import type { NativeChatBlock } from '../native-chat/native-chat-types'
import { formatFriendlyWorkflowError, publicSoloErrorDetail } from './workflow-error-copy'
import type {
  SoloActiveTurnSnapshot,
  SoloJournalTurnRecord,
  SoloPendingApproval,
  SoloThreadError,
  SoloThreadSegmentRecord,
  SoloThreadSnapshot,
  SoloToolActionSummary,
  SoloTurnUsage
} from './workflow-phase6d-types'

/** Separates a compact handoff prefix from the words the person actually typed. */
export const ORCHESTRATOR_HANDOFF_MARK = '\n<<orca-handoff>>\n'

const EMPTY_USAGE: SoloTurnUsage = {
  inputTokens: null,
  outputTokens: null,
  contextUsedTokens: null,
  contextWindowTokens: null
}

export function nativeJournalPointer(sessionId: string): string {
  return `native:${sessionId}`
}

export function sessionIdFromNativeJournal(relPath: string): string | null {
  return relPath.startsWith('native:') ? relPath.slice('native:'.length) : null
}

/** Same session still has a live subscriber, so a canvas remount must not drop it. */
export function soloSubscriptionStillCovers(
  current: { sessionId: string; closed: boolean } | null,
  sessionId: string
): boolean {
  return Boolean(current && !current.closed && current.sessionId === sessionId)
}

export function foldStructuredJournalItems(
  previous: ReadonlyMap<string, AgentJournalRenderItem> | null,
  update: {
    replace: boolean
    items: readonly AgentJournalRenderItem[]
    removedItemIds?: readonly string[]
  }
): Map<string, AgentJournalRenderItem> {
  const next = update.replace ? new Map<string, AgentJournalRenderItem>() : new Map(previous ?? [])
  for (const id of update.removedItemIds ?? []) {
    next.delete(id)
  }
  for (const item of update.items) {
    const prior = next.get(item.itemId)
    if (!prior || item.revision >= prior.revision) {
      next.set(item.itemId, item)
    }
  }
  return next
}

type Draft = {
  turnId: string
  userMessage: string
  assistantParts: string[]
  thinkingParts: string[]
  thinkingStartedMs: number | null
  assistantStartedMs: number | null
  tools: Map<string, SoloToolActionSummary>
  usage: SoloTurnUsage
  startedAt: string
  completedAt: string | null
  durationMs: number
  status: SoloJournalTurnRecord['status']
  error: SoloThreadError | null
  pending: SoloPendingApproval | null
}

export type ProjectedStructuredSolo = {
  turns: SoloJournalTurnRecord[]
  activeTurn: SoloActiveTurnSnapshot | null
  error: SoloThreadError | null
}

function ordered(items: Iterable<AgentJournalRenderItem>): AgentJournalRenderItem[] {
  return [...items].sort(
    (a, b) =>
      a.sequence - b.sequence ||
      (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0) ||
      a.revision - b.revision
  )
}

function blockText(blocks: readonly NativeChatBlock[]): string {
  return blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('')
}

function scrubAssistant(text: string): string {
  const trimmed = text.trim()
  if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && /jsonrpc|session_id/i.test(trimmed)) {
    return ''
  }
  return text.replace(/"?session_?id"?\s*[:=]\s*"?[\w:-]+"?/gi, '')
}

function displayUser(text: string): string {
  const at = text.lastIndexOf(ORCHESTRATOR_HANDOFF_MARK)
  return (at !== -1 ? text.slice(at + ORCHESTRATOR_HANDOFF_MARK.length) : text).trim()
}

function friendlyError(raw: string, cliId: string): SoloThreadError {
  const formatted = formatFriendlyWorkflowError(raw || 'internal', cliId)
  return {
    code: 'INTERNAL_ERROR',
    message: formatted.message,
    detail: publicSoloErrorDetail(raw),
    recoverable: true
  }
}

function usageOf(usage: AgentSessionContextUsage | undefined): SoloTurnUsage {
  const used = usage?.used
  if (used?.kind === 'report') {
    return {
      inputTokens: null,
      outputTokens: null,
      contextUsedTokens: used.usedTokens,
      contextWindowTokens: used.windowTokens ?? usage?.window?.tokens ?? null
    }
  }
  if (used?.kind === 'estimate') {
    return {
      inputTokens: used.usage.inputTokens,
      outputTokens: used.usage.outputTokens,
      contextUsedTokens: null,
      contextWindowTokens: usage?.window?.tokens ?? null
    }
  }
  return { ...EMPTY_USAGE }
}

function blankDraft(turnId: string, startedAt: string): Draft {
  return {
    turnId,
    userMessage: '',
    assistantParts: [],
    thinkingParts: [],
    thinkingStartedMs: null,
    assistantStartedMs: null,
    tools: new Map(),
    usage: { ...EMPTY_USAGE },
    startedAt,
    completedAt: null,
    durationMs: 0,
    status: 'running',
    error: null,
    pending: null
  }
}

function assistantText(draft: Draft): string {
  return draft.assistantParts
    .map((part) => part.trim())
    .filter(Boolean)
    .join('\n')
}

function thinkingTextOf(draft: Draft): string {
  return draft.thinkingParts.filter(Boolean).join('\n')
}

function thinkingMsOf(draft: Draft): number {
  if (draft.thinkingStartedMs === null) {
    return 0
  }
  const end = draft.assistantStartedMs ?? draft.thinkingStartedMs
  return Math.max(0, end - draft.thinkingStartedMs)
}

function toRecord(draft: Draft, segment: SoloThreadSegmentRecord): SoloJournalTurnRecord {
  const thinkingText = thinkingTextOf(draft)
  return {
    turnId: draft.turnId,
    clientTurnId: draft.turnId,
    segmentSeq: segment.seq,
    cliId: segment.cliId,
    model: segment.model,
    effort: segment.effort,
    userMessage: draft.userMessage,
    attachments: [],
    assistantText: assistantText(draft),
    toolActions: [...draft.tools.values()],
    usage: draft.usage,
    durationMs: draft.durationMs,
    status: draft.status,
    error: draft.error,
    createdAt: draft.startedAt,
    completedAt: draft.completedAt,
    ...(thinkingText ? { thinkingText, thinkingMs: thinkingMsOf(draft) } : {})
  }
}

function toActive(
  draft: Draft,
  segment: SoloThreadSegmentRecord,
  activityText: string | null
): SoloActiveTurnSnapshot {
  return {
    turnId: draft.turnId,
    clientTurnId: draft.turnId,
    segmentSeq: segment.seq,
    cliId: segment.cliId,
    model: segment.model,
    effort: segment.effort,
    userMessage: draft.userMessage,
    attachments: [],
    assistantText: assistantText(draft),
    toolActions: [...draft.tools.values()],
    usage: draft.usage,
    status: draft.pending ? 'waiting_approval' : 'running',
    pendingApproval: draft.pending,
    startedAt: draft.startedAt,
    seq: 0,
    thinkingText: thinkingTextOf(draft),
    thinkingStartedAt:
      draft.thinkingStartedMs === null ? null : new Date(draft.thinkingStartedMs).toISOString(),
    thinkingMs: thinkingMsOf(draft),
    activityText
  }
}

/** Maps one native journal onto the solo bubbles. Text is absolute, not a delta. */
export function projectStructuredJournal(input: {
  segment: SoloThreadSegmentRecord
  items: Iterable<AgentJournalRenderItem>
  submissions?: readonly AgentJournalSubmission[]
  activityText?: string | null
}): ProjectedStructuredSolo {
  const drafts: Draft[] = []
  let current: Draft | null = null
  const ensure = (startedAt: string): Draft => {
    if (current) {
      return current
    }
    current = blankDraft(`turn_${input.segment.seq}`, startedAt)
    drafts.push(current)
    return current
  }

  for (const item of ordered(input.items)) {
    const body = item.body
    const startedAt = new Date(item.observedAt).toISOString()
    if (body.kind === 'message') {
      if (body.role === 'system') {
        continue
      }
      const text = blockText(body.blocks)
      if (body.role === 'reasoning') {
        const thought = scrubAssistant(text)
        if (thought) {
          const draft = ensure(startedAt)
          if (draft.thinkingStartedMs === null) {
            draft.thinkingStartedMs = item.observedAt
          }
          draft.thinkingParts.push(thought)
        }
        continue
      }
      if (body.role === 'user') {
        current = blankDraft(item.itemId, startedAt)
        current.userMessage = displayUser(text)
        drafts.push(current)
      } else if (body.role === 'assistant') {
        const draft = ensure(startedAt)
        const visible = scrubAssistant(text)
        if (visible.trim() && draft.assistantStartedMs === null) {
          draft.assistantStartedMs = item.observedAt
        }
        draft.assistantParts.push(visible)
      }
      continue
    }
    if (body.kind === 'tool-call') {
      const id = body.callId ?? item.itemId
      ensure(startedAt).tools.set(id, {
        toolCallId: id,
        label: body.name,
        status: body.state === 'failed' ? 'failed' : body.state === 'completed' ? 'done' : 'running'
      })
      continue
    }
    if (body.kind === 'approval' || body.kind === 'question') {
      const draft = ensure(startedAt)
      if (body.resolution.state !== 'pending') {
        if (draft.pending?.approvalId.startsWith(`${item.itemId}@`)) {
          draft.pending = null
        }
        continue
      }
      draft.pending = {
        approvalId: `${item.itemId}@${item.revision}`,
        threadId: input.segment.threadId,
        turnId: draft.turnId,
        kind: body.kind === 'question' ? 'question' : 'permission',
        title: body.kind === 'question' ? body.question : body.title,
        detail: body.kind === 'approval' ? (body.detail ?? body.description ?? '') : '',
        options: body.options.map((option) => ({
          id: option.id,
          label: option.label,
          ...(option.intent ? { kind: option.intent } : {})
        })),
        createdAt: startedAt
      }
      continue
    }
    if (body.kind === 'turn') {
      const draft = ensure(startedAt)
      draft.usage = usageOf(body.contextUsage)
      if (typeof body.durationMs === 'number') {
        draft.durationMs = body.durationMs
      }
      if (body.startedAt) {
        draft.startedAt = new Date(body.startedAt).toISOString()
      }
      if (body.completedAt) {
        draft.completedAt = new Date(body.completedAt).toISOString()
      }
      if (body.state === 'interrupted') {
        draft.status = 'interrupted'
      } else if (body.outcome === 'cancellation') {
        draft.status = 'cancelled'
      } else if (body.outcome === 'failure' || body.state === 'unverifiable') {
        draft.status = 'error'
        draft.error ??= friendlyError('internal', input.segment.cliId)
      } else if (body.state === 'completed') {
        draft.status = 'done'
      }
      continue
    }
    if (body.kind === 'status') {
      const draft = ensure(startedAt)
      if ('failure' in body && body.failure) {
        const raw = 'text' in body && typeof body.text === 'string' ? body.text : 'internal'
        draft.error = friendlyError(raw, input.segment.cliId)
        draft.status = 'error'
      } else if (body.orcaStop || body.text === STOP_NOTE_CANCELLATION_REQUESTED) {
        draft.status = 'cancelled'
        draft.pending = null
      }
    }
  }

  for (const submission of input.submissions ?? []) {
    if (submission.dispatchState !== 'rejected') {
      continue
    }
    const draft = current ?? ensure(new Date(submission.submittedAt).toISOString())
    if (draft.status === 'running' && !assistantText(draft)) {
      if (submission.reason === 'provider_cancelled_before_start') {
        draft.status = 'cancelled'
        draft.pending = null
      } else {
        draft.status = 'error'
        draft.error = friendlyError(submission.reason ?? 'internal', input.segment.cliId)
      }
    }
  }

  const turns: SoloJournalTurnRecord[] = []
  let active: Draft | null = null
  let error: SoloThreadError | null = null
  for (const draft of drafts) {
    if (draft.status === 'running') {
      active = draft
      continue
    }
    if (draft.error) {
      error = draft.error
    }
    turns.push(toRecord(draft, input.segment))
  }
  return {
    turns,
    activeTurn: active ? toActive(active, input.segment, input.activityText ?? null) : null,
    error
  }
}

/** Keeps an in-flight bubble and its approval card when a history read is behind the live fold. */
export function mergeSoloSnapshot(
  local: SoloThreadSnapshot | null | undefined,
  incoming: SoloThreadSnapshot
): SoloThreadSnapshot {
  const localActive = local?.activeTurn
  if (!localActive) {
    return incoming
  }
  if (incoming.activeTurn) {
    const pending = incoming.activeTurn.pendingApproval ?? localActive.pendingApproval
    if (!pending || incoming.activeTurn.pendingApproval) {
      return incoming
    }
    return {
      ...incoming,
      activeTurn: { ...incoming.activeTurn, pendingApproval: pending, status: 'waiting_approval' }
    }
  }
  const userLanded = incoming.turns.some(
    (turn) =>
      turn.segmentSeq === localActive.segmentSeq && turn.userMessage === localActive.userMessage
  )
  return userLanded ? incoming : { ...incoming, activeTurn: localActive }
}

/** Asks the host for ACP text deltas instead of waiting for the journaled turn body. */
export const SOLO_LIVE_SUBSCRIBE_CAPABILITIES = { textAppend: 1, toolOutputAppend: 1 } as const

export function createSoloLiveTextReader(): (
  event: AgentSessionSubscribeEvent
) => AgentSessionSubscribeEvent | null {
  return createAgentSessionTextAppendReader({ toolOutputAppend: 1 })
}

export function soloSubscribeParams(
  sessionId: string,
  liveDeltas: boolean
): { sessionId: string; capabilities?: typeof SOLO_LIVE_SUBSCRIBE_CAPABILITIES } {
  return liveDeltas ? { sessionId, capabilities: SOLO_LIVE_SUBSCRIBE_CAPABILITIES } : { sessionId }
}
