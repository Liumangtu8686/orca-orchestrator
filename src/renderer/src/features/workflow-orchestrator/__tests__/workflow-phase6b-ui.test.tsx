// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  UNGROUPED_BLUEPRINT_GROUP_ID,
  type WorkflowBlueprint,
  type WorkflowBlueprintDefinition,
  type WorkflowBlueprintGroup,
  type WorkflowRunListItem,
  type WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { BlueprintSidebar } from '../components/BlueprintSidebar'
import { BlueprintWorkspaceStage } from '../components/BlueprintWorkspaceStage'
import { OrchestratorToggleButton } from '../components/OrchestratorToggleButton'
import { OrchestratorTopBar } from '../components/OrchestratorTopBar'
import { setWorkflowRpcTransport, type WorkflowRpcTransport } from '../rpc/workflow-rpc-client'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import { DEFAULT_DRAFT_BLUEPRINT_NAME, DRAFT_BLUEPRINT_ID } from '../utils/blueprint-distill'

vi.mock('@/components/comment-markdown/comment-markdown-lazy', () => ({
  CommentMarkdownAsync: ({ content }: { content: string }) => <div>{content}</div>
}))

const NOW = '2026-12-28T06:00:00.000Z'

const GROUPS: WorkflowBlueprintGroup[] = [
  {
    groupId: 'group_dev',
    name: '研发与审计',
    description: '',
    isBuiltin: true,
    sortOrder: 0,
    createdAt: NOW,
    updatedAt: NOW
  }
]

