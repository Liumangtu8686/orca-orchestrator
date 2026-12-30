import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { subscribeStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-subscriptions'
import type {
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../../shared/agent-session/agent-session-wire'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionSendBody
} from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  createSoloLiveTextReader,
  foldStructuredJournalItems,
  mergeSoloSnapshot,
  projectStructuredJournal,
  sessionIdFromNativeJournal,
  soloSubscribeParams,
  soloSubscriptionStillCovers
} from '../../../../../shared/workflow/structured-session-projection'
import { formatFriendlyWorkflowError } from '../../../../../shared/workflow/workflow-error-copy'
import type {
  SoloThreadSegmentRecord,
  SoloThreadSnapshot
} from '../../../../../shared/workflow/workflow-phase6d-types'

const LOCAL: RuntimeClientTarget = { kind: 'local' }

type LiveSoloSub = {
  sessionId: string
  gen: number
  closed: boolean
  hydrated: boolean
  reopenScheduled: boolean
  fence: number | null
  settledKey: string | null
  appendEnabled: boolean
  activityText: string | null
  readDeltas: ReturnType<typeof createSoloLiveTextReader>
  fold: Map<string, AgentJournalRenderItem>
  submissions: AgentJournalSubmission[]
  segment: SoloThreadSegmentRecord
  unsub: () => void
  getSnapshot: () => SoloThreadSnapshot | undefined
  publish: (snapshot: SoloThreadSnapshot) => void
  onSettled: (update: {
    status: 'idle' | 'error' | 'interrupted'
    message?: string
    detail?: string | null
  }) => void
}

const lives = new Map<string, LiveSoloSub>()

function operationId(): string {
  return createStructuredAgentSessionOperationId(createNonSecureContextUuid)
}

function errorText(err: unknown): string {
  if (err instanceof Error) {
    return err.message
  }
  return typeof err === 'string' ? err : JSON.stringify(err)
}

function leaseMoved(err: unknown): boolean {
  return /leaseMoved|agent_session_checkpoint_stale|agent_session_ownership_unknown/.test(
    errorText(err)
  )
}

export function orchestratorSoloFence(threadId: string): number | null {
  return lives.get(threadId)?.fence ?? null
}

export function disposeOrchestratorSoloSubscriptions(): void {
  const threadIds: string[] = []
  for (const threadId of lives.keys()) {
    threadIds.push(threadId)
  }
  for (const threadId of threadIds) {
    dropOrchestratorSoloSubscription(threadId)
  }
}

export function dropOrchestratorSoloSubscription(threadId: string): void {
  const live = lives.get(threadId)
  if (!live) {
    return
  }
  live.gen += 1
  lives.delete(threadId)
  try {
    live.unsub()
  } catch {
    // The host already dropped this subscriber.
  }
}

function publishFold(live: LiveSoloSub): void {
  if (!live.hydrated) {
    return
  }
  const current = live.getSnapshot()
  if (!current) {
    return
  }
  const projected = projectStructuredJournal({
    segment: live.segment,
    items: live.fold.values(),
    submissions: live.submissions,
    activityText: live.activityText
  })
  const older = current.turns.filter((turn) => turn.segmentSeq !== live.segment.seq)
  let thread = current.thread
  if (!projected.activeTurn) {
    const last = projected.turns.at(-1)
    if (last && last.status !== 'running') {
      const status =
        last.status === 'error'
          ? 'error'
          : last.status === 'done' || last.status === 'cancelled'
            ? 'idle'
            : 'interrupted'
      const rawMessage = last.error?.message || 'internal'
      const rawDetail = last.error?.detail ?? null
      thread = {
        ...thread,
        lastStatus: status,
        lastError:
          status === 'idle'
            ? null
            : (last.error ?? {
                code: status === 'interrupted' ? 'INTERRUPTED' : 'INTERNAL_ERROR',
                message: formatFriendlyWorkflowError(rawMessage, thread.cliId).message,
                detail: rawDetail,
                recoverable: true
              })
      }
      const key = `${last.turnId}:${status}`
      if (live.settledKey !== key) {
        live.settledKey = key
        live.onSettled({ status, message: rawMessage, detail: rawDetail })
      }
    }
  }
  live.publish(
    mergeSoloSnapshot(current, {
      ...current,
      thread,
      turns: [...older, ...projected.turns],
      activeTurn: projected.activeTurn
    })
  )
}

function noteActivity(live: LiveSoloSub, event: AgentSessionSubscribeEvent): void {
  if (event.type === 'end' || !('activity' in event) || event.activity === undefined) {
    return
  }
  live.activityText = event.activity?.text ?? null
}

