import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  computeContextWatermark,
  formatCompactTokenCount
} from '../../../../../shared/workflow/cli-context-limits'
import type { WorkflowRunSnapshot } from '../../../../../shared/workflow/workflow-types'
import { setWorkflowRpcTransport, type WorkflowRpcTransport } from '../rpc/workflow-rpc-client'
import {
  buildDagCreateParams,
  createDefaultDraft,
  createDraftNode,
  resolveEmptyDispatchFallback
} from '../store/orchestrator-draft-helpers'
import { applyWorkflowEventToBundle } from '../store/orchestrator-event-reducer'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'

afterEach(() => {
  setWorkflowRpcTransport(null)
  useWorkflowOrchestratorStore.getState().resetForTests()
})

describe('Phase 5A frontend: shell fallback title, Run Board actions, event sync & watermark helpers', () => {
  it('uses command snippet for empty-input single shell node with default title, preserving custom title', () => {
    const defaultDraft = createDefaultDraft('dag_workflow', 'codex')
    defaultDraft.stages = [
      {
        stageId: 'st_default_shell',
        edgeTransferMode: 'summary_diff',
        nodes: [
          createDraftNode('shell', {
            prompt: 'node -v && echo OK\necho second line'
          })
        ]
      }
    ]
    const fb1 = resolveEmptyDispatchFallback(defaultDraft, '')
    expect(fb1.fallbackTitle).toBe('node -v && echo OK')
    expect(buildDagCreateParams(defaultDraft, '').title).toBe('node -v && echo OK')

    // Long command snippet truncates to 36 chars
    defaultDraft.stages[0].nodes[0].prompt =
      'pnpm vitest run --config config/vitest.config.ts src/main/runtime/workflow'
    expect(resolveEmptyDispatchFallback(defaultDraft, '').fallbackTitle).toHaveLength(36)

    // Custom title is preserved intact
    const customDraft = createDefaultDraft('dag_workflow', 'codex')
    customDraft.stages = [
      {
        stageId: 'st_custom_shell',
        edgeTransferMode: 'summary_diff',
        nodes: [
          createDraftNode('shell', {
            title: '全量回归门禁',
            prompt: 'pnpm test'
          })
        ]
      }
    ]
    expect(resolveEmptyDispatchFallback(customDraft, '').fallbackTitle).toBe('全量回归门禁')
  })

  it('loads, appends, updates Run Board entries and compacts single-chat context via store actions', async () => {
    const entries = [
      {
        id: 'brd_1',
        runId: 'run_board0001',
        kind: 'contract' as const,
        authorNodeId: 'n1',
        authorLabel: '架构',
        content: '保持 API 兼容',
        artifactPath: null,
        artifactMime: null,
        pinned: true,
        createdAt: '2026-01-01T00:00:00.000Z'
      }
    ]
    const transport: WorkflowRpcTransport = {
      call: vi.fn(async (method, params) => {
        if (method === 'workflow.run.getBoard') {
          return {
            runId: 'run_board0001',
            boardPath: 'C:/Users/test/.orca-wf/p/runs/run_board0001/board.md',
            artifactsDir: 'C:/Users/test/.orca-wf/p/runs/run_board0001/artifacts',
            entries: [...entries]
          } as never
        }
        if (method === 'workflow.run.appendBoardEntry') {
          const p = params as { kind: 'note'; content: string; pinned?: boolean }
          const added = {
            id: 'brd_2',
            runId: 'run_board0001',
            kind: p.kind,
            authorNodeId: null,
            authorLabel: '人工补充',
            content: p.content,
            artifactPath: null,
            artifactMime: null,
            pinned: Boolean(p.pinned),
            createdAt: '2026-01-01T00:01:00.000Z'
          }
          entries.push(added as never)
          return { ok: true, data: { entry: added, boardPath: 'board.md' } } as never
        }
        if (method === 'workflow.run.updateBoardEntry') {
          return { ok: true, data: { deleted: true } } as never
        }
        if (method === 'workflow.chat.compactContext') {
          return {
            ok: true,
            data: {
              runId: 'run_chat0001',
              nodeId: 'chat_main',
              summary: '精简摘要',
              compactedTurnCount: 4,
              contextReset: true
            }
          } as never
        }
        if (method === 'workflow.run.readSnapshot') {
          return null as never
        }
        if (method === 'workflow.node.readDetail') {
          return null as never
        }
        return { ok: true, data: {} } as never
      }),
      subscribeEvents: vi.fn(async () => ({ unsubscribe: () => {} }))
    }
    setWorkflowRpcTransport(transport)

    const store = useWorkflowOrchestratorStore.getState()
    const loaded = await store.loadRunBoard('run_board0001')
    expect(loaded?.entries).toHaveLength(1)

    const addedOk = await useWorkflowOrchestratorStore.getState().appendBoardEntry({
      runId: 'run_board0001',
      kind: 'note',
      content: '不要修改迁移脚本'
    })
    expect(addedOk).toBe(true)
    expect(useWorkflowOrchestratorStore.getState().boardByRunId.run_board0001.entries).toHaveLength(
      2
    )

    const compactedOk = await useWorkflowOrchestratorStore
      .getState()
      .compactChatContext('run_chat0001')
    expect(compactedOk).toBe(true)
    expect(useWorkflowOrchestratorStore.getState().notice?.tone).toBe('success')
  })

  it('flags shouldRefreshBoard on run.board_updated events and computes watermark tiers accurately', () => {
    const mockSnap = {
      latestSeq: 5,
      pendingInjections: [],
      nodes: [],
      run: {
        runId: 'run_evt0001',
        sessionId: 'sess_evt0001',
        threadId: 'run_evt0001',
        roundIndex: 1,
        title: 'Test',
        mode: 'dag_workflow',
        repoPath: null,
        baseRef: null,
        baseCommitSha: null,
        concurrencyLimit: 1,
        state: 'Running',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        spec: {
          schemaVersion: '1.1.0',
          sessionId: 'sess_evt0001',
          runId: 'run_evt0001',
          title: 'Test',
          mode: 'dag_workflow',
          repoPath: null,
          baseRef: null,
          concurrencyLimit: 1,
          globalConstraints: [],
          nodes: [],
          edges: []
        }
      }
    } as WorkflowRunSnapshot

    const outcome = applyWorkflowEventToBundle(
      { snapshot: mockSnap, lastSeq: 5, liveLogsByNode: {}, activities: [] },
      {
        seq: 6,
        runId: 'run_evt0001',
        type: 'run.board_updated',
        payload: { count: 3 },
        createdAt: '2026-01-01T00:00:05.000Z'
      }
    )
    expect(outcome.shouldRefreshBoard).toBe(true)
    expect(outcome.bundle.lastSeq).toBe(6)

    expect(
      computeContextWatermark({ inputTokens: 20_000, contextUsedTokens: 20_000 }, 'gpt-6-luna')
    ).toMatchObject({ level: 'normal', windowTokens: 272_000 })
    expect(formatCompactTokenCount(1800)).toBe('1.8K')
  })
})
