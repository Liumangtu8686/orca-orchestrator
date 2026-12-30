// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  WorkflowNodeDetailResult,
  WorkflowRunListItem,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { AutonomousTimelineStage } from '../components/AutonomousTimelineStage'
import { SpotlightCommandModal } from '../components/SpotlightCommandModal'
import { DagDispatchStage } from '../components/DagDispatchStage'
import { DagRoundSection } from '../components/DagRoundSection'
import { SessionSidebar } from '../components/SessionSidebar'
import { setWorkflowRpcTransport, type WorkflowRpcTransport } from '../rpc/workflow-rpc-client'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'

vi.mock('@/components/comment-markdown/comment-markdown-lazy', () => ({
  CommentMarkdownAsync: ({ content }: { content: string }) => <div>{content}</div>
}))

function makeGitPlanSnapshot(runId: string, changedFileCount: number): WorkflowRunSnapshot {
  const now = '2026-01-01T00:00:00.000Z'
  return {
    latestSeq: 3,
    pendingInjections: [],
    autonomous: null,
    run: {
      runId,
      sessionId: `sess_${runId}`,
      threadId: runId,
      roundIndex: 1,
      title: '历史静态流程',
      mode: 'dag_workflow',
      repoPath: 'D:/Projects/demo-repo',
      baseRef: 'HEAD',
      baseCommitSha: 'a'.repeat(40),
      concurrencyLimit: 2,
      state: 'Completed',
      createdAt: now,
      updatedAt: now,
      spec: {
        schemaVersion: '1.1.0',
        sessionId: `sess_${runId}`,
        runId,
        title: '历史静态流程',
        mode: 'dag_workflow',
        // Intentionally omit orchestrationMode to verify legacy history defaults to static plan view
        repoPath: 'D:/Projects/demo-repo',
        baseRef: 'HEAD',
        concurrencyLimit: 2,
        globalConstraints: [],
        nodes: [
          {
            nodeId: 'n1_codex',
            title: '代码实现',
            cliId: 'codex',
            customCommandRef: null,
            model: 'gpt-6-luna',
            effort: 'medium',
            prompt: '实现功能',
            role: 'executor',
            workspacePolicy: 'isolated_worktree',
            approvalPolicy: 'auto',
            turnTimeoutMs: 60_000,
            hardTimeoutMs: 120_000,
            retryPolicy: { maxAutoRetries: 0, backoffMs: 1000 },
            expectedArtifacts: [],
            contextBudgetBytes: 16_384
          }
        ],
        edges: []
      }
    },
    nodes: [
      {
        runId,
        nodeId: 'n1_codex',
        status: 'Done',
        approvalPhase: null,
        revision: 2,
        attemptSeq: 1,
        attemptId: 'att_1',
        activeExecutionId: null,
        subTurnSeq: 1,
        pendingRunIntent: 'none',
        worktreePath: 'C:/tmp/wt',
        worktreeBranch: 'wf-b1',
        workspaceIntegrity: 'modified_clean_exit',
        forced: false,
        consumedInputs: [],
        currentManifestId: 'man_1',
        pendingApprovalManifestId: null,
        changedFileCount,
        promptOverride: null,
        nativeSessionId: null,
        usage: { inputTokens: 200, outputTokens: 80, durationMs: 1400, retryCount: 0 },
        lastError: null,
        attemptStartedAt: now,
        finishedAt: now
      }
    ]
  }
}

