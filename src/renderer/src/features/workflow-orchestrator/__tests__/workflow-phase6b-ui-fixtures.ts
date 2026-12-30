import type {
  WorkflowBlueprint,
  WorkflowRunListItem,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'

const NOW = '2026-12-28T06:00:00.000Z'

export function makeSampleBlueprint(overrides: Partial<WorkflowBlueprint> = {}): WorkflowBlueprint {
  return {
    blueprintId: 'blueprint_dev01',
    groupId: 'group_dev',
    name: '研发迭代流',
    description: '实现、校验与人工放行',
    isBuiltin: false,
    revision: 1,
    sortOrder: 0,
    createdAt: NOW,
    updatedAt: NOW,
    inputs: [
      { key: 'goal', label: '任务需求', kind: 'textarea', required: true },
      { key: 'directory', label: '目标仓库（可选）', kind: 'directory', required: false }
    ],
    stages: [
      {
        stageId: 'stage_impl',
        title: '代码实现',
        nodes: [
          {
            nodeId: 'implement',
            title: '核心实现',
            nodeKind: 'ai',
            cliId: 'codex',
            model: 'gpt-6.1-sol',
            effort: 'high',
            prompt: '{{input.goal}}',
            readonly: false,
            workspacePolicy: 'isolated_worktree',
            expectedArtifacts: [{ name: 'patch', path: 'patch.diff', required: false }]
          }
        ]
      },
      {
        stageId: 'stage_gate',
        title: '人工拍板',
        nodes: [
          {
            nodeId: 'approve_gate',
            title: '复核并放行',
            nodeKind: 'human_gate',
            rejectPolicy: { targetNodeId: 'implement', maxLoops: 2 }
          }
        ]
      }
    ],
    ...overrides
  }
}

export function makeFailedSnapshot(bp: WorkflowBlueprint): WorkflowRunSnapshot {
  return {
    latestSeq: 5,
    pendingInjections: [],
    autonomous: null,
    run: {
      runId: 'run_hist_fail01',
      sessionId: 'sess_hist_fail01',
      threadId: 'run_hist_fail01',
      roundIndex: 1,
      title: '历史失败任务',
      mode: 'dag_workflow',
      repoPath: 'D:\\repo-demo',
      baseRef: 'HEAD',
      baseCommitSha: 'abc123',
      concurrencyLimit: 1,
      state: 'Failed',
      createdAt: NOW,
      updatedAt: NOW,
      blueprintId: bp.blueprintId,
      spec: {
        schemaVersion: '1.1.0',
        sessionId: 'sess_hist_fail01',
        runId: 'run_hist_fail01',
        title: '历史失败任务',
        mode: 'dag_workflow',
        repoPath: 'D:\\repo-demo',
        baseRef: 'HEAD',
        concurrencyLimit: 1,
        globalConstraints: [],
        nodes: [],
        edges: []
      }
    },
    nodes: [
      {
        runId: 'run_hist_fail01',
        nodeId: 'implement',
        status: 'Error',
        approvalPhase: null,
        revision: 2,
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
        usage: { inputTokens: 20, outputTokens: 10, durationMs: 1200, retryCount: 0 },
        lastError: { code: 'INTERNAL_ERROR', message: '单测执行未通过', recoverable: true },
        attemptStartedAt: NOW,
        finishedAt: NOW
      },
      {
        runId: 'run_hist_fail01',
        nodeId: 'approve_gate',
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
        usage: { inputTokens: 0, outputTokens: 0, durationMs: 0, retryCount: 0 },
        lastError: null,
        attemptStartedAt: null,
        finishedAt: null
      }
    ],
    blueprintState: {
      transitioning: false,
      blueprintId: bp.blueprintId,
      blueprint: bp,
      inputs: { goal: '修复路由解析 bug', directory: 'D:\\repo-demo' },
      stageIndex: 0,
      generation: 0,
      rejectCounts: {},
      rejectHistory: [],
      activeRejectEdge: null,
      rejectReasons: {},
      pendingReject: null,
      circuitBreaker: null,
      gateDecisions: [],
      attempts: []
    }
  }
}

export function makeRunListItem(overrides: Partial<WorkflowRunListItem>): WorkflowRunListItem {
  return {
    runId: 'run_hist_fail01',
    sessionId: 'sess_hist_fail01',
    threadId: 'run_hist_fail01',
    roundIndex: 1,
    title: '历史失败任务',
    mode: 'dag_workflow',
    repoPath: 'D:\\repo-demo',
    state: 'Failed',
    nodeCount: 2,
    doneNodeCount: 0,
    runningNodeCount: 0,
    errorNodeCount: 1,
    waitingApprovalCount: 0,
    waitingGateCount: 0,
    pausedNodeCount: 0,
    needsAttention: false,
    hasError: true,
    pinned: false,
    blueprintId: 'blueprint_dev01',
    primaryCliId: 'codex',
    primaryModel: 'gpt-6.1-sol',
    primaryEffort: 'high',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides
  }
}
