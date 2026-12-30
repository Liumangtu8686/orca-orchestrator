import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  NodeRuntimeRecord,
  WorkflowEventRecord,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import {
  setWorkflowRpcTransport,
  type WorkflowRpcMethod,
  type WorkflowRpcTransport
} from '../rpc/workflow-rpc-client'
import { applyWorkflowEventToBundle } from '../store/orchestrator-event-reducer'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'

function makeNode(overrides: Partial<NodeRuntimeRecord>): NodeRuntimeRecord {
  return {
    runId: 'run_spot_cfg_01',
    nodeId: 'n2_review',
    status: 'Idle',
    approvalPhase: null,
    revision: 1,
    attemptSeq: 0,
    attemptId: null,
    activeExecutionId: null,
    subTurnSeq: 0,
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
    usage: { inputTokens: null, outputTokens: null, durationMs: 0, retryCount: 0 },
    lastError: null,
    attemptStartedAt: null,
    finishedAt: null,
    ...overrides
  }
}

function makeSnapshot(nodeOverrides: Partial<NodeRuntimeRecord> = {}): WorkflowRunSnapshot {
  const runId = 'run_spot_cfg_01'
  return {
    run: {
      runId,
      sessionId: 'sess_spot01',
      threadId: runId,
      roundIndex: 1,
      title: 'Spotlight 动态模型配置测试',
      mode: 'dag_workflow',
      repoPath: null,
      baseRef: null,
      baseCommitSha: null,
      concurrencyLimit: 2,
      state: 'Running',
      spec: {
        schemaVersion: '1.1.0',
        sessionId: 'sess_spot01',
        runId,
        threadId: runId,
        roundIndex: 1,
        title: 'Spotlight 动态模型配置测试',
        mode: 'dag_workflow',
        repoPath: null,
        baseRef: null,
        concurrencyLimit: 2,
        globalConstraints: [],
        nodes: [
          {
            nodeId: 'n2_review',
            title: '下游审阅',
            cliId: 'codex',
            customCommandRef: null,
            model: 'gpt-6-luna',
            effort: 'medium',
            prompt: '审阅代码',
            role: 'reviewer',
            workspacePolicy: 'none',
            approvalPolicy: 'auto',
            turnTimeoutMs: 60_000,
            hardTimeoutMs: 120_000,
            retryPolicy: { maxAutoRetries: 0, backoffMs: 3000 },
            expectedArtifacts: [],
            contextBudgetBytes: 65_536
          }
        ],
        edges: []
      },
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z'
    },
    nodes: [makeNode(nodeOverrides)],
    pendingInjections: [],
    latestSeq: 2
  }
}

