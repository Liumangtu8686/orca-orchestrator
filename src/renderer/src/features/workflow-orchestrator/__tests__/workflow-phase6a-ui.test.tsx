// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type {
  WorkflowBlueprint,
  WorkflowBlueprintGroup,
  WorkflowRunListItem,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { BlueprintWorkspaceStage } from '../components/BlueprintWorkspaceStage'
import WorkflowOrchestratorConsole from '../components/WorkflowOrchestratorConsole'
import { setWorkflowRpcTransport, type WorkflowRpcTransport } from '../rpc/workflow-rpc-client'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import { computeBlueprintCanvasLayout } from '../utils/blueprint-canvas-layout'

vi.mock('@/components/comment-markdown/comment-markdown-lazy', () => ({
  CommentMarkdownAsync: ({ content }: { content: string }) => <div>{content}</div>
}))

const NOW = '2026-12-28T02:00:00.000Z'

const MOCK_GROUPS: WorkflowBlueprintGroup[] = [
  {
    groupId: 'group_development',
    name: '研发与审计',
    description: '本地研发与交叉审查',
    isBuiltin: true,
    sortOrder: 0,
    createdAt: NOW,
    updatedAt: NOW
  },
  {
    groupId: 'group_content',
    name: '内容与脚本',
    description: '脚本与素材生产',
    isBuiltin: true,
    sortOrder: 1,
    createdAt: NOW,
    updatedAt: NOW
  }
]

const MOCK_BLUEPRINT: WorkflowBlueprint = {
  blueprintId: 'blueprint_development',
  groupId: 'group_development',
  name: '研发迭代与交叉审查流',
  description: '代码实现、并行质检与人工拍板',
  isBuiltin: true,
  revision: 1,
  sortOrder: 0,
  createdAt: NOW,
  updatedAt: NOW,
  inputs: [
    { key: 'goal', label: '迭代目标', kind: 'textarea', required: true },
    { key: 'directory', label: '目标仓库（可选）', kind: 'directory', required: false }
  ],
  stages: [
    {
      stageId: 'stage_implementation',
      title: '拆解与实现',
      nodes: [
        {
          nodeId: 'implement',
          title: '代码实现与单测',
          nodeKind: 'ai',
          cliId: 'codex',
          model: 'gpt-6.1-sol',
          effort: 'high',
          prompt: '{{input.goal}}',
          readonly: false
        }
      ]
    },
    {
      stageId: 'stage_review',
      title: '并行质检与独立复审',
      nodes: [
        {
          nodeId: 'local_checks',
          title: '本地门禁校验',
          nodeKind: 'shell',
          command: 'echo ok',
          rejectPolicy: { targetNodeId: 'implement', maxLoops: 2 }
        },
        {
          nodeId: 'independent_review',
          title: 'Codex 独立只读复审',
          nodeKind: 'ai',
          cliId: 'codex',
          model: 'gpt-6.1-sol',
          effort: 'high',
          prompt: '独立复审 {{prev.summary}}',
          readonly: true,
          rejectPolicy: { targetNodeId: 'implement', maxLoops: 2 }
        }
      ]
    },
    {
      stageId: 'stage_approval',
      title: '人工拍板',
      nodes: [
        {
          nodeId: 'approve_diff',
          title: '审阅 Diff 并放行',
          nodeKind: 'human_gate',
          rejectPolicy: { targetNodeId: 'implement', maxLoops: 2 }
        }
      ]
    }
  ]
}