function applyEvent(live: LiveSoloSub, threadId: string, event: AgentSessionSubscribeEvent): void {
  const read = live.readDeltas(event)
  if (!read) {
    live.appendEnabled = false
    live.readDeltas = (next) => next
    reopenSoloSubscription(threadId, live)
    return
  }
  noteActivity(live, read)
  if (read.type === 'end') {
    return
  }
  if (read.type === 'snapshot' || read.type === 'reset') {
    live.fold = foldStructuredJournalItems(null, { replace: true, items: read.page.items })
    live.submissions = read.page.submissions
    live.fence = read.fence
    live.hydrated = true
  } else if (read.type === 'batch') {
    live.fold = foldStructuredJournalItems(live.fold, {
      replace: false,
      items: read.batch.items,
      removedItemIds: read.batch.removedItemIds
    })
    live.submissions = read.batch.submissions
    if (typeof read.fence === 'number') {
      live.fence = read.fence
    }
    live.hydrated = true
  }
  publishFold(live)
}

function reopenSoloSubscription(threadId: string, live: LiveSoloSub): void {
  live.gen += 1
  try {
    live.unsub()
  } catch {
    // The host already dropped this subscriber.
  }
  listen(threadId, live)
}

function listen(threadId: string, live: LiveSoloSub): void {
  const gen = live.gen
  const sessionId = live.sessionId
  void subscribeStructuredAgentSession(
    LOCAL,
    soloSubscribeParams(sessionId, live.appendEnabled),
    (event) => {
      const current = lives.get(threadId)
      if (current === live && current.gen === gen) {
        applyEvent(current, threadId, event)
      }
    },
    () => {},
    () => {
      const current = lives.get(threadId)
      if (!current || current !== live || current.gen !== gen || current.reopenScheduled) {
        return
      }
      current.closed = true
      current.reopenScheduled = true
      setTimeout(() => {
        const still = lives.get(threadId)
        if (!still || still !== live || still.gen !== gen) {
          return
        }
        still.reopenScheduled = false
        listen(threadId, still)
      }, 400)
    }
  )
    .then((handle) => {
      const current = lives.get(threadId)
      if (!current || current !== live || current.gen !== gen) {
        handle.unsubscribe()
        return
      }
      current.unsub = handle.unsubscribe
      current.closed = false
    })
    .catch(() => {
      live.closed = true
    })
}

/** Keeps the native subscriber across canvas switches. A new session id replaces it. */
export function retainOrchestratorSoloSubscription(input: {
  threadId: string
  segment: SoloThreadSegmentRecord
  getSnapshot: () => SoloThreadSnapshot | undefined
  publish: (snapshot: SoloThreadSnapshot) => void
  onSettled: LiveSoloSub['onSettled']
}): void {
  const sessionId = sessionIdFromNativeJournal(input.segment.journalRelPath)
  if (!sessionId) {
    return
  }
  const current = lives.get(input.threadId)
  if (current && soloSubscriptionStillCovers(current, sessionId)) {
    current.getSnapshot = input.getSnapshot
    current.publish = input.publish
    current.onSettled = input.onSettled
    current.segment = input.segment
    publishFold(current)
    return
  }
  if (current) {
    dropOrchestratorSoloSubscription(input.threadId)
  }
  const live: LiveSoloSub = {
    sessionId,
    gen: 1,
    closed: false,
    hydrated: false,
    reopenScheduled: false,
    fence: null,
    settledKey: null,
    appendEnabled: true,
    activityText: null,
    readDeltas: createSoloLiveTextReader(),
    fold: new Map(),
    submissions: [],
    segment: input.segment,
    unsub: () => {},
    getSnapshot: input.getSnapshot,
    publish: input.publish,
    onSettled: input.onSettled
  }
  lives.set(input.threadId, live)
  listen(input.threadId, live)
}

async function readFence(sessionId: string): Promise<number | null> {
  const history = await callStructuredAgentSession<AgentSessionHistoryResult>(
    LOCAL,
    'agentSession.history',
    { sessionId, direction: 'tail', limit: 1 }
  )
  return history.page.fence ?? (history.ok ? null : (history.fence ?? null))
}

async function sendOnce(
  sessionId: string,
  runtimeFence: number | null,
  text: string,
  attachments: readonly { sourcePath: string }[]
): Promise<void> {
  const mutation = structuredAgentSessionMessageSendMutation({
    sessionId,
    clientOperationId: operationId(),
    expectedRuntimeFence: runtimeFence,
    body: structuredAgentSessionSendBody(
      text,
      attachments.map((attachment) => ({
        path: attachment.sourcePath,
        previewUri: attachment.sourcePath
      }))
    )
  })
  await callStructuredAgentSession(LOCAL, 'agentSession.send', mutation)
}