function makeAutonomousSnapshot(
  runId: string,
  state: 'WaitingUserReply' | 'Completed',
  changedFileCount = 0
): WorkflowRunSnapshot {
  const now = '2026-01-01T00:00:00.000Z'
  return {
    latestSeq: 5,
    pendingInjections: [],
    run: {
      runId,
      sessionId: `sess_${runId}`,
      threadId: runId,
      roundIndex: 1,
      title: '全自动重构测试',
      mode: 'dag_workflow',
      repoPath: 'D:/Projects/demo-repo',
      baseRef: 'HEAD',
      baseCommitSha: 'b'.repeat(40),
      concurrencyLimit: 3,
      state,
      createdAt: now,
      updatedAt: now,
      spec: {
        schemaVersion: '1.1.0',
        sessionId: `sess_${runId}`,
        runId,
        title: '全自动重构测试',
        mode: 'dag_workflow',
        orchestrationMode: 'autonomous',
        autonomousConfig: {
          cliId: 'codex',
          model: 'gpt-6-luna',
          effort: 'medium',
          goal: '帮我重构登录模块并跑单测',
          workspacePolicy: 'isolated_worktree'
        },
        repoPath: 'D:/Projects/demo-repo',
        baseRef: 'HEAD',
        concurrencyLimit: 3,
        globalConstraints: [],
        nodes: [
          {
            nodeId: 'as1_1_codex',
            title: '调研项目结构',
            cliId: 'codex',
            customCommandRef: null,
            model: 'gpt-6-luna',
            effort: 'low',
            prompt: '检查目录结构',
            role: 'reviewer',
            workspacePolicy: 'isolated_worktree',
            approvalPolicy: 'auto',
            turnTimeoutMs: 60_000,
            hardTimeoutMs: 120_000,
            retryPolicy: { maxAutoRetries: 0, backoffMs: 1000 },
            expectedArtifacts: [],
            contextBudgetBytes: 16_384
          }
        ],
        edges: []
      }
    },
    nodes: [
      {
        runId,
        nodeId: 'as1_1_codex',
        status: 'Done',
        approvalPhase: null,
        revision: 2,
        attemptSeq: 1,
        attemptId: 'att_1',
        activeExecutionId: null,
        subTurnSeq: 1,
        pendingRunIntent: 'none',
        worktreePath: 'C:/tmp/wt2',
        worktreeBranch: 'wf-b2',
        workspaceIntegrity: 'modified_clean_exit',
        forced: false,
        consumedInputs: [],
        currentManifestId: 'man_auto1',
        pendingApprovalManifestId: null,
        changedFileCount,
        promptOverride: null,
        nativeSessionId: null,
        usage: { inputTokens: 300, outputTokens: 120, durationMs: 2100, retryCount: 0 },
        lastError: null,
        attemptStartedAt: now,
        finishedAt: now
      }
    ],
    autonomous: {
      runId,
      status: state === 'WaitingUserReply' ? 'waiting_user_reply' : 'finished',
      currentStepIndex: 2,
      steps: [
        {
          stepIndex: 1,
          kind: 'dispatch',
          title: '调研项目结构',
          rationale: '先摸清现有代码组织',
          nodeIds: ['as1_1_codex'],
          createdAt: now,
          completedAt: now
        },
        ...(state === 'WaitingUserReply'
          ? [
              {
                stepIndex: 2,
                kind: 'ask_user' as const,
                title: '需要你确认一个细节',
                rationale: '请选择鉴权方案',
                nodeIds: [],
                askPrompt: {
                  stepIndex: 2,
                  title: '需要你确认一个细节',
                  question: '登录状态存储倾向哪种方式？',
                  options: ['使用 HttpOnly Cookie', '使用 Bearer Token'],
                  recommendedIndex: 0,
                  createdAt: now
                },
                userReply: null,
                createdAt: now,
                completedAt: null
              }
            ]
          : [
              {
                stepIndex: 2,
                kind: 'finish' as const,
                title: '任务完成总结',
                rationale: '已验证通过',
                nodeIds: [],
                summary: '已完成登录模块重构并通过全部校验。',
                createdAt: now,
                completedAt: now
              }
            ])
      ],
      pendingQuestion:
        state === 'WaitingUserReply'
          ? {
              stepIndex: 2,
              title: '需要你确认一个细节',
              question: '登录状态存储倾向哪种方式？',
              options: ['使用 HttpOnly Cookie', '使用 Bearer Token'],
              recommendedIndex: 0,
              createdAt: now
            }
          : null,
      finalSummary: state === 'Completed' ? '已完成登录模块重构并通过全部校验。' : null,
      failureReason: null,
      consecutiveErrorSignature: null,
      consecutiveErrorCount: 0,
      consecutiveStagnantSteps: 0,
      lastKnownDiffFingerprint: null,
      lastKnownConclusionHash: null,
      safetyValveLimit: 25,
      updatedAt: now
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

describe('Phase 5B UI: Autonomous mode toggle, confirmation card, save-as-template & empty-diff guard', () => {
  it('defaults new orchestration draft to 全自动, switches cleanly to 先出方案, and keeps legacy static runs compatible', () => {
    act(() => {
      useWorkflowOrchestratorStore.getState().startNewDraftInPane('primary', 'dag_workflow')
    })
    const { rerender } = render(<DagDispatchStage paneId="primary" snapshot={null} />)

    expect(screen.getByTestId('orch-mode-autonomous-primary').getAttribute('aria-selected')).toBe(
      'true'
    )
    expect(screen.getByTestId('autonomous-model-trigger-primary')).toBeTruthy()
    expect(screen.getByText('开始推进')).toBeTruthy()

    // Switch to 先出方案 -> renders static track
    fireEvent.click(screen.getByTestId('orch-mode-plan-primary'))
    expect(screen.getByTestId('orch-mode-plan-primary').getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('启动编排')).toBeTruthy()

    // Legacy static snapshot (without orchestrationMode) stays on static DAG view
    const legacySnap = makeGitPlanSnapshot('run_legacy_plan1', 0)
    rerender(<DagDispatchStage paneId="primary" snapshot={legacySnap} />)
    expect(screen.queryByTestId('autonomous-timeline-stage')).toBeNull()
    // Leftover "丝带" word is completely gone
    expect(document.body.textContent).not.toContain('丝带')
  })

  it('hides apply-result banner when changedFileCount is 0 and shows it when real file diff exists', () => {
    const emptyDiffSnap = makeGitPlanSnapshot('run_empty_diff1', 0)
    const { rerender } = render(
      <DagRoundSection
        roundSnapshot={emptyDiffSnap}
        showRoundDivider={false}
        activities={[]}
        nodeDetailsByKey={{}}
        onInspect={() => {}}
        onOpenApply={() => {}}
      />
    )
    expect(screen.queryByTestId('open-apply-result-btn')).toBeNull()

    const realDiffSnap = makeGitPlanSnapshot('run_real_diff1', 2)
    rerender(
      <DagRoundSection
        roundSnapshot={realDiffSnap}
        showRoundDivider={false}
        activities={[]}
        nodeDetailsByKey={{}}
        onInspect={() => {}}
        onOpenApply={() => {}}
      />
    )
    expect(screen.getByTestId('open-apply-result-btn')).toBeTruthy()
  })

  it('submits confirmation card reply and displays orange 待回复 badge in sidebar', async () => {
    const replyCalls: unknown[] = []
    const snap = makeAutonomousSnapshot('run_auto_wait1', 'WaitingUserReply')
    const transport: WorkflowRpcTransport = {
      call: vi.fn(async (method, params) => {
        if (method === 'workflow.autonomous.reply') {
          replyCalls.push(params)
          return { ok: true, data: { resumed: true, stepIndex: 2 } } as never
        }
        if (method === 'workflow.run.readSnapshot') {
          return snap as never
        }
        if (method === 'workflow.run.list') {
          return { runs: [], total: 0, limit: 100, offset: 0 } as never
        }
        if (method === 'workflow.run.getBoard') {
          return null as never
        }
        return { ok: true, data: {} } as never
      }),
      subscribeEvents: vi.fn(async () => ({ unsubscribe: () => {} }))
    }
    setWorkflowRpcTransport(transport)

    const waitItem: WorkflowRunListItem = {
      runId: 'run_auto_wait1',
      sessionId: 'sess_auto_wait1',
      threadId: 'run_auto_wait1',
      roundIndex: 1,
      title: '全自动重构测试',
      mode: 'dag_workflow',
      orchestrationMode: 'autonomous',
      repoPath: null,
      state: 'WaitingUserReply',
      nodeCount: 1,
      doneNodeCount: 1,
      runningNodeCount: 0,
      errorNodeCount: 0,
      waitingApprovalCount: 0,
      pausedNodeCount: 0,
      waitingUserReply: true,
      needsAttention: true,
      hasError: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
    act(() => {
      useWorkflowOrchestratorStore.setState({ runs: [waitItem], runsTotal: 1 })
    })

    render(
      <>
        <SessionSidebar />
        <AutonomousTimelineStage paneId="primary" snapshot={snap} />
      </>
    )

    expect(screen.getByText('待回复')).toBeTruthy()
    expect(screen.getByTestId('autonomous-header-status').textContent).toContain(
      '全自动推进 · 第 2 步 · 等待你的决定'
    )
    expect(screen.getByText('推荐')).toBeTruthy()
    // Empty diff -> apply banner hidden in autonomous mode too
    expect(screen.queryByTestId('open-apply-result-btn')).toBeNull()

    fireEvent.click(screen.getByTestId('autonomous-option-1'))
    fireEvent.change(screen.getByTestId('autonomous-reply-input'), {
      target: { value: '顺便加单元测试' }
    })
    fireEvent.click(screen.getByTestId('autonomous-confirm-btn'))

    await waitFor(() => {
      expect(replyCalls).toHaveLength(1)
    })
    expect(replyCalls[0]).toMatchObject({
      runId: 'run_auto_wait1',
      selectedOption: '使用 Bearer Token',
      freeText: '顺便加单元测试'
    })
  })

  it('continues a finished autonomous run from the follow-up bar by click and Enter', async () => {
    const resumeCalls: unknown[] = []
    let rejectResume = false
    const transport: WorkflowRpcTransport = {
      call: vi.fn(async (method, params) => {
        if (method === 'workflow.autonomous.resume') {
          resumeCalls.push(params)
          if (rejectResume) {
            return {
              ok: false,
              message: '主控续跑被拒绝',
              code: 'INVALID_STATE_TRANSITION'
            } as never
          }
          return { ok: true, data: { resumed: true } } as never
        }
        if (method === 'workflow.run.list') {
          return { runs: [], total: 0, limit: 100, offset: 0 } as never
        }
        if (method === 'workflow.solo.threads.list') {
          return { threads: [] } as never
        }
        return null as never
      }),
      subscribeEvents: vi.fn(async () => ({ unsubscribe: () => {} }))
    }
    setWorkflowRpcTransport(transport)

    const doneSnap = makeAutonomousSnapshot('run_auto_done1', 'Completed', 1)
    render(<AutonomousTimelineStage paneId="primary" snapshot={doneSnap} />)

    expect(screen.getByTestId('open-apply-result-btn')).toBeTruthy()
    expect(screen.queryByTestId('autonomous-save-template-btn')).toBeNull()
    expect(screen.getByPlaceholderText('继续补充需求、修改结果，或开始下一阶段...')).toBeTruthy()

    const input = screen.getByTestId('autonomous-followup-input')
    fireEvent.change(input, { target: { value: '再补一轮验收' } })
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13, shiftKey: true })
    expect(resumeCalls).toHaveLength(0)

    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13 })
    await waitFor(() => {
      expect(resumeCalls).toHaveLength(1)
    })
    expect(resumeCalls[0]).toMatchObject({ runId: 'run_auto_done1', followUp: '再补一轮验收' })
    expect((input as HTMLTextAreaElement).value).toBe('')

    fireEvent.change(input, { target: { value: '点击也要发出去' } })
    fireEvent.click(screen.getByTestId('autonomous-followup-send'))
    await waitFor(() => {
      expect(resumeCalls).toHaveLength(2)
    })
    expect(resumeCalls[1]).toMatchObject({ runId: 'run_auto_done1', followUp: '点击也要发出去' })
    expect((input as HTMLTextAreaElement).value).toBe('')

    rejectResume = true
    fireEvent.change(input, { target: { value: '这次会失败' } })
    fireEvent.click(screen.getByTestId('autonomous-followup-send'))
    await waitFor(() => {
      expect(screen.getByTestId('autonomous-followup-error').textContent).toContain('发送失败')
    })
    expect((input as HTMLTextAreaElement).value).toBe('这次会失败')
    expect(useWorkflowOrchestratorStore.getState().notice?.text).toContain('主控续跑被拒绝')
  })

  it('reads autonomous step output in a detail modal without the inject form', () => {
    const doneSnap = makeAutonomousSnapshot('run_reader_1', 'Completed', 0)
    const node = doneSnap.nodes[0]
    if (!node) {
      throw new Error('missing node')
    }
    const detail: WorkflowNodeDetailResult = {
      runId: doneSnap.run.runId,
      nodeId: node.nodeId,
      node,
      manifest: {
        manifestId: 'man_reader',
        runId: doneSnap.run.runId,
        nodeId: node.nodeId,
        attemptSeq: 1,
        baseCommitSha: null,
        summary: '方案正文：先改 AuthService，再补竞态测试。',
        changedFiles: [],
        patchFilePath: null,
        patchTruncated: false,
        patchBytes: 0,
        artifacts: [],
        superseded: false,
        createdAt: '2026-01-01T00:00:00.000Z'
      },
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
      chatTurns: [],
      blueprintAttempts: []
    }
    const key = `${doneSnap.run.runId}::${node.nodeId}`
    act(() => {
      useWorkflowOrchestratorStore.setState({
        inspectorTarget: { runId: doneSnap.run.runId, nodeId: node.nodeId },
        snapshotsByRunId: {
          [doneSnap.run.runId]: {
            snapshot: doneSnap,
            lastSeq: doneSnap.latestSeq,
            liveLogsByNode: {},
            activities: []
          }
        },
        nodeDetailsByKey: { [key]: detail }
      })
    })

    render(<SpotlightCommandModal />)
    expect(screen.getByTestId('spotlight-reader-meta').textContent).toContain('调研项目结构')
    expect(screen.getByTestId('spotlight-output-body').textContent).toContain(
      '方案正文：先改 AuthService'
    )
    expect(screen.queryByText('当前节点尚无代码 Diff 输出')).toBeNull()
    expect(screen.queryByTestId('spotlight-inject-input')).toBeNull()
    expect(screen.queryByText('注入并继续')).toBeNull()
    expect(screen.queryByText('回合边界续跑')).toBeNull()
    expect(screen.queryByTestId('spotlight-retry-btn')).toBeNull()

    const diffText = [
      'diff --git a/a.ts b/a.ts',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1 +1 @@',
      '-old',
      '+new'
    ].join('\n')
    act(() => {
      useWorkflowOrchestratorStore.setState({
        nodeDetailsByKey: {
          [key]: {
            ...detail,
            diff: {
              available: true,
              totalBytes: diffText.length,
              offsetBytes: 0,
              limitBytes: 65_536,
              content: diffText,
              hasMore: false
            }
          }
        }
      })
    })
    expect(screen.queryByTestId('spotlight-output-body')).toBeNull()
    expect(screen.queryByText('当前节点尚无代码 Diff 输出')).toBeNull()
    expect(screen.getByText('a.ts')).toBeTruthy()

    act(() => {
      const current = useWorkflowOrchestratorStore.getState().snapshotsByRunId[doneSnap.run.runId]
      if (!current) {
        return
      }
      useWorkflowOrchestratorStore.setState({
        snapshotsByRunId: {
          [doneSnap.run.runId]: {
            ...current,
            snapshot: {
              ...current.snapshot,
              nodes: current.snapshot.nodes.map((item) =>
                item.nodeId === node.nodeId ? { ...item, status: 'Error' } : item
              )
            }
          }
        }
      })
    })
    expect(screen.getByTestId('spotlight-retry-btn').textContent).toContain('销毁重跑')
    expect(screen.queryByTestId('spotlight-inject-input')).toBeNull()
  })

  it('renders clean final conclusion preview on completed autonomous cards instead of opening preamble or agy JSONL headers', () => {
    const doneSnap = makeAutonomousSnapshot('run_auto_preview1', 'Completed', 0)
    const key = `${doneSnap.run.runId}::as1_1_codex`
    act(() => {
      useWorkflowOrchestratorStore.setState({
        nodeDetailsByKey: {
          [key]: {
            runId: doneSnap.run.runId,
            nodeId: 'as1_1_codex',
            node: doneSnap.nodes[0],
            manifest: {
              manifestId: 'man_preview1',
              runId: doneSnap.run.runId,
              nodeId: 'as1_1_codex',
              attemptSeq: 1,
              baseCommitSha: null,
              summary: [
                '{"event":"init","conversation_id":"abc-123","init":{"model":"gemini-4-neon"}}',
                '{"event":"result","result":{"conversation_id":"abc-123","status":"SUCCESS","response":"我会按项目结构先做只读调研，确认各目录职责。\\n\\n## 最终结论\\n核心登录鉴权位于 AuthService.ts，已定位 2 处竞态风险。"}}'
              ].join('\n'),
              changedFiles: [],
              patchFilePath: null,
              patchTruncated: false,
              patchBytes: 0,
              artifacts: [],
              superseded: false,
              createdAt: '2026-01-01T00:00:00.000Z'
            },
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
            chatTurns: []
          }
        }
      })
    })

    render(<AutonomousTimelineStage paneId="primary" snapshot={doneSnap} />)
    const card = screen.getByTestId('autonomous-task-card-as1_1_codex')
    expect(card.textContent).toContain('核心登录鉴权位于 AuthService.ts')
    expect(card.textContent).not.toContain('"event":"init"')
    expect(card.textContent).not.toContain('我会按项目结构先做只读调研')
  })
})