function makeGateWaitingSnapshot(): WorkflowRunSnapshot {
  return {
    latestSeq: 8,
    pendingInjections: [],
    autonomous: null,
    run: {
      runId: 'run_bp_wait01',
      sessionId: 'sess_bp_wait01',
      threadId: 'run_bp_wait01',
      roundIndex: 1,
      title: '新增导出模块并补单测',
      mode: 'dag_workflow',
      repoPath: null,
      baseRef: null,
      baseCommitSha: null,
      concurrencyLimit: 2,
      state: 'Blocked',
      createdAt: NOW,
      updatedAt: NOW,
      blueprintId: MOCK_BLUEPRINT.blueprintId,
      spec: {
        schemaVersion: '1.1.0',
        sessionId: 'sess_bp_wait01',
        runId: 'run_bp_wait01',
        title: '新增导出模块并补单测',
        mode: 'dag_workflow',
        repoPath: null,
        baseRef: null,
        concurrencyLimit: 2,
        globalConstraints: [],
        nodes: [],
        edges: []
      }
    },
    nodes: [
      {
        runId: 'run_bp_wait01',
        nodeId: 'implement',
        status: 'Done',
        approvalPhase: null,
        revision: 2,
        attemptSeq: 2,
        attemptId: 'att_1',
        activeExecutionId: null,
        subTurnSeq: 1,
        pendingRunIntent: 'none',
        worktreePath: null,
        worktreeBranch: null,
        workspaceIntegrity: 'clean',
        forced: false,
        consumedInputs: [],
        currentManifestId: 'man_impl',
        pendingApprovalManifestId: null,
        promptOverride: null,
        nativeSessionId: null,
        usage: { inputTokens: 100, outputTokens: 80, durationMs: 4200, retryCount: 1 },
        lastError: null,
        attemptStartedAt: NOW,
        finishedAt: NOW
      },
      {
        runId: 'run_bp_wait01',
        nodeId: 'local_checks',
        status: 'Done',
        approvalPhase: null,
        revision: 2,
        attemptSeq: 2,
        attemptId: 'att_2',
        activeExecutionId: null,
        subTurnSeq: 1,
        pendingRunIntent: 'none',
        worktreePath: null,
        worktreeBranch: null,
        workspaceIntegrity: 'clean',
        forced: false,
        consumedInputs: [],
        currentManifestId: 'man_shell',
        pendingApprovalManifestId: null,
        promptOverride: null,
        nativeSessionId: null,
        usage: { inputTokens: 0, outputTokens: 0, durationMs: 1200, retryCount: 0 },
        lastError: null,
        attemptStartedAt: NOW,
        finishedAt: NOW
      },
      {
        runId: 'run_bp_wait01',
        nodeId: 'independent_review',
        status: 'Done',
        approvalPhase: null,
        revision: 2,
        attemptSeq: 2,
        attemptId: 'att_3',
        activeExecutionId: null,
        subTurnSeq: 1,
        pendingRunIntent: 'none',
        worktreePath: null,
        worktreeBranch: null,
        workspaceIntegrity: 'clean',
        forced: false,
        consumedInputs: [],
        currentManifestId: 'man_rev',
        pendingApprovalManifestId: null,
        promptOverride: null,
        nativeSessionId: null,
        usage: { inputTokens: 90, outputTokens: 50, durationMs: 3100, retryCount: 0 },
        lastError: null,
        attemptStartedAt: NOW,
        finishedAt: NOW
      },
      {
        runId: 'run_bp_wait01',
        nodeId: 'approve_diff',
        status: 'WaitingApproval',
        approvalPhase: null,
        revision: 1,
        attemptSeq: 1,
        attemptId: null,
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
        usage: { inputTokens: 0, outputTokens: 0, durationMs: 0, retryCount: 0 },
        lastError: null,
        attemptStartedAt: NOW,
        finishedAt: null
      }
    ],
    blueprintState: {
      transitioning: false,
      blueprintId: MOCK_BLUEPRINT.blueprintId,
      blueprint: MOCK_BLUEPRINT,
      inputs: { goal: '新增导出模块并补单测', directory: '' },
      stageIndex: 2,
      generation: 1,
      rejectCounts: { 'independent_review:implement': 1 },
      rejectHistory: [
        {
          loopIndex: 1,
          fromNodeId: 'independent_review',
          toNodeId: 'implement',
          reason: '请补充空输入边界单测',
          triggeredBy: 'ai_review',
          createdAt: NOW
        }
      ],
      activeRejectEdge: {
        loopIndex: 1,
        fromNodeId: 'independent_review',
        toNodeId: 'implement',
        reason: '请补充空输入边界单测',
        triggeredBy: 'ai_review',
        createdAt: NOW
      },
      rejectReasons: {},
      pendingReject: null,
      circuitBreaker: null,
      gateDecisions: [],
      attempts: [
        {
          nodeId: 'independent_review',
          attemptSeq: 2,
          manifestId: 'man_rev',
          summary: '0 P0 / 0 P1，边界校验通过',
          durationMs: 3100,
          inputTokens: 90,
          outputTokens: 50,
          artifacts: [],
          createdAt: NOW
        }
      ]
    }
  }
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})

