import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { applyAgentSessionRecordCommand } from '../../../agent-session/records/agent-session-record-command'
import { agentSessionRecordFixture } from '../../../../native-chat/testing/agent-session-record-test-fixture'
import { sendingTextAppends } from '../../../../../shared/agent-session/view/live-read/agent-session-text-append'
import {
  SOLO_LIVE_SUBSCRIBE_CAPABILITIES,
  createSoloLiveTextReader,
  foldStructuredJournalItems,
  mergeSoloSnapshot,
  projectStructuredJournal,
  soloSubscribeParams,
  soloSubscriptionStillCovers
} from '../../../../../shared/workflow/structured-session-projection'
import type {
  SoloJournalTurnRecord,
  SoloThreadSegmentRecord,
  SoloThreadSnapshot
} from '../../../../../shared/workflow/workflow-phase6d-types'
import { WorkflowDb } from '../../db/workflow-db'
import {
  OrchestratorNativeSoloService,
  type SoloNativeHost
} from '../orchestrator-native-solo-service'
import type { OrchestratorSessionOpenInput } from '../orchestrator-structured-session'
import { resolveSoloSafeCwd, selectOrchestratorLaunch } from '../solo-workspace'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-structured-solo-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

function hostDouble(): SoloNativeHost & {
  opened: OrchestratorSessionOpenInput[]
  deleted: string[]
  turns: Map<string, SoloJournalTurnRecord[]>
} {
  const opened: OrchestratorSessionOpenInput[] = []
  const deleted: string[] = []
  const turns = new Map<string, SoloJournalTurnRecord[]>()
  let n = 0
  return {
    opened,
    deleted,
    turns,
    openSession: async (input) => {
      opened.push(input)
      n += 1
      return {
        ok: true,
        sessionId: `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`,
        runtimeFence: 4
      }
    },
    deleteSession: async (sessionId) => {
      deleted.push(sessionId)
    },
    readNativeTurns: async (segment) => turns.get(segment.nativeSessionId) ?? []
  }
}

function doneTurn(over: Partial<SoloJournalTurnRecord> = {}): SoloJournalTurnRecord {
  return {
    turnId: 'turn_1',
    clientTurnId: 'turn_1',
    segmentSeq: 1,
    cliId: 'grok',
    model: 'grok-4.7',
    effort: 'low',
    userMessage: '你好',
    attachments: [],
    assistantText: '收到',
    toolActions: [{ toolCallId: 'read', label: 'read', status: 'done' }],
    usage: { inputTokens: 3, outputTokens: 2, contextUsedTokens: null, contextWindowTokens: null },
    durationMs: 20,
    status: 'done',
    error: null,
    createdAt: '2026-12-29T00:00:00.000Z',
    completedAt: '2026-12-29T00:00:01.000Z',
    ...over
  }
}

function segment(threadId: string): SoloThreadSegmentRecord {
  return {
    threadId,
    seq: 1,
    nativeSessionId: 'sess',
    cliId: 'cursor',
    model: 'gpt-5.6-luna',
    effort: 'medium',
    workspaceDir: null,
    journalRelPath: 'native:sess',
    createdAt: '2026-12-29T00:00:00.000Z'
  }
}

function item(
  body: AgentJournalRenderItem['body'],
  sequence: number,
  itemId: string
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 2,
    sequence,
    observedAt: 1_700_000_000_000,
    body
  } as AgentJournalRenderItem
}