function makeSampleBlueprint(overrides: Partial<WorkflowBlueprint> = {}): WorkflowBlueprint {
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

function makeFailedSnapshot(bp: WorkflowBlueprint): WorkflowRunSnapshot {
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

function makeRunListItem(overrides: Partial<WorkflowRunListItem>): WorkflowRunListItem {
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

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})

afterEach(() => {
  cleanup()
  setWorkflowRpcTransport(null)
  useWorkflowOrchestratorStore.getState().resetForTests()
})

describe('Phase 6B UX: Zero-friction draft, full editing, AI draft/adjust, honest view separation, shared Composer', () => {
  it('opens blank canvas directly on + 新建 with optional ungrouped support, disables empty composer, and auto-cleans untouched draft', async () => {
    const bp = makeSampleBlueprint()
    const createdDefs: WorkflowBlueprintDefinition[] = []
    const transport: WorkflowRpcTransport = {
      call: vi.fn(async (method, params) => {
        if (method === 'workflow.blueprintGroup.list') {
          return { groups: [] } as never
        }
        if (method === 'workflow.blueprint.list') {
          return { blueprints: [bp] } as never
        }
        if (method === 'workflow.blueprint.listRuns') {
          return { runs: [], total: 0, limit: 50, offset: 0 } as never
        }
        if (method === 'workflow.blueprint.create') {
          const def = params as WorkflowBlueprintDefinition
          createdDefs.push(def)
          return {
            ok: true,
            data: {
              blueprint: {
                ...def,
                blueprintId: 'blueprint_created01',
                isBuiltin: false,
                revision: 1,
                createdAt: NOW,
                updatedAt: NOW
              }
            }
          } as never
        }
        return { ok: true, data: {} } as never
      }),
      subscribeEvents: vi.fn(async () => ({ unsubscribe: () => {} }))
    }
    setWorkflowRpcTransport(transport)

    act(() => {
      useWorkflowOrchestratorStore.setState({
        workbenchMode: 'orchestrate',
        blueprintGroups: [],
        blueprints: [bp],
        selectedBlueprintId: bp.blueprintId
      })
    })

    render(
      <TooltipProvider>
        <div className="flex h-full">
          <BlueprintSidebar />
          <BlueprintWorkspaceStage />
        </div>
      </TooltipProvider>
    )

    // + 新建 is NEVER disabled even with 0 groups, and opens zero-friction blank canvas with NO modal
    const addBtn = screen.getByTestId('blueprint-add-mode-btn') as HTMLButtonElement
    expect(addBtn.disabled).toBe(false)
    fireEvent.click(addBtn)

    expect(screen.queryByTestId('create-blueprint-modal')).toBeNull()
    expect(screen.getByTestId('blueprint-empty-canvas')).toBeTruthy()
    expect(screen.getByTestId('blueprint-title-display').textContent).toBe(
      DEFAULT_DRAFT_BLUEPRINT_NAME
    )
    expect(useWorkflowOrchestratorStore.getState().draftBlueprint?.groupId).toBe(
      UNGROUPED_BLUEPRINT_GROUP_ID
    )
    // Nothing persisted to SQLite yet (anti-garbage)
    expect(createdDefs).toHaveLength(0)

    // Bottom composer is greyed out with clear hint on empty canvas
    const composerInput = screen.getByTestId('blueprint-composer-input') as HTMLTextAreaElement
    expect(composerInput.disabled).toBe(true)
    expect(composerInput.placeholder).toContain('先生成或添加一个节点即可派发任务')

    // Clicking + 新建 again does NOT create duplicate drafts
    fireEvent.click(addBtn)
    expect(useWorkflowOrchestratorStore.getState().selectedBlueprintId).toBe(DRAFT_BLUEPRINT_ID)

    // Navigating away to an existing blueprint auto-cleans the untouched empty draft
    fireEvent.click(screen.getByTestId(`blueprint-item-${bp.blueprintId}`))
    await waitFor(() => {
      expect(useWorkflowOrchestratorStore.getState().draftBlueprint).toBeNull()
      expect(useWorkflowOrchestratorStore.getState().selectedBlueprintId).toBe(bp.blueprintId)
    })
  })

  it('supports AI drafting on empty canvas (auto-title, no auto-run) and top AI adjust preview/apply on non-empty canvas', async () => {
    const planCalls: unknown[] = []
    const createCalls: WorkflowBlueprintDefinition[] = []
    const updateCalls: unknown[] = []
    const runCalls: unknown[] = []
    let currentBp: WorkflowBlueprint | null = null

    const transport: WorkflowRpcTransport = {
      call: vi.fn(async (method, params) => {
        if (method === 'workflow.plan.generate') {
          planCalls.push(params)
          return {
            ok: true,
            data: {
              requestId: 'req_1',
              plannerCliId: 'codex',
              plannerModel: 'gpt-6.1-sol',
              plannerEffort: 'medium',
              title: '每日发布自检流',
              rationale: '拆分为实现、并行校验与人工复核',
              stages: [
                {
                  edgeTransferMode: 'summary_diff',
                  nodes: [
                    {
                      title: '编写代码',
                      cliId: 'codex',
                      model: 'gpt-6.1-sol',
                      effort: 'high',
                      role: 'executor',
                      prompt: '实现核心改动',
                      workspacePolicy: 'isolated_worktree',
                      approvalPolicy: 'auto'
                    }
                  ]
                },
                {
                  edgeTransferMode: 'summary_diff',
                  nodes: [
                    {
                      title: '运行本地单测',
                      cliId: 'shell',
                      model: null,
                      effort: null,
                      role: 'executor',
                      prompt: 'pnpm test',
                      workspacePolicy: 'isolated_worktree',
                      approvalPolicy: 'auto'
                    },
                    {
                      title: '只读代码审查',
                      cliId: 'agy',
                      model: 'Gemini 4 Neon',
                      effort: 'medium',
                      role: 'reviewer',
                      prompt: '检查边界异常',
                      workspacePolicy: 'readonly_base',
                      approvalPolicy: 'after_run'
                    }
                  ]
                }
              ]
            }
          } as never
        }
        if (method === 'workflow.blueprint.create') {
          const def = params as WorkflowBlueprintDefinition
          createCalls.push(def)
          currentBp = {
            ...def,
            blueprintId: 'blueprint_ai01',
            isBuiltin: false,
            revision: 1,
            createdAt: NOW,
            updatedAt: NOW
          }
          return { ok: true, data: { blueprint: currentBp } } as never
        }
        if (method === 'workflow.blueprint.update') {
          updateCalls.push(params)
          const p = params as { definition?: WorkflowBlueprintDefinition }
          if (currentBp && p.definition) {
            currentBp = { ...currentBp, ...p.definition, revision: currentBp.revision + 1 }
          }
          return { ok: true, data: { blueprint: currentBp } } as never
        }
        if (method === 'workflow.blueprint.run') {
          runCalls.push(params)
          return { ok: true, data: {} } as never
        }
        if (method === 'workflow.blueprintGroup.list') {
          return { groups: GROUPS } as never
        }
        if (method === 'workflow.blueprint.list') {
          return { blueprints: currentBp ? [currentBp] : [] } as never
        }
        if (method === 'workflow.blueprint.listRuns') {
          return { runs: [], total: 0, limit: 50, offset: 0 } as never
        }
        return { ok: true, data: {} } as never
      }),
      subscribeEvents: vi.fn(async () => ({ unsubscribe: () => {} }))
    }
    setWorkflowRpcTransport(transport)

    act(() => {
      useWorkflowOrchestratorStore.getState().startNewBlueprintDraft(UNGROUPED_BLUEPRINT_GROUP_ID)
    })

    render(<BlueprintWorkspaceStage />)

    // Draft via empty canvas AI prompt
    fireEvent.change(screen.getByTestId('blueprint-empty-ai-input'), {
      target: { value: '帮我搭一个写代码加单测再代码审查的发布流' }
    })
    fireEvent.click(screen.getByTestId('blueprint-empty-ai-submit-btn'))

    await waitFor(() => {
      expect(createCalls).toHaveLength(1)
    })
    // Auto-named concise Chinese title, AI node contains {{input.goal}}, shell node does NOT, and NEVER auto-runs
    expect(createCalls[0]!.name).toBe('每日发布自检流')
    expect(runCalls).toHaveLength(0)
    const firstAi = createCalls[0]!.stages[0]!.nodes[0]!
    expect(firstAi.nodeKind === 'ai' && firstAi.prompt.includes('{{input.goal}}')).toBe(true)
    const shellNode = createCalls[0]!.stages[1]!.nodes.find((n) => n.nodeKind === 'shell')
    expect(shellNode?.nodeKind === 'shell' && !shellNode.command.includes('{{input.goal}}')).toBe(
      true
    )

    // Now on non-empty canvas -> open top "AI 调整流程" popover -> preview first -> apply
    fireEvent.click(screen.getByTestId('blueprint-ai-adjust-btn'))
    fireEvent.change(screen.getByTestId('blueprint-ai-adjust-input'), {
      target: { value: '增加一个并行安全审计节点' }
    })
    fireEvent.click(screen.getByTestId('blueprint-ai-adjust-submit-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('blueprint-ai-adjust-preview')).toBeTruthy()
    })
    // Preview must NOT write to DB before user clicks apply
    expect(updateCalls).toHaveLength(0)
    // Incremental call passed draftGoal + currentTrackSummary
    expect(planCalls[1]).toMatchObject({
      draftGoal: expect.any(String),
      currentTrackSummary: expect.stringContaining('编写代码')
    })

    fireEvent.click(screen.getByTestId('blueprint-ai-adjust-apply-btn'))
    await waitFor(() => {
      expect(updateCalls).toHaveLength(1)
    })
    expect(runCalls).toHaveLength(0)
  })

  it('edits stages/nodes directly on canvas with auto-save, cleans dangling rejectPolicy, handles empty stages, and preserves unedited node fields', async () => {
    let bp = makeSampleBlueprint()
    const updatePayloads: unknown[] = []

    const transport: WorkflowRpcTransport = {
      call: vi.fn(async (method, params) => {
        if (method === 'workflow.blueprint.update') {
          updatePayloads.push(params)
          const p = params as {
            expectedRevision: number
            definition?: WorkflowBlueprintDefinition
            node?: WorkflowBlueprint['stages'][number]['nodes'][number]
          }
          expect(p.expectedRevision).toBe(bp.revision)
          if (p.definition) {
            bp = { ...bp, ...p.definition, revision: bp.revision + 1 }
          } else if (p.node) {
            bp = {
              ...bp,
              revision: bp.revision + 1,
              stages: bp.stages.map((s) => ({
                ...s,
                nodes: s.nodes.map((n) => (n.nodeId === p.node!.nodeId ? p.node! : n))
              }))
            }
          }
          return { ok: true, data: { blueprint: bp } } as never
        }
        return { ok: true, data: {} } as never
      }),
      subscribeEvents: vi.fn(async () => ({ unsubscribe: () => {} }))
    }
    setWorkflowRpcTransport(transport)

    act(() => {
      useWorkflowOrchestratorStore.setState({
        workbenchMode: 'orchestrate',
        blueprintGroups: GROUPS,
        blueprints: [bp],
        selectedBlueprintId: bp.blueprintId
      })
    })

    render(<BlueprintWorkspaceStage />)

    // + 添加节点 directly inserts a default node into stage_impl with NO blocking modal
    fireEvent.click(screen.getByTestId('blueprint-stage-add-node-stage_impl'))
    await waitFor(() => {
      expect(bp.stages[0]!.nodes).toHaveLength(2)
    })

    // + 添加阶段 appends a new stage with default node
    fireEvent.click(screen.getByTestId('blueprint-add-stage-end'))
    await waitFor(() => {
      expect(bp.stages).toHaveLength(3)
    })

    // Click 'implement' node -> edit title & blur -> preserves expectedArtifacts & workspacePolicy!
    fireEvent.click(screen.getByTestId('blueprint-node-card-implement'))
    const titleInput = screen.getByTestId('node-config-title-input')
    fireEvent.change(titleInput, { target: { value: '核心编码实现' } })
    fireEvent.blur(titleInput)
    await waitFor(() => {
      expect(bp.stages[0]!.nodes[0]!.title).toBe('核心编码实现')
    })
    expect(bp.stages[0]!.nodes[0]!.expectedArtifacts).toEqual([
      { name: 'patch', path: 'patch.diff', required: false }
    ])
    expect(
      bp.stages[0]!.nodes[0]!.nodeKind === 'ai' && bp.stages[0]!.nodes[0]!.workspacePolicy
    ).toBe('isolated_worktree')

    // Delete 'implement' node -> downstream 'approve_gate' dangling rejectPolicy is cleanly cleared
    fireEvent.click(screen.getByTestId('node-config-delete-btn'))
    await waitFor(() => {
      expect(bp.stages[0]!.nodes.some((n) => n.nodeId === 'implement')).toBe(false)
    })
    const gateNode = bp.stages[1]!.nodes.find((n) => n.nodeId === 'approve_gate')
    expect(gateNode?.rejectPolicy).toBeNull()

    // Delete the sole node of stage_gate -> shows empty stage shell with '删除空阶段'
    fireEvent.click(screen.getByTestId('blueprint-node-delete-approve_gate'))
    await waitFor(() => {
      expect(screen.getByTestId('blueprint-stage-delete-empty-stage_gate')).toBeTruthy()
    })
    fireEvent.click(screen.getByTestId('blueprint-stage-delete-empty-stage_gate'))
    expect(screen.queryByTestId('blueprint-stage-box-stage_gate')).toBeNull()
  })

  it('always opens clean edit view by default (no fake status, no green checkmarks), surfaces live run banner, and converges bottom bar on replay', async () => {
    const bp = makeSampleBlueprint()
    const failedSnap = makeFailedSnapshot(bp)
    const failedRunItem = makeRunListItem({ runId: 'run_hist_fail01', state: 'Failed' })
    const liveRunItem = makeRunListItem({
      runId: 'run_live_001',
      state: 'Running',
      hasError: false,
      waitingApprovalCount: 0,
      waitingGateCount: 0
    })
    const runCalls: unknown[] = []

    const transport: WorkflowRpcTransport = {
      call: vi.fn(async (method, params) => {
        if (method === 'workflow.blueprint.listRuns') {
          return { runs: [failedRunItem, liveRunItem], total: 2, limit: 50, offset: 0 } as never
        }
        if (method === 'workflow.run.readSnapshot') {
          return failedSnap as never
        }
        if (method === 'workflow.blueprint.run') {
          runCalls.push(params)
          return { ok: true, data: { snapshot: failedSnap } } as never
        }
        return { ok: true, data: {} } as never
      }),
      subscribeEvents: vi.fn(async () => ({ unsubscribe: () => {} }))
    }
    setWorkflowRpcTransport(transport)

    act(() => {
      useWorkflowOrchestratorStore.setState({
        workbenchMode: 'orchestrate',
        blueprintGroups: GROUPS,
        blueprints: [bp]
      })
    })
    await act(async () => {
      await useWorkflowOrchestratorStore.getState().selectBlueprint(bp.blueprintId)
    })

    render(<BlueprintWorkspaceStage />)

    // Default view MUST be clean edit view — NEVER overlays historical Failed run!
    expect(screen.getByTestId('blueprint-workspace-stage').getAttribute('data-view-mode')).toBe(
      'edit'
    )
    expect(screen.queryByTestId('blueprint-node-status-implement')).toBeNull()
    expect(screen.queryByTestId('blueprint-header-status-pill')).toBeNull()
    expect(screen.queryByTestId('blueprint-steward-banner')).toBeNull()

    // Edit-mode transition badge is neutral '放行' with NO green checkmark
    const badge = screen.getByTestId('blueprint-transition-badge-0')
    expect(badge.getAttribute('data-transition-state')).toBe('neutral')
    expect(badge.textContent).toBe('放行')
    expect(badge.querySelector('svg')).toBeNull()

    // Live instance entry is surfaced cleanly in top sub-header
    expect(screen.getByTestId('blueprint-live-run-entry')).toBeTruthy()

    // Selecting the failed historical run enters readonly replay mode
    await act(async () => {
      await useWorkflowOrchestratorStore
        .getState()
        .selectBlueprintRun(bp.blueprintId, failedSnap.run.runId)
    })

    await waitFor(() => {
      expect(screen.getByTestId('blueprint-workspace-stage').getAttribute('data-view-mode')).toBe(
        'run_history'
      )
    })
    expect(screen.queryByTestId('blueprint-back-to-edit-btn')).toBeNull()
    // Failed node shows real '未通过', and downstream transition edge stays neutral (NO contradictory green arrow!)
    expect(screen.getByTestId('blueprint-node-status-implement').textContent).toContain('未通过')
    expect(
      screen.getByTestId('blueprint-transition-badge-0').getAttribute('data-transition-state')
    ).toBe('neutral')

    // History replay collapses new-task composer and shows 返回编排 / 再次运行
    expect(screen.queryByTestId('blueprint-composer-input')).toBeNull()
    expect(screen.getByTestId('blueprint-history-replay-bar')).toBeTruthy()

    // Clicking 再次运行 dispatches with historical inputs & repoPath
    fireEvent.click(screen.getByTestId('blueprint-rerun-btn'))
    await waitFor(() => {
      expect(runCalls).toHaveLength(1)
    })
    expect(runCalls[0]).toMatchObject({
      blueprintId: bp.blueprintId,
      inputs: { goal: '修复路由解析 bug', directory: 'D:\\repo-demo' },
      repoPath: 'D:\\repo-demo'
    })

    // Clicking 返回编排 restores clean edit view and shared ComposerCapsule
    fireEvent.click(screen.getByTestId('blueprint-replay-back-btn'))
    await waitFor(() => {
      expect(screen.getByTestId('blueprint-workspace-stage').getAttribute('data-view-mode')).toBe(
        'edit'
      )
      expect(screen.getByTestId('blueprint-composer-input')).toBeTruthy()
    })
  })

  it('reuses ComposerCapsule with isolated workspace binding + 1-click clear and dispatches cleanly', async () => {
    const bp = makeSampleBlueprint()
    const runCalls: unknown[] = []
    const transport: WorkflowRpcTransport = {
      call: vi.fn(async (method, params) => {
        if (method === 'workflow.blueprint.run') {
          runCalls.push(params)
          return { ok: true, data: { snapshot: makeFailedSnapshot(bp) } } as never
        }
        if (method === 'workflow.blueprint.listRuns') {
          return { runs: [], total: 0, limit: 50, offset: 0 } as never
        }
        return { ok: true, data: {} } as never
      }),
      subscribeEvents: vi.fn(async () => ({ unsubscribe: () => {} }))
    }
    setWorkflowRpcTransport(transport)

    act(() => {
      useWorkflowOrchestratorStore.setState({
        workbenchMode: 'orchestrate',
        blueprintGroups: GROUPS,
        blueprints: [bp],
        selectedBlueprintId: bp.blueprintId,
        blueprintWorkspaceBinding: {
          workspacePolicy: 'isolated_worktree',
          workspaceLabel: 'orca-orchestrator',
          repoPath: 'D:\\orca-orchestrator',
          baseRef: 'HEAD'
        }
      })
    })

    render(<BlueprintWorkspaceStage />)

    // Workspace chip displays bound repo and provides 1-click clear
    expect(screen.getByTestId('workspace-bind-trigger').textContent).toContain('orca-orchestrator')
    fireEvent.click(screen.getByTestId('workspace-bind-clear-btn'))
    expect(screen.getByTestId('workspace-bind-trigger').textContent).toContain('无项目')

    // Dispatch with cleared repo -> both repoPath and directory input are cleared
    fireEvent.change(screen.getByTestId('blueprint-composer-input'), {
      target: { value: '重构编排台体验' }
    })
    fireEvent.keyDown(screen.getByTestId('blueprint-composer-input'), { key: 'Enter' })

    await waitFor(() => {
      expect(runCalls).toHaveLength(1)
    })
    expect(runCalls[0]).toMatchObject({
      blueprintId: bp.blueprintId,
      inputs: { goal: '重构编排台体验', directory: '' },
      repoPath: null
    })
  })

  it('cancels in-flight AI draft when leaving empty draft and keeps workspace chip editable on empty canvas', async () => {
    const bp = makeSampleBlueprint()
    const cancelCalls: unknown[] = []
    const createCalls: unknown[] = []
    let resolvePlan: ((val: unknown) => void) | null = null

    const transport: WorkflowRpcTransport = {
      call: vi.fn((method, params) => {
        if (method === 'workflow.plan.generate') {
          return new Promise((resolve) => {
            resolvePlan = resolve
          }) as never
        }
        if (method === 'workflow.plan.cancel') {
          cancelCalls.push(params)
          return Promise.resolve({ ok: true, data: { cancelled: true } }) as never
        }
        if (method === 'workflow.blueprint.create') {
          createCalls.push(params)
          return Promise.resolve({ ok: true, data: { blueprint: bp } }) as never
        }
        if (method === 'workflow.blueprint.listRuns') {
          return Promise.resolve({ runs: [], total: 0, limit: 50, offset: 0 }) as never
        }
        return Promise.resolve({ ok: true, data: {} }) as never
      }),
      subscribeEvents: vi.fn(async () => ({ unsubscribe: () => {} }))
    }
    setWorkflowRpcTransport(transport)

    act(() => {
      useWorkflowOrchestratorStore.setState({
        workbenchMode: 'orchestrate',
        blueprintGroups: GROUPS,
        blueprints: [bp],
        blueprintWorkspaceBinding: {
          workspacePolicy: 'isolated_worktree',
          workspaceLabel: 'orca-orchestrator',
          repoPath: 'D:\\orca-orchestrator',
          baseRef: 'HEAD'
        }
      })
      useWorkflowOrchestratorStore.getState().startNewBlueprintDraft(UNGROUPED_BLUEPRINT_GROUP_ID)
    })

    render(<BlueprintWorkspaceStage />)

    // Even on empty canvas, workspace chip remains clearable before running AI draft
    expect(screen.getByTestId('workspace-bind-clear-btn')).toBeTruthy()
    fireEvent.click(screen.getByTestId('workspace-bind-clear-btn'))
    expect(useWorkflowOrchestratorStore.getState().blueprintWorkspaceBinding.repoPath).toBe('')

    // Start AI draft, then immediately navigate away to existing blueprint
    let draftPromise: Promise<boolean> | undefined
    await act(async () => {
      draftPromise = useWorkflowOrchestratorStore.getState().draftBlueprintWithAi('搭建发布流')
      await useWorkflowOrchestratorStore.getState().selectBlueprint(bp.blueprintId)
    })

    expect(cancelCalls).toHaveLength(1)
    // Even if the stale planner response resolves late, no ghost blueprint is created
    await act(async () => {
      resolvePlan?.({
        ok: true,
        data: {
          requestId: 'stale',
          plannerCliId: 'codex',
          plannerModel: 'gpt-6.1-sol',
          plannerEffort: 'medium',
          title: '幽灵流程',
          rationale: 'stale',
          stages: []
        }
      })
      await draftPromise
    })
    expect(createCalls).toHaveLength(0)
  })

  it('unmounts occluded classic toggle button when open, uses unified top-left back button, and warns/switches uninstalled CLI', async () => {
    const bp = makeSampleBlueprint()
    const updatedNodes: unknown[] = []
    const transport: WorkflowRpcTransport = {
      call: vi.fn(async (method, params) => {
        if (method === 'workflow.blueprint.update') {
          const p = params as { node?: WorkflowBlueprint['stages'][number]['nodes'][number] }
          updatedNodes.push(p.node)
          const stages = bp.stages.map((s) => ({
            ...s,
            nodes: s.nodes.map((n) => (p.node && n.nodeId === p.node.nodeId ? p.node : n))
          }))
          return {
            ok: true,
            data: { blueprint: { ...bp, revision: bp.revision + 1, stages } }
          } as never
        }
        return { ok: true, data: {} } as never
      }),
      subscribeEvents: vi.fn(async () => ({ unsubscribe: () => {} }))
    }
    setWorkflowRpcTransport(transport)

    const mkCli = (id: string, installed: boolean, defaultModel: string) =>
      ({
        id,
        name: id,
        installed,
        online: installed,
        adapterRegistered: true,
        capabilities: { nonInteractive: true, readonlySupported: true },
        availableModels: installed ? [{ id: defaultModel, label: defaultModel }] : [],
        defaultModel,
        supportedEfforts: ['medium']
      }) as never

    act(() => {
      useWorkflowOrchestratorStore.setState({
        consoleOpen: true,
        workbenchMode: 'orchestrate',
        blueprintGroups: GROUPS,
        blueprints: [bp],
        selectedBlueprintId: bp.blueprintId,
        clis: [mkCli('codex', false, 'gpt-6.1-sol'), mkCli('agy', true, 'Gemini 4 Neon')]
      })
    })

    render(
      <TooltipProvider>
        <OrchestratorToggleButton />
        <OrchestratorTopBar />
        <BlueprintWorkspaceStage />
      </TooltipProvider>
    )

    // Classic toggle button must NOT remain mounted underneath while console is open
    expect(screen.queryByTestId('orchestrator-console-toggle')).toBeNull()
    expect(screen.queryByTestId('orchestrator-close-btn')).toBeNull()
    expect(screen.getByTestId('orchestrator-back-btn')).toBeTruthy()
    // Every topbar interactive control must explicitly opt out of Electron drag region
    const topbarControls = document.querySelectorAll('header button, header [role="tab"]')
    expect(topbarControls.length).toBeGreaterThanOrEqual(4)
    topbarControls.forEach((el) => expect(el.className).toContain('[-webkit-app-region:no-drag]'))

    // Uninstalled CLI badge on edit card + warning and one-click switch in drawer
    expect(screen.getByTestId('blueprint-node-cli-missing-implement')).toBeTruthy()
    fireEvent.click(screen.getByTestId('blueprint-node-card-implement'))
    expect(screen.getByTestId('node-config-cli-missing-warning')).toBeTruthy()
    expect(screen.getByTestId('node-config-model-select').textContent).toContain('本机未安装')

    fireEvent.click(screen.getByTestId('node-config-switch-installed-cli-btn'))
    await waitFor(() => {
      expect(updatedNodes).toHaveLength(1)
    })
    expect(updatedNodes[0]).toMatchObject({ nodeId: 'implement', cliId: 'agy' })

    // Mode switch to solo works even while node drawer & history drawer are open
    fireEvent.click(screen.getByTestId('blueprint-history-toggle'))
    expect(useWorkflowOrchestratorStore.getState().blueprintRunHistoryOpen).toBe(true)
    fireEvent.click(screen.getByTestId('mode-switch-single-chat'))
    expect(useWorkflowOrchestratorStore.getState().workbenchMode).toBe('solo')
    expect(useWorkflowOrchestratorStore.getState().blueprintRunHistoryOpen).toBe(false)
    expect(screen.getByTestId('split-view-toggle').className).toContain(
      '[-webkit-app-region:no-drag]'
    )

    // Unified back button closes orchestrator and restores classic toggle button
    fireEvent.click(screen.getByTestId('orchestrator-back-btn'))
    expect(useWorkflowOrchestratorStore.getState().consoleOpen).toBe(false)
    expect(screen.getByTestId('orchestrator-console-toggle')).toBeTruthy()
  })
})