afterEach(() => {
  cleanup()
  setWorkflowRpcTransport(null)
  useWorkflowOrchestratorStore.getState().resetForTests()
})

describe('Phase 6A UI: Auto-layout state machine, dual-mode sidebar isolation, gate & dual-tab drawer', () => {
  it('computes left-to-right stage boxes, parallel fan-out/fan-in edges, and ONE unified bottom red feedback bus', () => {
    const layout = computeBlueprintCanvasLayout(MOCK_BLUEPRINT)

    expect(layout.stages).toHaveLength(3)
    expect(layout.stages[0].x).toBeLessThan(layout.stages[1].x)
    expect(layout.stages[1].x).toBeLessThan(layout.stages[2].x)
    expect(layout.stages[2].isHumanGateStage).toBe(true)

    expect(layout.nodes).toHaveLength(4)
    expect(layout.transitionBadges).toHaveLength(1)
    expect(layout.transitionBadges[0]?.label).toBe('门禁')
    expect(layout.transitionBadges[0]?.fromStageIndex).toBe(1)
    // Stage 1 (1 node) -> Stage 2 (2 nodes) = 3 segments via junction; Stage 2 (2 nodes) -> Stage 3 (1 node) = 3 segments
    expect(layout.forwardEdges).toHaveLength(6)

    // All 3 rejecting nodes collapse into ONE horizontal bottom feedback bus with 1 riser to implement
    expect(layout.feedbackBus).not.toBeNull()
    expect(layout.feedbackBus?.drops).toHaveLength(3)
    expect(layout.feedbackBus?.risers).toHaveLength(1)
    expect(layout.feedbackBus?.risers[0].targetNodeId).toBe('implement')
    expect(layout.feedbackBus?.labelText).not.toContain('公共回流主干')
    expect(layout.feedbackBus?.labelText).toContain('最多 2 次')
  })

  it('strictly isolates Solo Chat history sidebar from Orchestration workflow mode groups tree', async () => {
    const pinCalls: unknown[] = []
    const soloRun: WorkflowRunListItem = {
      runId: 'run_solo0001',
      sessionId: 'sess_solo0001',
      threadId: 'run_solo0001',
      roundIndex: 1,
      title: '排查 SQLite 迁移历史',
      mode: 'single_chat',
      repoPath: null,
      state: 'Completed',
      nodeCount: 1,
      doneNodeCount: 1,
      runningNodeCount: 0,
      errorNodeCount: 0,
      waitingApprovalCount: 0,
      pausedNodeCount: 0,
      needsAttention: false,
      hasError: false,
      pinned: false,
      primaryCliId: 'codex',
      primaryModel: 'gpt-6.1-sol',
      primaryEffort: 'high',
      createdAt: NOW,
      updatedAt: NOW
    }
    const blueprintRun: WorkflowRunListItem = {
      ...soloRun,
      runId: 'run_bp_only1',
      sessionId: 'sess_bp_only1',
      threadId: 'run_bp_only1',
      title: '蓝图专属运行记录',
      mode: 'dag_workflow',
      blueprintId: MOCK_BLUEPRINT.blueprintId
    }

    const transport: WorkflowRpcTransport = {
      call: vi.fn(async (method, params) => {
        if (method === 'workflow.run.list') {
          return { runs: [soloRun, blueprintRun], total: 2, limit: 100, offset: 0 } as never
        }
        if (method === 'workflow.blueprintGroup.list') {
          return { groups: MOCK_GROUPS } as never
        }
        if (method === 'workflow.blueprint.list') {
          return { blueprints: [MOCK_BLUEPRINT] } as never
        }
        if (method === 'workflow.blueprint.listRuns') {
          return { runs: [blueprintRun], total: 1, limit: 50, offset: 0 } as never
        }
        if (method === 'workflow.run.readSnapshot') {
          return makeGateWaitingSnapshot() as never
        }
        if (method === 'workflow.run.setPinned') {
          pinCalls.push(params)
          return { ok: true, data: { pinned: true } } as never
        }
        if (method === 'workflow.cli.list') {
          return {
            schemaVersion: '1',
            detectedAt: NOW,
            cached: true,
            platform: 'win32',
            clis: []
          } as never
        }
        if (method === 'workflow.template.list') {
          return { templates: [] } as never
        }
        if (method === 'workflow.prefs.getPlannerModel') {
          return { pref: null, effective: null, fallbackUsed: false } as never
        }
        return { ok: true, data: {} } as never
      }),
      subscribeEvents: vi.fn(async () => ({ unsubscribe: () => {} }))
    }
    setWorkflowRpcTransport(transport)

    render(
      <TooltipProvider>
        <WorkflowOrchestratorConsole />
      </TooltipProvider>
    )

    // Solo mode: left sidebar shows solo run, excludes blueprint run
    await waitFor(() => {
      expect(screen.getByTestId('session-item-run_solo0001')).toBeTruthy()
    })
    expect(screen.queryByTestId('session-item-run_bp_only1')).toBeNull()
    expect(screen.queryByTestId('blueprint-sidebar')).toBeNull()

    // Pin solo run
    fireEvent.click(screen.getByTestId('session-pin-btn-run_solo0001'))
    await waitFor(() => {
      expect(pinCalls).toEqual([{ runId: 'run_solo0001', pinned: true }])
    })

    // Switch top toggle to 编排 -> sidebar switches to BlueprintSidebar with ZERO solo chats
    fireEvent.click(screen.getByTestId('mode-switch-dag-workflow'))
    await waitFor(() => {
      expect(screen.getByTestId('blueprint-sidebar')).toBeTruthy()
      expect(screen.getByTestId('blueprint-item-blueprint_development')).toBeTruthy()
    })
    expect(screen.queryByTestId('solo-chat-sidebar')).toBeNull()
    expect(screen.queryByText('排查 SQLite 迁移历史')).toBeNull()
    expect(screen.getByTestId('blueprint-history-toggle').textContent).toContain('运行记录 (1)')
  })

  it('supports inline human gate approve/reject, optional directory run, and dual-tab node drawer edit without internal jargon', async () => {
    const gateCalls: unknown[] = []
    const updateCalls: unknown[] = []
    const runCalls: unknown[] = []
    const snap = makeGateWaitingSnapshot()

    const transport: WorkflowRpcTransport = {
      call: vi.fn(async (method, params) => {
        if (method === 'workflow.gate.decide') {
          gateCalls.push(params)
          return {
            ok: true,
            data: { decision: 'reject', blueprintState: snap.blueprintState }
          } as never
        }
        if (method === 'workflow.blueprint.update') {
          updateCalls.push(params)
          return {
            ok: true,
            data: { blueprint: { ...MOCK_BLUEPRINT, revision: 2 } }
          } as never
        }
        if (method === 'workflow.blueprint.run') {
          runCalls.push(params)
          return { ok: true, data: { snapshot: snap } } as never
        }
        if (method === 'workflow.run.readSnapshot') {
          return snap as never
        }
        if (method === 'workflow.blueprint.listRuns') {
          return { runs: [], total: 0, limit: 50, offset: 0 } as never
        }
        if (method === 'workflow.node.readDetail') {
          return null as never
        }
        return { ok: true, data: {} } as never
      }),
      subscribeEvents: vi.fn(async () => ({ unsubscribe: () => {} }))
    }
    setWorkflowRpcTransport(transport)

    act(() => {
      useWorkflowOrchestratorStore.setState({
        workbenchMode: 'orchestrate',
        blueprintGroups: MOCK_GROUPS,
        blueprints: [MOCK_BLUEPRINT],
        selectedBlueprintId: MOCK_BLUEPRINT.blueprintId,
        activeBlueprintRunIdByBlueprintId: { [MOCK_BLUEPRINT.blueprintId]: snap.run.runId },
        snapshotsByRunId: {
          [snap.run.runId]: { snapshot: snap, lastSeq: 8, liveLogsByNode: {}, activities: [] }
        }
      })
    })

    render(<BlueprintWorkspaceStage />)

    expect(screen.queryByTestId('blueprint-steward-banner')).toBeNull()
    expect(screen.getByTestId('blueprint-feedback-track')).toBeTruthy()
    expect(screen.getByTestId('blueprint-header-status-pill').textContent).toContain('等待人工拍板')

    expect(screen.queryByTestId('gate-comment-input-approve_diff')).toBeNull()
    expect(screen.queryByTestId('gate-approve-btn-approve_diff')).toBeNull()
    expect(screen.queryByTestId('gate-reject-btn-approve_diff')).toBeNull()
    fireEvent.change(screen.getByTestId('blueprint-gate-focus-comment'), {
      target: { value: '请补充边界异常说明' }
    })
    fireEvent.click(screen.getByTestId('blueprint-gate-focus-reject'))
    await waitFor(() => {
      expect(gateCalls).toHaveLength(1)
    })
    expect(gateCalls[0]).toMatchObject({
      runId: 'run_bp_wait01',
      nodeId: 'approve_diff',
      decision: 'reject',
      comment: '请补充边界异常说明'
    })

    // Click AI review node -> right drawer opens with live tab (showing reject history) & config tab
    fireEvent.click(screen.getByTestId('blueprint-node-card-independent_review'))
    expect(screen.getByTestId('blueprint-node-drawer')).toBeTruthy()
    expect(screen.getByTestId('blueprint-node-live-panel').textContent).toContain(
      '请补充空输入边界单测'
    )

    fireEvent.click(screen.getByTestId('blueprint-drawer-tab-config'))
    expect(screen.getByTestId('blueprint-node-config-form')).toBeTruthy()
    // Plain-language red line: no internal jargon leaked into UI
    const visibleText = document.body.textContent ?? ''
    expect(visibleText).not.toMatch(/\bcliId\b|\beffort\b|\bJSONL\b|公共回流主干|流程管家/)

    // Edit title and blur -> auto-saves without redundant manual save button
    const titleInput = screen.getByTestId('node-config-title-input')
    fireEvent.change(titleInput, { target: { value: '独立只读安全复审' } })
    fireEvent.blur(titleInput)
    await waitFor(() => {
      expect(updateCalls).toHaveLength(1)
    })
    expect(updateCalls[0]).toMatchObject({
      blueprintId: 'blueprint_development',
      expectedRevision: 1,
      node: expect.objectContaining({
        nodeId: 'independent_review',
        title: '独立只读安全复审',
        readonly: true
      })
    })

    // Return to edit mode -> shared ComposerCapsule is available for dispatching runs
    fireEvent.click(screen.getByTestId('blueprint-back-to-edit-btn'))
    await waitFor(() => {
      expect(screen.getByTestId('blueprint-composer-input')).toBeTruthy()
    })
    fireEvent.change(screen.getByTestId('blueprint-composer-input'), {
      target: { value: '无仓库脚本执行验证' }
    })
    fireEvent.click(screen.getByTestId('blueprint-composer-submit-btn'))
    await waitFor(() => {
      expect(runCalls).toHaveLength(1)
    })
    expect(runCalls[0]).toMatchObject({
      blueprintId: 'blueprint_development',
      inputs: { goal: '无仓库脚本执行验证', directory: '' },
      repoPath: null
    })
  })
})
