// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  WorkflowRunListItem,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { DagRoundSection } from '../components/DagRoundSection'
import { NodeEditModal } from '../components/NodeEditModal'
import { NodeEntityCard } from '../components/NodeEntityCard'
import { RunBoardDrawer } from '../components/RunBoardDrawer'
import { RunningProgressRibbon } from '../components/RunningProgressRibbon'
import { SessionSidebar } from '../components/SessionSidebar'
import { setWorkflowRpcTransport, type WorkflowRpcTransport } from '../rpc/workflow-rpc-client'
import { createDraftNode } from '../store/orchestrator-draft-helpers'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'

vi.mock('@/components/comment-markdown/comment-markdown-lazy', () => ({
  CommentMarkdownAsync: ({ content }: { content: string }) => <div>{content}</div>
}))

function makeMockRunSnapshot(
  runId: string,
  nodeStatus: WorkflowRunSnapshot['nodes'][number]['status']
): WorkflowRunSnapshot {
  const now = '2026-01-01T00:00:00.000Z'
  return {
    latestSeq: 2,
    pendingInjections: [],
    run: {
      runId,
      sessionId: `sess_${runId}`,
      threadId: runId,
      roundIndex: 1,
      title: '测试流程',
      mode: 'dag_workflow',
      repoPath: null,
      baseRef: null,
      baseCommitSha: null,
      concurrencyLimit: 1,
      state: nodeStatus === 'WaitingApproval' ? 'Blocked' : 'Running',
      createdAt: now,
      updatedAt: now,
      spec: {
        schemaVersion: '1.1.0',
        sessionId: `sess_${runId}`,
        runId,
        title: '测试流程',
        mode: 'dag_workflow',
        repoPath: null,
        baseRef: null,
        concurrencyLimit: 1,
        globalConstraints: [],
        nodes: [
          {
            nodeId: 'n_step1',
            title: '方案起草',
            cliId: 'codex',
            model: 'gpt-6-luna',
            effort: 'medium',
            prompt: '请起草方案',
            role: 'executor',
            workspacePolicy: 'none',
            approvalPolicy: 'after_run',
            turnTimeoutMs: 60_000,
            hardTimeoutMs: 120_000,
            retryPolicy: { maxAutoRetries: 0, backoffMs: 1000 },
            expectedArtifacts: [],
            contextBudgetBytes: 16_384,
            customCommandRef: null
          }
        ],
        edges: []
      }
    },
    nodes: [
      {
        runId,
        nodeId: 'n_step1',
        status: nodeStatus,
        approvalPhase: nodeStatus === 'WaitingApproval' ? 'post_run' : null,
        attemptSeq: 1,
        subTurnSeq: 1,
        revision: 2,
        activeExecutionId: null,
        pendingRunIntent: 'none',
        worktreePath: null,
        worktreeBranch: null,
        workspaceIntegrity: 'clean',
        currentManifestId: 'man_1',
        pendingApprovalManifestId: nodeStatus === 'WaitingApproval' ? 'man_1' : null,
        consumedInputs: [],
        promptOverride: null,
        nativeSessionId: null,
        lastError: null,
        attemptId: null,
        forced: false,
        usage: {
          inputTokens: 1200,
          outputTokens: 300,
          durationMs: 2500,
          retryCount: 0
        },
        attemptStartedAt: now,
        finishedAt: now
      }
    ]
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

describe('Phase 5A-UX simplification: read-only board, default-hidden card tags, inline approval, remembered project & hover delete', () => {
  it('hides 纪要与产物 button when empty and renders read-only RunBoardDrawer below top bar when populated', () => {
    const snap = makeMockRunSnapshot('run_uxboard1', 'Done')

    // Empty board -> trigger button hidden
    const { rerender } = render(<RunningProgressRibbon snapshot={snap} />)
    expect(screen.queryByTestId('ribbon-board-btn')).toBeNull()
    expect(screen.getByText('展开流程')).toBeTruthy()

    // Populated board -> button visible with count and read-only drawer
    act(() => {
      useWorkflowOrchestratorStore.setState({
        boardByRunId: {
          run_uxboard1: {
            runId: 'run_uxboard1',
            boardPath: 'C:/tmp/run_uxboard1/board.md',
            artifactsDir: 'C:/tmp/run_uxboard1/artifacts',
            entries: [
              {
                id: 'brd_auto1',
                runId: 'run_uxboard1',
                kind: 'decision',
                authorNodeId: 'n_step1',
                authorLabel: '方案起草',
                content: '统一返回 JSON 结构',
                artifactPath: null,
                artifactMime: null,
                pinned: false,
                createdAt: '2026-01-01T00:00:00.000Z'
              }
            ]
          }
        },
        boardDrawerRunId: 'run_uxboard1'
      })
    })

    rerender(
      <>
        <RunningProgressRibbon snapshot={snap} />
        <RunBoardDrawer />
      </>
    )
    expect(screen.getByTestId('ribbon-board-btn').textContent).toContain('纪要与产物')
    expect(screen.getByTestId('run-board-drawer').textContent).toContain('AI 自动沉淀的结论')
    expect(screen.queryByTestId('board-add-input')).toBeNull()
    expect(screen.queryByTestId('board-add-submit')).toBeNull()
    expect(screen.getByTestId('run-board-backdrop').className).toContain('top-11')
  })

  it('hides default unconstrained pills on NodeEntityCard, shows exception pills, and collapses advanced settings in NodeEditModal', () => {
    render(
      <>
        <NodeEntityCard
          testId="card-default"
          title="默认节点"
          cliId="codex"
          model="gpt-6-luna"
          workspacePolicy="none"
          approvalPolicy="auto"
          onClick={() => {}}
        />
        <NodeEntityCard
          testId="card-constrained"
          title="审阅节点"
          cliId="kiro"
          model="claude-sonnet-4.5"
          workspacePolicy="readonly_base"
          approvalPolicy="after_run"
          pinnedSkillsCount={2}
          onClick={() => {}}
        />
      </>
    )

    const defaultCard = screen.getByTestId('card-default')
    expect(defaultCard.textContent).not.toContain('无工作区')
    expect(defaultCard.textContent).not.toContain('自动流转')

    const constrainedCard = screen.getByTestId('card-constrained')
    expect(constrainedCard.textContent).toContain('只读审阅')
    expect(constrainedCard.textContent).toContain('跑完暂停')
    expect(constrainedCard.textContent).toContain('2 技能')

    const draftNode = createDraftNode('codex', {
      title: '测试节点',
      workspacePolicy: 'readonly_base',
      mcpPolicy: 'disabled',
      pinnedSkills: ['code-review-and-quality']
    })
    render(
      <NodeEditModal
        node={draftNode}
        clis={[]}
        projectIsGit
        onClose={() => {}}
        onSave={() => {}}
        onDelete={() => {}}
      />
    )
    const modal = within(screen.getByTestId('node-edit-modal'))
    expect(modal.queryByTestId('node-edit-advanced-panel')).toBeNull()
    expect(modal.getByTestId('node-edit-advanced-summary').textContent).toContain('只读审阅')
    expect(modal.getByTestId('node-edit-advanced-summary').textContent).toContain('1 技能')
    expect(modal.getByText('自动继续')).toBeTruthy()
    expect(modal.getByText('跑完暂停')).toBeTruthy()

    fireEvent.click(modal.getByTestId('node-edit-advanced-toggle'))
    expect(modal.getByTestId('node-edit-advanced-panel')).toBeTruthy()
  })

  it('supports one-click 继续下一步 and 打回重跑 directly on main canvas for WaitingApproval nodes', async () => {
    const snap = makeMockRunSnapshot('run_approve01', 'WaitingApproval')
    const onApproveNode = vi.fn(async () => true)
    const onRejectRetryNode = vi.fn(async () => true)

    render(
      <DagRoundSection
        roundSnapshot={snap}
        showRoundDivider={false}
        activities={[]}
        nodeDetailsByKey={{}}
        onInspect={() => {}}
        onOpenApply={() => {}}
        onApproveNode={onApproveNode}
        onRejectRetryNode={onRejectRetryNode}
      />
    )

    expect(screen.getByText('查看详情')).toBeTruthy()
    fireEvent.click(screen.getByTestId('inline-approve-btn-n_step1'))
    expect(onApproveNode).toHaveBeenCalledWith('run_approve01', 'n_step1')

    fireEvent.click(screen.getByTestId('inline-reject-btn-n_step1'))
    const input = screen.getByTestId('inline-reject-input-n_step1')
    fireEvent.change(input, { target: { value: '请补充边界异常说明' } })
    fireEvent.click(screen.getByTestId('inline-reject-submit-n_step1'))

    await waitFor(() => {
      expect(onRejectRetryNode).toHaveBeenCalledWith(
        'run_approve01',
        'n_step1',
        expect.stringContaining('请补充边界异常说明')
      )
    })
  })

  it('remembers last selected local project for new sessions and deletes sidebar history items with two-step confirm', async () => {
    const store = useWorkflowOrchestratorStore.getState()
    store.updatePaneDraft('primary', {
      workspacePolicy: 'isolated_worktree',
      workspaceLabel: 'my-repo',
      repoPath: 'D:/Projects/my-repo',
      baseRef: 'main'
    })
    // Even if current draft temporarily switches to 无项目, clicking + 新建会话 inherits last project
    store.updatePaneDraft('primary', {
      workspacePolicy: 'none',
      workspaceLabel: '',
      repoPath: '',
      baseRef: 'HEAD'
    })
    store.startNewDraftInPane('primary', 'single_chat')
    expect(useWorkflowOrchestratorStore.getState().panes.primary.draft).toMatchObject({
      workspacePolicy: 'isolated_worktree',
      workspaceLabel: 'my-repo',
      repoPath: 'D:/Projects/my-repo',
      baseRef: 'main'
    })

    const deletedCalls: unknown[] = []
    let remainingRuns: WorkflowRunListItem[] = [
      {
        runId: 'run_hist0001',
        sessionId: 'sess_hist0001',
        threadId: 'run_hist0001',
        roundIndex: 1,
        title: '待删历史会话',
        mode: 'dag_workflow',
        repoPath: null,
        state: 'Blocked',
        needsAttention: true,
        hasError: false,
        nodeCount: 1,
        doneNodeCount: 0,
        runningNodeCount: 0,
        errorNodeCount: 0,
        waitingApprovalCount: 0,
        pausedNodeCount: 0,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }
    ]
    const transport: WorkflowRpcTransport = {
      call: vi.fn(async (method, params) => {
        if (method === 'workflow.run.delete') {
          deletedCalls.push(params)
          remainingRuns = []
          return { ok: true, data: { deletedRunIds: ['run_hist0001'] } } as never
        }
        if (method === 'workflow.run.list') {
          return { runs: remainingRuns, total: remainingRuns.length } as never
        }
        return { ok: true, data: {} } as never
      }),
      subscribeEvents: vi.fn(async () => ({ unsubscribe: () => {} }))
    }
    setWorkflowRpcTransport(transport)

    useWorkflowOrchestratorStore.setState((s) => ({
      runs: remainingRuns,
      runsTotal: 1,
      panes: {
        ...s.panes,
        primary: { ...s.panes.primary, runId: 'run_hist0001' }
      }
    }))

    render(<SessionSidebar />)
    expect(screen.getByText('待确认')).toBeTruthy()
    fireEvent.click(screen.getByTestId('session-delete-btn-run_hist0001'))
    fireEvent.click(screen.getByTestId('session-delete-confirm-run_hist0001'))

    await waitFor(() => {
      expect(deletedCalls).toEqual([{ runId: 'run_hist0001', includeThread: true }])
    })
    expect(useWorkflowOrchestratorStore.getState().panes.primary.runId).toBeNull()
    expect(useWorkflowOrchestratorStore.getState().runs).toHaveLength(0)
  })
})
