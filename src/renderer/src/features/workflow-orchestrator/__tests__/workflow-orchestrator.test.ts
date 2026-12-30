import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type {
  NodeRuntimeRecord,
  WorkflowEventRecord,
  WorkflowNodeDetailResult,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import {
  setWorkflowRpcTransport,
  type WorkflowEventSubscriptionHandlers,
  type WorkflowEventsSubscribeInput,
  type WorkflowRpcMethod,
  type WorkflowRpcTransport
} from '../rpc/workflow-rpc-client'
import { computeApplyModalUiState, type ApplyPreviewData } from '../components/apply-result-helpers'
import {
  buildDagCreateParams,
  createDefaultDraft,
  groupRunNodesIntoStages,
  hasGitApplyableWorktree
} from '../store/orchestrator-draft-helpers'
import { nodeDetailKey, useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import { getActiveSubscriptionCount } from '../store/orchestrator-subscriptions'

function makeNode(overrides: Partial<NodeRuntimeRecord> = {}): NodeRuntimeRecord {
  return {
    runId: 'run_test1234',
    nodeId: 'chat_main',
    status: 'Idle',
    approvalPhase: null,
    revision: 1,
    attemptSeq: 1,
    attemptId: 'att_1',
    activeExecutionId: null,
    subTurnSeq: 1,
    pendingRunIntent: 'none',
    worktreePath: null,
    worktreeBranch: null,
    workspaceIntegrity: 'clean',
    forced: false,
    consumedInputs: [],
    currentManifestId: null,
    pendingApprovalManifestId: null,
    promptOverride: null,
    nativeSessionId: null,
    usage: { inputTokens: 1200, outputTokens: 240, durationMs: 4200, retryCount: 0 },
    lastError: null,
    attemptStartedAt: null,
    finishedAt: null,
    ...overrides
  }
}

function makeSnapshot(
  mode: 'single_chat' | 'dag_workflow',
  runId = 'run_test1234'
): WorkflowRunSnapshot {
  const isDag = mode === 'dag_workflow'
  const nodesSpec = isDag
    ? [
        {
          nodeId: 'n1_agy',
          title: 'AGI Neo 实现',
          cliId: 'agy' as const,
          customCommandRef: null,
          model: null,
          effort: null,
          prompt: '实现登录模块',
          role: 'executor' as const,
          workspacePolicy: 'isolated_worktree' as const,
          approvalPolicy: 'auto' as const,
          turnTimeoutMs: 300_000,
          hardTimeoutMs: 900_000,
          retryPolicy: { maxAutoRetries: 1, backoffMs: 5000 },
          expectedArtifacts: [],
          contextBudgetBytes: 65_536
        },
        {
          nodeId: 'n2_codex',
          title: 'Codex 审校',
          cliId: 'codex' as const,
          customCommandRef: null,
          model: null,
          effort: null,
          prompt: '审校安全漏洞',
          role: 'reviewer' as const,
          workspacePolicy: 'isolated_worktree' as const,
          approvalPolicy: 'after_run' as const,
          turnTimeoutMs: 300_000,
          hardTimeoutMs: 900_000,
          retryPolicy: { maxAutoRetries: 1, backoffMs: 5000 },
          expectedArtifacts: [],
          contextBudgetBytes: 65_536
        }
      ]
    : [
        {
          nodeId: 'chat_main',
          title: 'Codex 单聊',
          cliId: 'codex' as const,
          customCommandRef: null,
          model: null,
          effort: null,
          prompt: '你好',
          role: 'executor' as const,
          workspacePolicy: 'none' as const,
          approvalPolicy: 'auto' as const,
          turnTimeoutMs: 300_000,
          hardTimeoutMs: 900_000,
          retryPolicy: { maxAutoRetries: 1, backoffMs: 5000 },
          expectedArtifacts: [],
          contextBudgetBytes: 65_536
        }
      ]

  const edges = isDag
    ? [
        {
          edgeId: 'edge_1_n1_n2',
          from: 'n1_agy',
          to: 'n2_codex',
          kind: 'data_and_order' as const,
          transfer: {
            includeGitDiff: true,
            applyPatchToWorkspace: true,
            includeSummary: true,
            artifactNames: [],
            maxDiffBytes: 65_536
          }
        }
      ]
    : []

  return {
    run: {
      runId,
      sessionId: 'sess_test1234',
      threadId: runId,
      roundIndex: 1,
      title: isDag ? 'Auth 重构编排' : '日常单聊',
      mode,
      repoPath: isDag ? 'D:/repo/demo' : null,
      baseRef: isDag ? 'HEAD' : null,
      baseCommitSha: isDag ? 'a'.repeat(40) : null,
      concurrencyLimit: 2,
      state: 'Running',
      spec: {
        schemaVersion: '1.1.0',
        sessionId: 'sess_test1234',
        runId,
        title: isDag ? 'Auth 重构编排' : '日常单聊',
        mode,
        repoPath: isDag ? 'D:/repo/demo' : null,
        baseRef: isDag ? 'HEAD' : null,
        concurrencyLimit: 2,
        globalConstraints: [],
        nodes: nodesSpec,
        edges
      },
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z'
    },
    nodes: isDag
      ? [
          makeNode({ runId, nodeId: 'n1_agy', status: 'Done', currentManifestId: 'man_1' }),
          makeNode({ runId, nodeId: 'n2_codex', status: 'Running', revision: 2 })
        ]
      : [makeNode({ runId, nodeId: 'chat_main', status: 'Running' })],
    pendingInjections: [],
    latestSeq: 5
  }
}

describe('Workflow Orchestrator Store & Flows', () => {
  let activeStreams: Map<
    string,
    {
      params: WorkflowEventsSubscribeInput
      handlers: WorkflowEventSubscriptionHandlers
      unsub: ReturnType<typeof vi.fn>
    }
  >
  let callMock: Mock<(method: WorkflowRpcMethod, params: Record<string, unknown>) => unknown>

  beforeEach(() => {
    activeStreams = new Map()
    callMock = vi.fn()
    const transport: WorkflowRpcTransport = {
      call: ((method: WorkflowRpcMethod, params: unknown) =>
        callMock(
          method,
          params as Record<string, unknown>
        )) as unknown as WorkflowRpcTransport['call'],
      subscribeEvents: async (params, handlers) => {
        const unsub = vi.fn(() => {
          activeStreams.delete(params.runId)
        })
        activeStreams.set(params.runId, { params, handlers, unsub })
        return { unsubscribe: unsub }
      }
    }
    setWorkflowRpcTransport(transport)
    useWorkflowOrchestratorStore.getState().resetForTests()
    useWorkflowOrchestratorStore.setState({ consoleOpen: true })
  })

  afterEach(() => {
    useWorkflowOrchestratorStore.getState().resetForTests()
    setWorkflowRpcTransport(null)
  })

  it('runs multi-turn single_chat without Git repo and guards duplicate clicks', async () => {
    const snap = makeSnapshot('single_chat', 'run_chat0001')
    const detail: WorkflowNodeDetailResult = {
      runId: 'run_chat0001',
      nodeId: 'chat_main',
      node: makeNode({ runId: 'run_chat0001', nodeId: 'chat_main', status: 'Done', revision: 2 }),
      manifest: null,
      diff: {
        available: false,
        totalBytes: 0,
        offsetBytes: 0,
        limitBytes: 65_536,
        content: '',
        hasMore: false
      },
      artifactPreviews: [],
      logs: { total: 0, offset: 0, limit: 100, hasMore: false, entries: [] },
      chatTurns: [
        {
          id: 1,
          runId: 'run_chat0001',
          nodeId: 'chat_main',
          attemptSeq: 1,
          subTurnSeq: 1,
          userMessage: '第一轮问题',
          assistantSummary: '第一轮回复',
          createdAt: '2026-12-27T00:00:01.000Z'
        }
      ]
    }

    callMock.mockImplementation(
      async (method: WorkflowRpcMethod, params: Record<string, unknown>) => {
        if (method === 'workflow.run.create') {
          expect(params.mode).toBe('single_chat')
          expect(params.repoPath).toBeNull()
          return { ok: true, data: { snapshot: snap } }
        }
        if (method === 'workflow.run.start') {
          return { ok: true, data: { state: 'Running' } }
        }
        if (method === 'workflow.run.list') {
          return { runs: [], total: 0, limit: 100, offset: 0 }
        }
        if (method === 'workflow.node.readDetail') {
          return detail
        }
        if (method === 'workflow.run.readSnapshot') {
          return { ...snap, nodes: [detail.node], latestSeq: 8 }
        }
        if (method === 'workflow.chat.sendMessage') {
          return {
            ok: true,
            data: {
              injection: {
                injectionId: 'inj_1',
                runId: 'run_chat0001',
                nodeId: 'chat_main',
                attemptSeq: 1,
                instruction: String(params.message),
                mountedFiles: [],
                deliveryMode: 'graceful_turn_boundary',
                autoResume: true,
                autoResumeOnInterrupted: false,
                status: 'queued',
                createdAt: '2026-12-27T00:00:02.000Z',
                updatedAt: '2026-12-27T00:00:02.000Z'
              }
            }
          }
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    )

    const store = useWorkflowOrchestratorStore.getState()
    const [ok1, dupBlocked] = await Promise.all([
      store.sendSingleChatMessage('primary', '第一轮问题'),
      store.sendSingleChatMessage('primary', '重复点击')
    ])
    expect(ok1).toBe(true)
    expect(dupBlocked).toBe(false)
    expect(useWorkflowOrchestratorStore.getState().panes.primary.runId).toBe('run_chat0001')

    // Simulate turn 1 finishing via event stream
    const stream = activeStreams.get('run_chat0001')
    expect(stream).toBeDefined()
    stream!.handlers.onEvent({
      seq: 6,
      runId: 'run_chat0001',
      type: 'node.status_changed',
      payload: { nodeId: 'chat_main', status: 'Done', revision: 2, attemptSeq: 1, subTurnSeq: 1 },
      createdAt: '2026-12-27T00:00:01.000Z'
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(
      useWorkflowOrchestratorStore.getState().nodeDetailsByKey[
        nodeDetailKey('run_chat0001', 'chat_main')
      ]?.chatTurns
    ).toHaveLength(1)

    // Send 2nd turn after Done
    const ok2 = await useWorkflowOrchestratorStore
      .getState()
      .sendSingleChatMessage('primary', '第二轮追问')
    expect(ok2).toBe(true)
    expect(callMock).toHaveBeenCalledWith(
      'workflow.chat.sendMessage',
      expect.objectContaining({ runId: 'run_chat0001', message: '第二轮追问', expectedRevision: 2 })
    )
  })

  it('builds DAG track with parallel stage, applies live events, and recovers from CURSOR_EXPIRED', async () => {
    const draft = createDefaultDraft('dag_workflow', 'agy')
    draft.workspacePolicy = 'isolated_worktree'
    draft.repoPath = 'D:/repo/demo'
    const params = buildDagCreateParams(draft, '完成认证模块重构')
    expect(params.mode).toBe('dag_workflow')
    expect(params.nodes).toHaveLength(2)
    expect(params.edges).toHaveLength(1)

    const dagSnap = makeSnapshot('dag_workflow', 'run_dag0001')
    const recoveredSnap: WorkflowRunSnapshot = {
      ...dagSnap,
      latestSeq: 22,
      nodes: [
        makeNode({
          runId: 'run_dag0001',
          nodeId: 'n1_agy',
          status: 'Done',
          currentManifestId: 'man_1',
          changedFileCount: 1
        }),
        makeNode({
          runId: 'run_dag0001',
          nodeId: 'n2_codex',
          status: 'Done',
          currentManifestId: 'man_2',
          revision: 5
        })
      ]
    }
    expect(groupRunNodesIntoStages(dagSnap)).toEqual([['n1_agy'], ['n2_codex']])
    expect(hasGitApplyableWorktree(recoveredSnap)).toBe(true)

    callMock.mockImplementation(async (method: WorkflowRpcMethod) => {
      if (method === 'workflow.run.create') {
        return { ok: true, data: { snapshot: dagSnap } }
      }
      if (method === 'workflow.run.start') {
        return { ok: true, data: { state: 'Running' } }
      }
      if (method === 'workflow.run.list') {
        return { runs: [], total: 0, limit: 100, offset: 0 }
      }
      if (method === 'workflow.run.readSnapshot') {
        return recoveredSnap
      }
      throw new Error(`Unexpected RPC: ${method}`)
    })

    useWorkflowOrchestratorStore.getState().updatePaneDraft('primary', draft)
    const launched = await useWorkflowOrchestratorStore
      .getState()
      .launchDagWorkflow('primary', '重构 auth.ts')
    expect(launched).toBe(true)

    const firstStream = activeStreams.get('run_dag0001')
    expect(firstStream).toBeDefined()

    // Ephemeral negative-seq log chunk must NOT overwrite positive lastSeq cursor
    const logEvent: WorkflowEventRecord = {
      seq: -1,
      runId: 'run_dag0001',
      type: 'node.log_chunk',
      payload: { nodeId: 'n2_codex', stream: 'stdout', chunk: 'auditing auth.ts...\n' },
      createdAt: '2026-12-27T00:00:05.000Z'
    }
    firstStream!.handlers.onEvent(logEvent)
    expect(useWorkflowOrchestratorStore.getState().snapshotsByRunId['run_dag0001'].lastSeq).toBe(5)
    expect(
      useWorkflowOrchestratorStore.getState().snapshotsByRunId['run_dag0001'].liveLogsByNode[
        'n2_codex'
      ]
    ).toHaveLength(1)

    // Trigger CURSOR_EXPIRED -> silent readSnapshot + resubscribe at latestSeq=22
    firstStream!.handlers.onEvent({
      seq: 0,
      runId: 'run_dag0001',
      type: 'stream.cursor_expired',
      payload: { code: 'CURSOR_EXPIRED', afterSeq: 5 },
      createdAt: '2026-12-27T00:00:10.000Z'
    })
    await new Promise((r) => setTimeout(r, 20))

    expect(callMock).toHaveBeenCalledWith('workflow.run.readSnapshot', { runId: 'run_dag0001' })
    expect(useWorkflowOrchestratorStore.getState().snapshotsByRunId['run_dag0001'].lastSeq).toBe(22)
    expect(activeStreams.get('run_dag0001')?.params.afterSeq).toBe(22)

    // Closing console disposes all subscriptions (zero leaks)
    useWorkflowOrchestratorStore.getState().setConsoleOpen(false)
    expect(getActiveSubscriptionCount()).toBe(0)
  })

  it('triggers DOWNSTREAM_ALREADY_STARTED and WORKSPACE_UNVERIFIED safety guards and confirms recovery', async () => {
    const dagSnap = makeSnapshot('dag_workflow', 'run_guard01')
    useWorkflowOrchestratorStore.setState({
      snapshotsByRunId: {
        run_guard01: { snapshot: dagSnap, lastSeq: 5, liveLogsByNode: {}, activities: [] }
      }
    })

    let retryCount = 0
    let resumeCount = 0
    callMock.mockImplementation(
      async (method: WorkflowRpcMethod, params: Record<string, unknown>) => {
        if (method === 'workflow.run.readSnapshot') {
          return dagSnap
        }
        if (method === 'workflow.run.list') {
          return { runs: [], total: 0, limit: 100, offset: 0 }
        }
        if (method === 'workflow.node.retry') {
          retryCount += 1
          if (retryCount === 1) {
            return {
              ok: false,
              code: 'DOWNSTREAM_ALREADY_STARTED',
              message: 'Downstream n2_codex already started',
              retryable: true
            }
          }
          expect(params.resetDownstream).toBe(true)
          return { ok: true, data: { cleanedOldSandbox: true, queuedCleanupId: null } }
        }
        if (method === 'workflow.node.resume') {
          resumeCount += 1
          if (resumeCount === 1) {
            return {
              ok: false,
              code: 'WORKSPACE_UNVERIFIED',
              message: 'Workspace was interrupted',
              retryable: true
            }
          }
          expect(params.acknowledgeUnverifiedWorkspace).toBe(true)
          return { ok: true, data: { queued: true } }
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    )

    // 1. DOWNSTREAM_ALREADY_STARTED guard
    const firstRetry = await useWorkflowOrchestratorStore
      .getState()
      .retryNode('run_guard01', 'n1_agy')
    expect(firstRetry).toBe(false)
    const prompt1 = useWorkflowOrchestratorStore.getState().safetyPrompt
    expect(prompt1?.kind).toBe('downstream_already_started')
    if (prompt1?.kind === 'downstream_already_started') {
      expect(prompt1.affectedDownstreamIds).toEqual(['n2_codex'])
      expect(prompt1.affectedDownstreamTitles).toEqual(['Codex 审校'])
    }
    const secondRetry = await useWorkflowOrchestratorStore
      .getState()
      .retryNode('run_guard01', 'n1_agy', { resetDownstream: true })
    expect(secondRetry).toBe(true)
    expect(useWorkflowOrchestratorStore.getState().safetyPrompt).toBeNull()

    // 2. WORKSPACE_UNVERIFIED guard
    const firstResume = await useWorkflowOrchestratorStore
      .getState()
      .resumeNode('run_guard01', 'n2_codex')
    expect(firstResume).toBe(false)
    expect(useWorkflowOrchestratorStore.getState().safetyPrompt?.kind).toBe('workspace_unverified')

    const secondResume = await useWorkflowOrchestratorStore
      .getState()
      .resumeNode('run_guard01', 'n2_codex', { acknowledgeUnverifiedWorkspace: true })
    expect(secondResume).toBe(true)
    expect(useWorkflowOrchestratorStore.getState().safetyPrompt).toBeNull()
  })

  it('gates ApplyResultModal actions on conflict, loading, and node switch staleness', () => {
    const cleanPreview: ApplyPreviewData = {
      mode: 'preview',
      manifestId: 'man_2',
      baseCommitSha: 'a'.repeat(40),
      summary: 'Refactored auth.ts',
      changedFiles: [{ path: 'src/auth.ts', status: 'M', isBinary: false }],
      patchBytes: 512,
      diffPreview: '@@ -1,2 +1,4 @@\n+export const jwt = true',
      diffPreviewTruncated: false,
      canApplyCleanly: true,
      conflictDetails: null,
      workingTreeDirty: false
    }
    const conflictPreview: ApplyPreviewData = {
      ...cleanPreview,
      canApplyCleanly: false,
      conflictDetails: 'error: patch failed: src/auth.ts:1',
      workingTreeDirty: true
    }

    const stale = computeApplyModalUiState({
      selectedNodeId: 'n2_codex',
      previewNodeId: 'n1_agy',
      preview: cleanPreview,
      loadingPreview: false,
      submitting: null,
      branchName: 'feat/auth'
    })
    expect(stale.previewReady).toBe(false)
    expect(stale.canApplyWorkingTree).toBe(false)
    expect(stale.canCreateBranch).toBe(false)

    const conflicted = computeApplyModalUiState({
      selectedNodeId: 'n2_codex',
      previewNodeId: 'n2_codex',
      preview: conflictPreview,
      loadingPreview: false,
      submitting: null,
      branchName: 'feat/auth'
    })
    expect(conflicted.conflictBlocked).toBe(true)
    expect(conflicted.canApplyWorkingTree).toBe(false)
    expect(conflicted.canCreateBranch).toBe(true)

    const clean = computeApplyModalUiState({
      selectedNodeId: 'n2_codex',
      previewNodeId: 'n2_codex',
      preview: cleanPreview,
      loadingPreview: false,
      submitting: null,
      branchName: 'feat/auth'
    })
    expect(clean.canApplyWorkingTree).toBe(true)
    expect(clean.canCreateBranch).toBe(true)
  })

  it('preserves diff/artifacts on log pagination and releases handle on stream error', async () => {
    const dagSnap = makeSnapshot('dag_workflow', 'run_page0001')
    useWorkflowOrchestratorStore.setState({
      panes: {
        ...useWorkflowOrchestratorStore.getState().panes,
        primary: {
          ...useWorkflowOrchestratorStore.getState().panes.primary,
          runId: 'run_page0001'
        }
      },
      snapshotsByRunId: {
        run_page0001: { snapshot: dagSnap, lastSeq: 5, liveLogsByNode: {}, activities: [] }
      }
    })
    useWorkflowOrchestratorStore.getState().syncSubscriptions()
    await Promise.resolve()

    const stream = activeStreams.get('run_page0001')
    expect(stream).toBeDefined()
    stream!.handlers.onError(new Error('stream dropped'))
    expect(stream!.unsub).toHaveBeenCalledTimes(1)
    expect(getActiveSubscriptionCount()).toBe(0)

    const baseNode = dagSnap.nodes[0]
    callMock.mockImplementation(
      async (method: WorkflowRpcMethod, params: Record<string, unknown>) => {
        if (method === 'workflow.node.readDetail') {
          if (params.logOffset === 1) {
            return {
              runId: 'run_page0001',
              nodeId: 'n1_agy',
              node: baseNode,
              manifest: null,
              diff: {
                available: false,
                totalBytes: 0,
                offsetBytes: 0,
                limitBytes: 65_536,
                content: '',
                hasMore: false
              },
              artifactPreviews: [],
              logs: {
                total: 2,
                offset: 1,
                limit: 100,
                hasMore: false,
                entries: [
                  {
                    id: 2,
                    runId: 'run_page0001',
                    nodeId: 'n1_agy',
                    attemptSeq: 1,
                    subTurnSeq: 1,
                    stream: 'stdout',
                    chunk: 'line 2\n',
                    createdAt: '2026-12-27T00:00:02.000Z'
                  }
                ]
              },
              chatTurns: []
            }
          }
          return {
            runId: 'run_page0001',
            nodeId: 'n1_agy',
            node: baseNode,
            manifest: null,
            diff: {
              available: true,
              totalBytes: 12,
              offsetBytes: 0,
              limitBytes: 65_536,
              content: '+hello world',
              hasMore: false
            },
            artifactPreviews: [
              {
                name: 'report.md',
                relativePath: 'report.md',
                sizeBytes: 10,
                isBinary: false,
                previewText: '# hi',
                truncated: false
              }
            ],
            logs: {
              total: 2,
              offset: 0,
              limit: 100,
              hasMore: true,
              entries: [
                {
                  id: 1,
                  runId: 'run_page0001',
                  nodeId: 'n1_agy',
                  attemptSeq: 1,
                  subTurnSeq: 1,
                  stream: 'stdout',
                  chunk: 'line 1\n',
                  createdAt: '2026-12-27T00:00:01.000Z'
                }
              ]
            },
            chatTurns: []
          }
        }
        throw new Error(`Unexpected RPC: ${method}`)
      }
    )

    await useWorkflowOrchestratorStore.getState().loadNodeDetail('run_page0001', 'n1_agy')
    await useWorkflowOrchestratorStore
      .getState()
      .loadNodeDetail('run_page0001', 'n1_agy', { logOffset: 1, appendLogs: true })

    const merged =
      useWorkflowOrchestratorStore.getState().nodeDetailsByKey[
        nodeDetailKey('run_page0001', 'n1_agy')
      ]
    expect(merged.diff.content).toBe('+hello world')
    expect(merged.artifactPreviews).toHaveLength(1)
    expect(merged.logs.offset).toBe(0)
    expect(merged.logs.entries.map((e) => e.id)).toEqual([1, 2])
  })
})