describe('orchestrator structured solo index', () => {
  it('keeps a subscription that already covers the live session and restores a pending approval', () => {
    expect(soloSubscriptionStillCovers({ sessionId: 'sess', closed: false }, 'sess')).toBe(true)
    expect(soloSubscriptionStillCovers({ sessionId: 'sess', closed: true }, 'sess')).toBe(false)
    expect(soloSubscriptionStillCovers({ sessionId: 'other', closed: false }, 'sess')).toBe(false)
    expect(soloSubscriptionStillCovers(null, 'sess')).toBe(false)

    const projected = projectStructuredJournal({
      segment: segment('solo_card'),
      items: [
        item(
          { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '改一下文件' }] },
          1,
          'user-1'
        ),
        item(
          {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: '{"jsonrpc":"2.0","session_id":"leak"}' }]
          },
          2,
          'asst-json'
        ),
        item(
          {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: '准备修改 session_id=leak-2' }]
          },
          3,
          'asst-text'
        ),
        item(
          {
            kind: 'approval',
            title: '允许写入？',
            detail: 'src/a.ts',
            options: [
              { id: 'allow', label: '允许', intent: 'allow_once' },
              { id: 'deny', label: '拒绝', intent: 'reject_once' }
            ],
            resolution: {
              state: 'pending',
              selectedOptionId: null,
              resolvedBy: null,
              resolvedAt: null
            }
          },
          4,
          'apr-1'
        )
      ]
    })
    expect(projected.activeTurn?.status).toBe('waiting_approval')
    expect(projected.activeTurn?.pendingApproval?.approvalId).toBe('apr-1@2')
    expect(projected.activeTurn?.assistantText).toBe('准备修改')
    expect(projected.activeTurn?.assistantText).not.toContain('session_id')
    expect(projected.activeTurn?.assistantText).not.toContain('jsonrpc')

    const base = {
      thread: {
        threadId: 'solo_card',
        kind: 'structured_session' as const,
        activeNativeSessionId: 'sess',
        runId: null,
        supersededRunId: null,
        title: '改一下文件',
        cliId: 'cursor' as const,
        model: 'gpt-5.6-luna',
        effort: 'medium' as const,
        workspaceDir: null,
        lastStatus: 'idle' as const,
        lastError: null,
        pinned: false,
        createdAt: '2026-12-29T00:00:00.000Z',
        updatedAt: '2026-12-29T00:00:00.000Z'
      },
      segments: [segment('solo_card')],
      turns: [],
      latestSeq: 0
    }
    const withCard: SoloThreadSnapshot = {
      ...base,
      activeTurn: projected.activeTurn
    }
    const lagged: SoloThreadSnapshot = {
      ...base,
      activeTurn: { ...projected.activeTurn!, pendingApproval: null, status: 'running' }
    }
    const restored = mergeSoloSnapshot(withCard, lagged)
    expect(restored.activeTurn?.pendingApproval?.approvalId).toBe('apr-1@2')
    expect(restored.activeTurn?.status).toBe('waiting_approval')
  })

  it('renders ACP text appends and reasoning into the live bubble', () => {
    expect(soloSubscribeParams('sess', true).capabilities).toEqual(SOLO_LIVE_SUBSCRIBE_CAPABILITIES)
    const send = sendingTextAppends((event) => event, { toolOutputAppend: 1 })
    const read = createSoloLiveTextReader()
    const reply = (text: string, revision: number): AgentJournalRenderItem => ({
      itemId: 'reply-live',
      revision,
      sequence: 4,
      observedAt: 1_700_000_000_000,
      turnScope: { kind: 'turn', turnItemId: 'turn-live' },
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
    })
    const opened = read(
      send({
        type: 'snapshot',
        sessionId: 'sess',
        fence: 1,
        page: {
          sessionId: 'sess',
          epoch: 'epoch-1',
          direction: 'before',
          items: [
            item(
              { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '数到三' }] },
              1,
              'user-live'
            ),
            item(
              { kind: 'message', role: 'reasoning', blocks: [{ type: 'text', text: '先想一下' }] },
              2,
              'think-live'
            ),
            item(
              {
                kind: 'tool-call',
                callId: 'tool-1',
                name: 'read',
                input: {},
                state: 'running'
              },
              3,
              'tool-live'
            ),
            reply('一', 1)
          ],
          removedItemIds: [],
          submissions: [],
          window: { oldest: null, newest: null, nextCursor: { epoch: 'epoch-1', sequence: 4 } },
          hasOlder: false,
          hasNewer: false
        }
      })
    )
    const grown = read(
      send({
        type: 'batch',
        sessionId: 'sess',
        batch: {
          cursor: { epoch: 'epoch-1', sequence: 5 },
          items: [reply('一二', 2)],
          removedItemIds: [],
          submissions: []
        }
      })
    )
    expect(opened?.type).toBe('snapshot')
    expect(grown?.type).toBe('batch')
    if (opened?.type !== 'snapshot' || grown?.type !== 'batch') {
      return
    }
    const fold = foldStructuredJournalItems(
      foldStructuredJournalItems(null, { replace: true, items: opened.page.items }),
      { replace: false, items: grown.batch.items, removedItemIds: [] }
    )
    const projected = projectStructuredJournal({
      segment: segment('solo_live'),
      items: fold.values(),
      activityText: '正在思考'
    })
    expect(projected.activeTurn?.assistantText).toBe('一二')
    expect(projected.activeTurn?.thinkingText).toBe('先想一下')
    expect(projected.activeTurn?.thinkingMs).toBe(0)
    expect(projected.activeTurn?.activityText).toBe('正在思考')
    expect(projected.activeTurn?.toolActions[0]?.status).toBe('running')
  })

  it('ends a running turn when the host records Cancellation requested', () => {
    const projected = projectStructuredJournal({
      segment: segment('solo_stop'),
      items: [
        item(
          { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '请从一数到四十' }] },
          1,
          'user-stop'
        ),
        item({ kind: 'status', text: 'Cancellation requested.' }, 2, 'stop:1')
      ]
    })
    expect(projected.activeTurn).toBeNull()
    expect(projected.turns[0]?.status).toBe('cancelled')
    expect(projected.turns[0]?.userMessage).toBe('请从一数到四十')

    const rejected = projectStructuredJournal({
      segment: segment('solo_stop'),
      items: [
        item(
          { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '请从一数到三十' }] },
          1,
          'user-reject'
        )
      ],
      submissions: [
        {
          clientMessageId: 'm1',
          fence: 1,
          payloadFingerprint: 'fp',
          dispatchState: 'rejected',
          providerItemId: null,
          reason: 'provider_cancelled_before_start',
          submittedAt: 1_700_000_000_000,
          resolvedAt: 1_700_000_000_100
        }
      ]
    })
    expect(rejected.activeTurn).toBeNull()
    expect(rejected.turns[0]?.status).toBe('cancelled')
    expect(rejected.error).toBeNull()
  })

  it('stamps orchestrator origin without publishing a classic tab field', () => {
    const record = agentSessionRecordFixture({ sessionId: 'sess-origin-1' })
    const stamped = applyAgentSessionRecordCommand(record, { kind: 'orchestrator-origin', now: 5 })
    expect(stamped.record.origin).toBe('orchestrator')
    expect(stamped.record.updatedAt).toBe(5)
    const again = applyAgentSessionRecordCommand(stamped.record, {
      kind: 'orchestrator-origin',
      now: 9
    })
    expect(again.record.updatedAt).toBe(5)
  })

  it('uses scratch only when no workspace is selected', async () => {
    const root = await makeTempDir()
    const scratch = await resolveSoloSafeCwd(root, null, 'grok')
    expect(scratch.replace(/\\/g, '/')).toContain('/solo-scratch/default')
    const project = join(root, 'repo')
    expect(await resolveSoloSafeCwd(root, project, 'cursor')).toBe(project)
    expect(selectOrchestratorLaunch(null, scratch).launchDirectory).toBe(scratch)
    expect(selectOrchestratorLaunch(project, project)).toEqual({
      worktree: `path:${project}`,
      launchDirectory: null
    })
  })

  it('hands off across CLIs, deletes every native segment, and leaves a new chat sendable', async () => {
    const root = await makeTempDir()
    const db = new WorkflowDb(join(root, 'workflow.sqlite'))
    const solo = new OrchestratorNativeSoloService(db, { runDataRoot: join(root, 'runs') })
    const host = hostDouble()
    const first = await solo.ensureSession(
      {
        message: '你好',
        cliId: 'grok',
        model: 'grok-4.7',
        effort: 'low',
        workspaceDir: null,
        openingTurnId: 'turn_open_1'
      },
      host
    )
    expect(first.ok).toBe(true)
    if (!first.ok) {
      return
    }
    expect(first.data.snapshot.thread.kind).toBe('structured_session')
    expect(host.opened[0]?.workspaceDir).toBeNull()
    expect(first.data.runtimeFence).toBe(4)
    host.turns.set(first.data.sessionId, [doneTurn()])
    const second = await solo.ensureSession(
      {
        threadId: first.data.threadId,
        message: '换个执行器',
        cliId: 'cursor',
        model: 'gpt-5.6-luna',
        effort: 'medium',
        workspaceDir: join(root, 'repo')
      },
      host
    )
    expect(second.ok).toBe(true)
    if (!second.ok) {
      return
    }
    expect(second.data.segmentSeq).toBe(2)
    expect(second.data.handoffPrefix).toContain('你好')
    expect(second.data.handoffPrefix).toContain('收到')
    expect(host.opened[1]?.workspaceDir).toBe(join(root, 'repo'))
    expect(second.data.runtimeFence).toBe(4)
    const again = await solo.ensureSession(
      {
        threadId: first.data.threadId,
        message: '同一会话',
        cliId: 'cursor',
        model: 'gpt-5.6-luna',
        effort: 'medium',
        workspaceDir: join(root, 'repo')
      },
      host
    )
    expect(again.ok).toBe(true)
    if (again.ok) {
      expect(again.data.sessionId).toBe(second.data.sessionId)
      expect(again.data.runtimeFence).toBeNull()
      expect(host.opened).toHaveLength(2)
    }
    const fresh = await solo.ensureSession(
      { message: '新的单聊', cliId: 'grok', model: 'grok-4.7' },
      host
    )
    expect(fresh.ok).toBe(true)
    if (fresh.ok) {
      expect(fresh.data.threadId).not.toBe(first.data.threadId)
    }
    const removed = await solo.deleteThread(first.data.threadId, host)
    expect(removed.ok && removed.data.deleted).toBe(true)
    await vi.waitFor(() => {
      expect(host.deleted.slice().sort()).toEqual(
        [first.data.sessionId, second.data.sessionId].sort()
      )
    })
    expect(await solo.getThread(first.data.threadId, host)).toBeNull()
    db.solo.markTurnOpen(
      fresh.ok ? fresh.data.threadId : 'missing',
      'turn_crashed',
      new Date().toISOString()
    )
    expect(solo.recoverOnStartup()).toBe(1)
    await solo.dispose()
    db.close()
  })
})