describe('Spotlight node.config_updated event sync and race-condition fallback', () => {
  beforeEach(() => {
    useWorkflowOrchestratorStore.getState().resetForTests()
  })

  afterEach(() => {
    useWorkflowOrchestratorStore.getState().resetForTests()
    setWorkflowRpcTransport(null)
  })

  it('reduces node.config_updated event directly into snapshot spec and node revision', () => {
    const snap = makeSnapshot()
    const event: WorkflowEventRecord = {
      seq: 3,
      runId: snap.run.runId,
      type: 'node.config_updated',
      payload: {
        nodeId: 'n2_review',
        cliId: 'kiro',
        customCommandRef: null,
        model: 'claude-sonnet-4.5',
        effort: 'high',
        revision: 2
      },
      createdAt: '2026-12-27T00:00:05.000Z'
    }
    const outcome = applyWorkflowEventToBundle(
      { snapshot: snap, lastSeq: 2, liveLogsByNode: {}, activities: [] },
      event
    )
    expect(outcome.bundle.lastSeq).toBe(3)
    expect(outcome.bundle.snapshot.run.spec.nodes[0].cliId).toBe('kiro')
    expect(outcome.bundle.snapshot.run.spec.nodes[0].model).toBe('claude-sonnet-4.5')
    expect(outcome.bundle.snapshot.run.spec.nodes[0].effort).toBe('high')
    expect(outcome.bundle.snapshot.nodes[0].revision).toBe(2)
  })

  it('refreshes snapshot and shows running-race notice when node transitions to Running during save', async () => {
    const initialSnap = makeSnapshot({ status: 'Idle', revision: 1 })
    const runningSnap = makeSnapshot({ status: 'Running', revision: 2 })
    runningSnap.latestSeq = 4

    const callMock = vi.fn(async (method: WorkflowRpcMethod, _params: unknown) => {
      if (method === 'workflow.node.updateConfig') {
        return {
          ok: false,
          code: 'INVALID_STATE_TRANSITION',
          message: 'Node is already Running and its configuration cannot be modified',
          retryable: false,
          currentRevision: 2,
          currentAttemptSeq: 1
        }
      }
      if (method === 'workflow.run.readSnapshot') {
        return runningSnap
      }
      throw new Error(`Unexpected RPC: ${method}`)
    })
    const transport: WorkflowRpcTransport = {
      call: ((m: WorkflowRpcMethod, p: unknown) =>
        callMock(m, p as Record<string, unknown>)) as unknown as WorkflowRpcTransport['call'],
      subscribeEvents: async () => ({ unsubscribe: () => undefined })
    }
    setWorkflowRpcTransport(transport)

    useWorkflowOrchestratorStore.setState({
      snapshotsByRunId: {
        [initialSnap.run.runId]: {
          snapshot: initialSnap,
          lastSeq: 2,
          liveLogsByNode: {},
          activities: []
        }
      }
    })

    const ok = await useWorkflowOrchestratorStore
      .getState()
      .updateNodeConfig(initialSnap.run.runId, 'n2_review', {
        cliId: 'kiro',
        model: 'claude-sonnet-4.5',
        effort: 'high'
      })
    expect(ok).toBe(false)
    expect(useWorkflowOrchestratorStore.getState().notice?.tone).toBe('warning')
    expect(useWorkflowOrchestratorStore.getState().notice?.text).toBe(
      '节点已开始执行，无法修改配置'
    )
    expect(
      useWorkflowOrchestratorStore.getState().snapshotsByRunId[initialSnap.run.runId]?.snapshot
        .nodes[0].status
    ).toBe('Running')
  })

  it('ignores stale lower-revision updateNodeConfig response and syncs untouched next-round draft', async () => {
    const snap = makeSnapshot({ status: 'Idle', revision: 1 })
    const runId = snap.run.runId
    const staleSpec = {
      ...snap.run.spec.nodes[0],
      cliId: 'kiro' as const,
      model: 'auto',
      effort: null
    }
    const freshSpec = {
      ...snap.run.spec.nodes[0],
      cliId: 'codex' as const,
      model: 'gpt-6-luna',
      effort: 'high' as const
    }

    // 1. Stale RPC reply (revision 2) arrives after newer event (revision 3) already applied
    let resolveRpc: (val: unknown) => void = () => {}
    const rpcResult = new Promise<unknown>((resolve) => {
      resolveRpc = resolve
    })
    const transport: WorkflowRpcTransport = {
      call: (() => rpcResult) as unknown as WorkflowRpcTransport['call'],
      subscribeEvents: async () => ({ unsubscribe: () => undefined })
    }
    setWorkflowRpcTransport(transport)
    useWorkflowOrchestratorStore.setState({
      snapshotsByRunId: {
        [runId]: { snapshot: snap, lastSeq: 2, liveLogsByNode: {}, activities: [] }
      }
    })
    useWorkflowOrchestratorStore.getState().syncPaneDraftFromSnapshot('primary', snap)

    const pendingSave = useWorkflowOrchestratorStore
      .getState()
      .updateNodeConfig(runId, 'n2_review', { cliId: 'kiro', model: 'auto', effort: null })

    // Simulate newer revision=3 snapshot already present in store before stale revision=2 resolves
    useWorkflowOrchestratorStore.setState((s) => ({
      snapshotsByRunId: {
        ...s.snapshotsByRunId,
        [runId]: {
          ...s.snapshotsByRunId[runId],
          snapshot: {
            ...snap,
            run: { ...snap.run, spec: { ...snap.run.spec, nodes: [freshSpec] } },
            nodes: [makeNode({ status: 'Idle', revision: 3 })]
          }
        }
      }
    }))
    resolveRpc({
      ok: true,
      node: makeNode({ status: 'Idle', revision: 2 }),
      data: { nodeSpec: staleSpec, effortAdjusted: true }
    })
    await pendingSave

    // Newer spec (revision 3) must NOT be overwritten by stale revision 2 reply
    expect(
      useWorkflowOrchestratorStore.getState().snapshotsByRunId[runId].snapshot.run.spec.nodes[0]
        .effort
    ).toBe('high')

    // 2. Fresh update syncs untouched pane draft so next round carries updated config
    const syncedSnap = makeSnapshot({ status: 'Idle', revision: 1 })
    useWorkflowOrchestratorStore.getState().resetForTests()
    useWorkflowOrchestratorStore.setState({
      snapshotsByRunId: {
        [runId]: { snapshot: syncedSnap, lastSeq: 2, liveLogsByNode: {}, activities: [] }
      }
    })
    useWorkflowOrchestratorStore.getState().syncPaneDraftFromSnapshot('primary', syncedSnap)
    setWorkflowRpcTransport({
      call: (async () => ({
        ok: true,
        node: makeNode({ status: 'Idle', revision: 2 }),
        data: {
          nodeSpec: {
            ...syncedSnap.run.spec.nodes[0],
            cliId: 'kiro',
            model: 'claude-sonnet-4.5',
            effort: 'xhigh'
          },
          effortAdjusted: false
        }
      })) as unknown as WorkflowRpcTransport['call'],
      subscribeEvents: async () => ({ unsubscribe: () => undefined })
    })
    await useWorkflowOrchestratorStore.getState().updateNodeConfig(runId, 'n2_review', {
      cliId: 'kiro',
      model: 'claude-sonnet-4.5',
      effort: 'xhigh'
    })
    const draftNode = useWorkflowOrchestratorStore.getState().panes.primary.draft.stages[0].nodes[0]
    expect(draftNode.cliId).toBe('kiro')
    expect(draftNode.model).toBe('claude-sonnet-4.5')
    expect(draftNode.effort).toBe('xhigh')
  })
})
