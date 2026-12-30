import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  NodeRuntimeRecord,
  WorkflowNodeDetailResult,
  WorkflowRunListItem,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { computeApplyModalUiState, type ApplyPreviewData } from '../components/apply-result-helpers'
import {
  setWorkflowRpcTransport,
  type WorkflowRpcMethod,
  type WorkflowRpcTransport
} from '../rpc/workflow-rpc-client'
import { groupRunsByThread, pickDefaultApplyNodeId } from '../store/orchestrator-draft-helpers'
import { nodeDetailKey, useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import { parseUnifiedDiff } from '../utils/diff-parser'

function makeNode(overrides: Partial<NodeRuntimeRecord>): NodeRuntimeRecord {
  return {
    runId: 'run_p351_001',
    nodeId: 'n1_codex',
    status: 'Done',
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
    currentManifestId: 'man_1',
    pendingApprovalManifestId: null,
    promptOverride: null,
    nativeSessionId: null,
    usage: { inputTokens: null, outputTokens: null, durationMs: 1200, retryCount: 0 },
    lastError: null,
    attemptStartedAt: null,
    finishedAt: null,
    ...overrides
  }
}

function makeDetail(
  runId: string,
  nodeId: string,
  changedPaths: string[],
  patchBytes: number
): WorkflowNodeDetailResult {
  const node = makeNode({ runId, nodeId })
  return {
    runId,
    nodeId,
    node,
    manifest: {
      manifestId: `man_${nodeId}`,
      runId,
      nodeId,
      attemptSeq: 1,
      baseCommitSha: 'a'.repeat(40),
      summary: 'done',
      changedFiles: changedPaths.map((p) => ({ path: p, status: 'M', isBinary: false })),
      patchFilePath: patchBytes > 0 ? 'patch.diff' : null,
      patchTruncated: false,
      patchBytes,
      artifacts: [],
      superseded: false,
      createdAt: '2026-12-27T00:00:00.000Z'
    },
    diff: {
      available: patchBytes > 0,
      totalBytes: patchBytes,
      offsetBytes: 0,
      limitBytes: 65_536,
      content: '',
      hasMore: false
    },
    artifactPreviews: [],
    logs: { total: 0, offset: 0, limit: 100, hasMore: false, entries: [] },
    chatTurns: []
  }
}

describe('Phase 3.5.1 diff parser, smart apply default, zero-change guard, and multi-round thread', () => {
  beforeEach(() => {
    useWorkflowOrchestratorStore.getState().resetForTests()
  })

  afterEach(() => {
    useWorkflowOrchestratorStore.getState().resetForTests()
    setWorkflowRpcTransport(null)
  })

  it('parses unified Git diff cleanly while stripping protocol header noise and tracking line numbers', () => {
    const sampleDiff = [
      'diff --git a/src/new-file.ts b/src/new-file.ts',
      'new file mode 100644',
      'index 0000000..1234567',
      '--- /dev/null',
      '+++ b/src/new-file.ts',
      '@@ -0,0 +1,2 @@',
      '+export const hello = "world"',
      '+export const count = 2',
      'diff --git a/src/auth.ts b/src/auth.ts',
      'index 1111111..2222222 100644',
      '--- a/src/auth.ts',
      '+++ b/src/auth.ts',
      '@@ -10,3 +10,3 @@ export function check() {',
      ' const keep = true',
      '-return false',
      '+return keep',
      ' }'
    ].join('\n')

    const parsed = parseUnifiedDiff(sampleDiff)
    expect(parsed).toHaveLength(2)

    expect(parsed[0].status).toBe('added')
    expect(parsed[0].displayPath).toBe('src/new-file.ts')
    expect(parsed[0].addedCount).toBe(2)
    expect(parsed[0].deletedCount).toBe(0)
    expect(parsed[0].hunks[0].lines.map((l) => [l.kind, l.oldLine, l.newLine])).toEqual([
      ['add', null, 1],
      ['add', null, 2]
    ])

    expect(parsed[1].status).toBe('modified')
    expect(parsed[1].displayPath).toBe('src/auth.ts')
    expect(parsed[1].addedCount).toBe(1)
    expect(parsed[1].deletedCount).toBe(1)
    expect(parsed[1].hunks[0].lines.map((l) => [l.kind, l.oldLine, l.newLine])).toEqual([
      ['context', 10, 10],
      ['del', 11, null],
      ['add', null, 11],
      ['context', 12, 12]
    ])

    // Regression: hunk body lines starting with `--- ` or `+++ ` and Git octal-escaped UTF-8 paths
    const edgeDiff = [
      'diff --git "a/src/\\344\\270\\255\\346\\226\\207.sql" "b/src/\\344\\270\\255\\346\\226\\207.sql"',
      'index 1111111..2222222 100644',
      '--- "a/src/\\344\\270\\255\\346\\226\\207.sql"',
      '+++ "b/src/\\344\\270\\255\\346\\226\\207.sql"',
      '@@ -1,2 +1,2 @@',
      '--- old sql comment',
      '+++ plus marker',
      ' SELECT 1;'
    ].join('\n')
    const edgeParsed = parseUnifiedDiff(edgeDiff)
    expect(edgeParsed).toHaveLength(1)
    expect(edgeParsed[0].displayPath).toBe('src/中文.sql')
    expect(edgeParsed[0].deletedCount).toBe(1)
    expect(edgeParsed[0].addedCount).toBe(1)
    expect(edgeParsed[0].hunks[0].lines[0]).toEqual({
      kind: 'del',
      oldLine: 1,
      newLine: null,
      content: '-- old sql comment'
    })
    expect(edgeParsed[0].hunks[0].lines[1]).toEqual({
      kind: 'add',
      oldLine: null,
      newLine: 1,
      content: '++ plus marker'
    })
  })

  it('pickDefaultApplyNodeId skips trailing readonly_base node and prefers last writable node with actual changes', () => {
    const runId = 'run_apply_01'
    const snapshot: WorkflowRunSnapshot = {
      run: {
        runId,
        sessionId: 'sess_apply01',
        threadId: runId,
        roundIndex: 1,
        title: '写入与只读审阅',
        mode: 'dag_workflow',
        repoPath: 'D:/repo/demo',
        baseRef: 'HEAD',
        baseCommitSha: 'a'.repeat(40),
        concurrencyLimit: 2,
        state: 'Completed',
        spec: {
          schemaVersion: '1.1.0',
          sessionId: 'sess_apply01',
          runId,
          threadId: runId,
          roundIndex: 1,
          title: '写入与只读审阅',
          mode: 'dag_workflow',
          repoPath: 'D:/repo/demo',
          baseRef: 'HEAD',
          concurrencyLimit: 2,
          globalConstraints: [],
          nodes: [
            {
              nodeId: 'n1_write',
              title: '写入冒烟文件',
              cliId: 'codex',
              customCommandRef: null,
              model: 'gpt-6-luna',
              effort: 'medium',
              prompt: 'write',
              role: 'executor',
              workspacePolicy: 'isolated_worktree',
              approvalPolicy: 'auto',
              turnTimeoutMs: 60_000,
              hardTimeoutMs: 120_000,
              retryPolicy: { maxAutoRetries: 0, backoffMs: 3000 },
              expectedArtifacts: [],
              contextBudgetBytes: 65_536
            },
            {
              nodeId: 'n2_empty_write',
              title: '空整理阶段',
              cliId: 'codex',
              customCommandRef: null,
              model: 'gpt-6-luna',
              effort: 'medium',
              prompt: 'noop',
              role: 'executor',
              workspacePolicy: 'isolated_worktree',
              approvalPolicy: 'auto',
              turnTimeoutMs: 60_000,
              hardTimeoutMs: 120_000,
              retryPolicy: { maxAutoRetries: 0, backoffMs: 3000 },
              expectedArtifacts: [],
              contextBudgetBytes: 65_536
            },
            {
              nodeId: 'n3_review',
              title: '只读安全审阅',
              cliId: 'codex',
              customCommandRef: null,
              model: 'gpt-6-luna',
              effort: 'medium',
              prompt: 'review',
              role: 'reviewer',
              workspacePolicy: 'readonly_base',
              approvalPolicy: 'auto',
              turnTimeoutMs: 60_000,
              hardTimeoutMs: 120_000,
              retryPolicy: { maxAutoRetries: 0, backoffMs: 3000 },
              expectedArtifacts: [],
              contextBudgetBytes: 65_536
            }
          ],
          edges: [
            {
              edgeId: 'edge_1_2',
              from: 'n1_write',
              to: 'n2_empty_write',
              kind: 'data_and_order',
              transfer: {
                includeGitDiff: true,
                applyPatchToWorkspace: false,
                includeSummary: true,
                artifactNames: [],
                maxDiffBytes: 65_536
              }
            },
            {
              edgeId: 'edge_2_3',
              from: 'n2_empty_write',
              to: 'n3_review',
              kind: 'data_and_order',
              transfer: {
                includeGitDiff: true,
                applyPatchToWorkspace: false,
                includeSummary: true,
                artifactNames: [],
                maxDiffBytes: 65_536
              }
            }
          ]
        },
        createdAt: '2026-12-27T00:00:00.000Z',
        updatedAt: '2026-12-27T00:00:00.000Z'
      },
      nodes: [
        makeNode({ runId, nodeId: 'n1_write', status: 'Done', currentManifestId: 'man_1' }),
        makeNode({ runId, nodeId: 'n2_empty_write', status: 'Done', currentManifestId: 'man_2' }),
        makeNode({ runId, nodeId: 'n3_review', status: 'Done', currentManifestId: 'man_3' })
      ],
      pendingInjections: [],
      latestSeq: 10
    }

    // Without details loaded yet: still skips readonly_base n3_review
    expect(pickDefaultApplyNodeId(snapshot)).toBe('n2_empty_write')

    // With details loaded: skips 0-change n2_empty_write and locks n1_write!
    const details = {
      [nodeDetailKey(runId, 'n1_write')]: makeDetail(runId, 'n1_write', ['smoke.txt'], 128),
      [nodeDetailKey(runId, 'n2_empty_write')]: makeDetail(runId, 'n2_empty_write', [], 0),
      [nodeDetailKey(runId, 'n3_review')]: makeDetail(runId, 'n3_review', [], 0)
    }
    expect(pickDefaultApplyNodeId(snapshot, details)).toBe('n1_write')
  })

  it('disables working-tree apply and create-branch buttons on 0-change preview', () => {
    const emptyPreview: ApplyPreviewData = {
      mode: 'preview',
      manifestId: 'man_empty',
      baseCommitSha: 'a'.repeat(40),
      summary: 'No code edits',
      changedFiles: [],
      patchBytes: 0,
      diffPreview: '',
      diffPreviewTruncated: false,
      canApplyCleanly: true,
      conflictDetails: null,
      workingTreeDirty: false
    }
    const state = computeApplyModalUiState({
      selectedNodeId: 'n2_empty_write',
      previewNodeId: 'n2_empty_write',
      preview: emptyPreview,
      loadingPreview: false,
      submitting: null,
      branchName: 'feat/test'
    })
    expect(state.previewReady).toBe(true)
    expect(state.hasChanges).toBe(false)
    expect(state.canApplyWorkingTree).toBe(false)
    expect(state.canCreateBranch).toBe(false)
  })

  it('aggregates multi-round runs by threadId, launches round 2 with threadId, and clears notice on switch', async () => {
    const baseItem: Omit<WorkflowRunListItem, 'runId' | 'roundIndex' | 'updatedAt'> = {
      sessionId: 'sess_thr01',
      threadId: 'run_round1',
      title: '多轮编排任务',
      mode: 'dag_workflow',
      repoPath: null,
      state: 'Completed',
      nodeCount: 2,
      doneNodeCount: 2,
      runningNodeCount: 0,
      errorNodeCount: 0,
      waitingApprovalCount: 0,
      pausedNodeCount: 0,
      needsAttention: false,
      hasError: false,
      createdAt: '2026-12-27T00:00:00.000Z'
    }
    const groups = groupRunsByThread([
      { ...baseItem, runId: 'run_round1', roundIndex: 1, updatedAt: '2026-12-27T00:01:00.000Z' },
      { ...baseItem, runId: 'run_round2', roundIndex: 2, updatedAt: '2026-12-27T00:02:00.000Z' }
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0].rounds).toHaveLength(2)
    expect(groups[0].latestRun.runId).toBe('run_round2')

    const r1Snap: WorkflowRunSnapshot = {
      run: {
        runId: 'run_round1',
        sessionId: 'sess_thr01',
        threadId: 'run_round1',
        roundIndex: 1,
        title: '多轮编排任务',
        mode: 'dag_workflow',
        repoPath: null,
        baseRef: null,
        baseCommitSha: null,
        concurrencyLimit: 1,
        state: 'Completed',
        spec: {
          schemaVersion: '1.1.0',
          sessionId: 'sess_thr01',
          runId: 'run_round1',
          threadId: 'run_round1',
          roundIndex: 1,
          title: '多轮编排任务',
          mode: 'dag_workflow',
          repoPath: null,
          baseRef: null,
          concurrencyLimit: 1,
          globalConstraints: [],
          nodes: [
            {
              nodeId: 'n1_codex',
              title: '主实现',
              cliId: 'codex',
              customCommandRef: null,
              model: 'gpt-6-luna',
              effort: 'medium',
              prompt: '第 1 轮',
              role: 'executor',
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
        updatedAt: '2026-12-27T00:01:00.000Z'
      },
      nodes: [makeNode({ runId: 'run_round1', nodeId: 'n1_codex', status: 'Done' })],
      pendingInjections: [],
      latestSeq: 5
    }
    const r2Snap: WorkflowRunSnapshot = {
      ...r1Snap,
      run: {
        ...r1Snap.run,
        runId: 'run_round2',
        roundIndex: 2,
        state: 'Running'
      },
      nodes: [makeNode({ runId: 'run_round2', nodeId: 'n1_codex', status: 'Running' })]
    }

    const callMock = vi.fn(async (method: WorkflowRpcMethod, params: Record<string, unknown>) => {
      if (method === 'workflow.run.create') {
        expect(params.threadId).toBe('run_round1')
        expect(params.roundIndex).toBe(2)
        return { ok: true, data: { snapshot: r2Snap } }
      }
      if (method === 'workflow.run.start') {
        return { ok: true, data: { state: 'Running' } }
      }
      if (method === 'workflow.run.list') {
        return { runs: [], total: 0, limit: 100, offset: 0 }
      }
      if (method === 'workflow.run.readSnapshot') {
        return r1Snap
      }
      if (method === 'workflow.node.readDetail') {
        return makeDetail('run_round1', 'n1_codex', [], 0)
      }
      throw new Error(`Unexpected RPC: ${method}`)
    })
    const transport: WorkflowRpcTransport = {
      call: ((m: WorkflowRpcMethod, p: unknown) =>
        callMock(m, p as Record<string, unknown>)) as WorkflowRpcTransport['call'],
      subscribeEvents: async () => ({ unsubscribe: () => undefined })
    }
    setWorkflowRpcTransport(transport)

    useWorkflowOrchestratorStore.setState({
      snapshotsByRunId: {
        run_round1: { snapshot: r1Snap, lastSeq: 5, liveLogsByNode: {}, activities: [] }
      }
    })
    useWorkflowOrchestratorStore.getState().setNotice({ tone: 'success', text: '旧提示' })
    expect(useWorkflowOrchestratorStore.getState().notice).not.toBeNull()

    await useWorkflowOrchestratorStore.getState().selectRunInPane('primary', 'run_round1')
    expect(useWorkflowOrchestratorStore.getState().notice).toBeNull()

    const ok = await useWorkflowOrchestratorStore
      .getState()
      .launchNextDagRound('primary', 'run_round1', '第 2 轮补充需求')
    expect(ok).toBe(true)
    expect(useWorkflowOrchestratorStore.getState().panes.primary.runId).toBe('run_round2')
  })
})