export async function sendOrchestratorNativeTurn(input: {
  threadId: string
  sessionId: string
  runtimeFence: number | null
  text: string
  attachments: readonly { sourcePath: string }[]
}): Promise<{ ok: true } | { ok: false; message: string; detail: string | null }> {
  const fence = orchestratorSoloFence(input.threadId) ?? input.runtimeFence
  try {
    await sendOnce(input.sessionId, fence, input.text, input.attachments)
    return { ok: true }
  } catch (err) {
    if (!leaseMoved(err)) {
      const raw = errorText(err)
      return {
        ok: false,
        message: formatFriendlyWorkflowError(raw, null).message,
        detail: raw
      }
    }
  }
  try {
    const nextFence = await readFence(input.sessionId)
    await sendOnce(input.sessionId, nextFence, input.text, input.attachments)
    return { ok: true }
  } catch (err) {
    const raw = errorText(err)
    return { ok: false, message: formatFriendlyWorkflowError(raw, null).message, detail: raw }
  }
}

function envelope(
  sessionId: string,
  runtimeFence: number | null,
  method: string,
  fields: Record<string, unknown>
) {
  return {
    sessionId,
    clientOperationId: operationId(),
    expectedRuntimeFence: runtimeFence,
    payloadFingerprint: structuredAgentSessionPayloadFingerprint({ method, sessionId, fields })
  }
}

export async function cancelOrchestratorNativeTurn(input: {
  threadId: string
  sessionId: string
  runtimeFence: number | null
  prompt?: { itemId: string; expectedRevision: number }
}): Promise<boolean> {
  const fence = orchestratorSoloFence(input.threadId) ?? input.runtimeFence
  const fields = input.prompt ? { prompt: input.prompt } : {}
  try {
    await callStructuredAgentSession(LOCAL, 'agentSession.cancel', {
      envelope: envelope(input.sessionId, fence, 'agentSession.cancel', fields),
      ...fields
    })
    return true
  } catch {
    return false
  }
}

export async function respondOrchestratorNativePrompt(input: {
  threadId: string
  sessionId: string
  runtimeFence: number | null
  approvalId: string
  kind: 'permission' | 'question'
  decision: 'allow_once' | 'reject_once' | 'cancel' | 'select_option'
  optionId?: string
  options: readonly { id: string; kind?: string }[]
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const at = input.approvalId.lastIndexOf('@')
  const itemId = at > 0 ? input.approvalId.slice(0, at) : ''
  const revision = Number(input.approvalId.slice(at + 1))
  if (!itemId || !Number.isInteger(revision) || revision <= 0) {
    return { ok: false, message: '审批卡片已经失效，请等待新的请求。' }
  }
  if (input.decision === 'cancel') {
    const cancelled = await cancelOrchestratorNativeTurn({
      threadId: input.threadId,
      sessionId: input.sessionId,
      runtimeFence: input.runtimeFence,
      prompt: { itemId, expectedRevision: revision }
    })
    return cancelled ? { ok: true } : { ok: false, message: '没能取消这次审批。' }
  }
  const optionId =
    input.decision === 'select_option'
      ? (input.optionId ?? null)
      : input.decision === 'allow_once'
        ? (input.options.find((option) => option.kind === 'allow_once')?.id ??
          input.options[0]?.id ??
          null)
        : (input.options.find((option) => option.kind === 'reject_once')?.id ??
          input.options.find((option) => option.kind === 'reject_always')?.id ??
          null)
  if (!optionId) {
    return { ok: false, message: '这条审批没有可点的选项。' }
  }
  const kind = input.kind === 'question' ? 'question' : 'approval'
  const method = `agentSession.respondTo:${kind}`
  const fields = { itemId, expectedRevision: revision, optionId }
  try {
    await callStructuredAgentSession(
      LOCAL,
      kind === 'question' ? 'agentSession.respondToQuestion' : 'agentSession.respondToApproval',
      {
        envelope: envelope(
          input.sessionId,
          orchestratorSoloFence(input.threadId) ?? input.runtimeFence,
          method,
          fields
        ),
        ...fields
      }
    )
    return { ok: true }
  } catch (err) {
    return { ok: false, message: formatFriendlyWorkflowError(errorText(err), null).message }
  }
}
