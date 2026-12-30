// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type {
  SoloThreadSnapshot,
  SoloUnifiedThreadListItem
} from '../../../../../shared/workflow/workflow-phase6d-types'
import type {
  BlueprintNode,
  WorkflowBlueprint
} from '../../../../../shared/workflow/workflow-phase6a-types'
import {
  WORKFLOW_SCHEMA_VERSION,
  type CliRadarEntry,
  type NodeRuntimeRecord,
  type WorkflowNodeDetailResult,
  type WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { AutonomousQuestionCard } from '../components/AutonomousQuestionCard'
import { AutonomousTimelineStage } from '../components/AutonomousTimelineStage'
import { BlueprintNodeDrawer } from '../components/BlueprintNodeDrawer'
import { SessionSidebar } from '../components/SessionSidebar'
import { SingleChatStage } from '../components/SingleChatStage'
import { SoloChatWorkspace } from '../components/SoloChatWorkspace'
import { setWorkflowRpcTransport } from '../rpc/workflow-rpc-client'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'

vi.mock('@/components/comment-markdown/comment-markdown-lazy', () => ({
  CommentMarkdownAsync: ({ content }: { content: string }) => <div>{content}</div>
}))

function radarCli(
  id: string,
  name: string,
  command: string,
  model: string,
  effortSupport: CliRadarEntry['effortSupport'],
  supportedEfforts: CliRadarEntry['supportedEfforts']
): CliRadarEntry {
  return {
    id,
    name,
    primary: id === 'grok',
    installed: true,
    online: true,
    status: 'online',
    command,
    executable: command,
    version: '1.0.0',
    authDetail: null,
    capabilitiesSource: 'live_verified',
    capabilities: {
      nonInteractive: true,
      streamingJson: true,
      readonlySupported: true,
      interruptVerified: true
    },
    adapterRegistered: true,
    latencyMs: 1,
    availableModels: [{ id: model, label: model }],
    defaultModel: model,
    supportedEfforts,
    effortSupport
  }
}

const CLIS: CliRadarEntry[] = [
  radarCli('agy', 'Antigravity', 'agy', 'gemini-3-flash', 'full', ['low', 'medium', 'high']),
  radarCli('grok', 'Grok', 'grok', 'grok-4.5', 'full', ['low', 'medium', 'high']),
  radarCli('cursor', 'Cursor', 'cursor-agent', 'auto', 'none', [])
]

function makeAutonomousRunSnapshot(
  state: 'Failed' | 'Paused' | 'WaitingUserReply'
): WorkflowRunSnapshot {
  const now = new Date().toISOString()
  return {
    run: {
      runId: 'run_auto_6d_01',
      sessionId: 'sess_auto_6d_01',
      threadId: 'run_auto_6d_01',
      roundIndex: 1,
      title: '设计催婚消消乐系统',
      mode: 'dag_workflow',
      repoPath: null,
      baseRef: null,
      baseCommitSha: null,
      concurrencyLimit: 2,
      state,
      spec: {
        schemaVersion: WORKFLOW_SCHEMA_VERSION,
        sessionId: 'sess_auto_6d_01',
        runId: 'run_auto_6d_01',
        threadId: 'run_auto_6d_01',
        roundIndex: 1,
        title: '设计催婚消消乐系统',
        mode: 'dag_workflow',
        orchestrationMode: 'autonomous',
        autonomousConfig: {
          cliId: 'codex',
          model: 'gpt-5.6-luna',
          effort: null,
          goal: '设计催婚消消乐系统',
          workspacePolicy: 'none'
        },
        repoPath: null,
        baseRef: null,
        concurrencyLimit: 2,
        globalConstraints: [],
        nodes: [],
        edges: []
      },
      createdAt: now,
      updatedAt: now
    },
    nodes: [],
    pendingInjections: [],
    autonomous: {
      runId: 'run_auto_6d_01',
      status:
        state === 'Paused'
          ? 'paused'
          : state === 'WaitingUserReply'
            ? 'waiting_user_reply'
            : 'failed',
      currentStepIndex: 2,
      steps: [],
      pendingQuestion: null,
      finalSummary: null,
      failureReason: state === 'Failed' ? 'ActionRequiredError: billing setup required' : null,
      consecutiveErrorSignature: null,
      consecutiveErrorCount: 0,
      consecutiveStagnantSteps: 0,
      lastKnownDiffFingerprint: null,
      lastKnownConclusionHash: null,
      safetyValveLimit: 25,
      updatedAt: now
    },
    latestSeq: 5
  }
}

beforeEach(() => {
  useWorkflowOrchestratorStore.getState().resetForTests()
  useWorkflowOrchestratorStore.setState({
    clis: CLIS,
    plannerModelPref: { cliId: 'codex', model: 'gpt-6-luna', effort: 'medium' },
    plannerModelEffective: { cliId: 'codex', model: 'gpt-6-luna', effort: 'medium' }
  })
})

afterEach(() => {
  cleanup()
  setWorkflowRpcTransport(null)
})

describe('Phase 6D UI Shell Integration (Model Sync, Error Badges, Pause/Retry)', () => {
  it('drops the pane send lock when a new solo chat starts', () => {
    useWorkflowOrchestratorStore.setState((state) => ({
      inFlightActions: {
        ...state.inFlightActions,
        'send_solo:primary': true,
        'send_chat:primary': true
      }
    }))
    useWorkflowOrchestratorStore.getState().startNewDraftInPane('primary', 'single_chat')
    const inFlight = useWorkflowOrchestratorStore.getState().inFlightActions
    expect(inFlight['send_solo:primary']).toBeUndefined()
    expect(inFlight['send_chat:primary']).toBeUndefined()
  })

  it('displays exact persisted gpt-5.6-luna in both sidebar and top header (never drifts to gpt-6-luna)', () => {
    const snap = makeAutonomousRunSnapshot('Failed')
    const threads: SoloUnifiedThreadListItem[] = [
      {
        id: snap.run.runId,
        kind: 'workflow_autonomous',
        threadId: null,
        runId: snap.run.runId,
        title: snap.run.title,
        cliId: 'codex',
        model: 'gpt-5.6-luna',
        effort: null,
        workspaceDir: null,
        status: 'Failed',
        hasError: true,
        needsAttention: true,
        waitingUserReply: false,
        isPaused: false,
        pinned: false,
        summaryPreview: '',
        createdAt: snap.run.createdAt,
        updatedAt: snap.run.updatedAt
      },
      {
        id: 'run_paused_02',
        kind: 'workflow_autonomous',
        threadId: null,
        runId: 'run_paused_02',
        title: '暂停中的任务',
        cliId: 'grok',
        model: 'grok-4.5',
        effort: 'low',
        workspaceDir: null,
        status: 'Paused',
        hasError: false,
        needsAttention: false,
        waitingUserReply: false,
        isPaused: true,
        pinned: false,
        summaryPreview: '',
        createdAt: snap.run.createdAt,
        updatedAt: snap.run.updatedAt
      }
    ]
    useWorkflowOrchestratorStore.setState({ soloThreads: threads })

    render(
      <div>
        <SessionSidebar />
        <SoloChatWorkspace paneId="primary" snapshot={snap} />
      </div>
    )

    // Sidebar marks Error as 报错 (not 待确认) and Paused as 已暂停
    expect(screen.getByTestId(`session-error-badge-${snap.run.runId}`).textContent).toBe('报错')
    expect(screen.getByTestId('session-paused-badge-run_paused_02').textContent).toBe('已暂停')

    expect(screen.queryByTestId('solo-header-model-trigger-primary')).toBeNull()
    const modelTrigger = screen.getByTestId('solo-model-trigger-primary')
    expect(modelTrigger.textContent).toContain('gpt-5.6-luna')
    expect(modelTrigger.textContent).not.toContain('gpt-6-luna')
    expect(
      screen
        .getAllByRole('button')
        .filter((button) => (button.getAttribute('data-testid') ?? '').includes('model-trigger'))
    ).toHaveLength(1)

    // Failed autonomous timeline shows plain-language error and retry button (not dead text 本次推进已结束)
    expect(screen.getByTestId('autonomous-failed-card').textContent).toContain('计费')
    expect(screen.getByTestId('autonomous-footer-retry-btn')).toBeTruthy()
    expect(screen.queryByText('本次推进已结束')).toBeNull()
  })

  it('syncs top and bottom models on native_acp error thread and renders error card with retry button', async () => {
    const now = new Date().toISOString()
    const soloSnap: SoloThreadSnapshot = {
      thread: {
        threadId: 'solo_err_01',
        kind: 'native_acp',
        activeNativeSessionId: 'acp_1',
        runId: null,
        supersededRunId: null,
        title: 'are you not logged in?',
        cliId: 'grok',
        model: 'grok-4.5',
        effort: 'low',
        workspaceDir: null,
        lastStatus: 'error',
        lastError: {
          code: 'PROCESS_TEARDOWN_TIMEOUT',
          message: 'PROCESS_TEARDOWN_TIMEOUT: timed out',
          recoverable: true
        },
        pinned: false,
        createdAt: now,
        updatedAt: now
      },
      segments: [],
      turns: [
        {
          turnId: 'trn_1',
          clientTurnId: 'c_1',
          segmentSeq: 1,
          cliId: 'grok',
          model: 'grok-4.5',
          effort: 'low',
          userMessage: 'are you not logged in?',
          attachments: [],
          assistantText: '',
          toolActions: [],
          usage: {
            inputTokens: null,
            outputTokens: null,
            contextUsedTokens: null,
            contextWindowTokens: null
          },
          durationMs: 1200,
          status: 'error',
          error: { code: 'PROCESS_TEARDOWN_TIMEOUT', message: 'timed out', recoverable: true },
          createdAt: now,
          completedAt: now
        }
      ],
      activeTurn: null,
      latestSeq: 2
    }

    const updateModelSpy = vi.fn().mockResolvedValue({
      ok: true,
      data: {
        thread: { ...soloSnap.thread, cliId: 'cursor', model: 'auto', effort: null }
      }
    })
    setWorkflowRpcTransport({
      call: async (method, params) => {
        if (method === 'workflow.solo.thread.get') {
          return soloSnap as never
        }
        if (method === 'workflow.solo.thread.updateModel') {
          return updateModelSpy(params) as never
        }
        if (method === 'workflow.solo.threads.list') {
          return { threads: [] } as never
        }
        return { ok: true, data: {} } as never
      },
      subscribeEvents: async () => ({ unsubscribe: () => {} }),
      subscribeSoloEvents: async () => ({ unsubscribe: () => {} })
    })

    useWorkflowOrchestratorStore.setState((s) => ({
      panes: {
        ...s.panes,
        primary: { ...s.panes.primary, runId: null, soloThreadId: 'solo_err_01' }
      },
      soloSnapshotsByThreadId: { solo_err_01: soloSnap }
    }))

    render(<SoloChatWorkspace paneId="primary" snapshot={null} />)

    // Renders plain-language error card + retry button
    expect(screen.getByTestId('solo-error-card').textContent).toContain('响应超时')
    expect(screen.getByTestId('solo-error-retry-btn')).toBeTruthy()
    expect(screen.getByTestId('solo-error-switch-model-btn')).toBeTruthy()

    // Bottom model picker is NOT read-only when idle/error
    const bottomTrigger = screen.getByTestId('single-chat-primary-model-trigger')
    expect((bottomTrigger as HTMLButtonElement).disabled).toBe(false)
    expect(bottomTrigger.textContent).toContain('grok-4.5')

    expect(screen.queryByTestId('solo-header-model-trigger-primary')).toBeNull()
    fireEvent.click(screen.getByTestId('single-chat-primary-model-trigger'))
    fireEvent.click(screen.getByTestId('cli-tab-cursor'))
    fireEvent.click(screen.getByTestId('model-option-cursor-auto'))

    await waitFor(() => expect(updateModelSpy).toHaveBeenCalledTimes(1))
    await waitFor(() => {
      expect(screen.getByTestId('single-chat-primary-model-trigger').textContent).toContain(
        'Cursor'
      )
    })
  })

  it('shows pause button label and submits pause intent in AutonomousQuestionCard, and shows resume button in paused timeline', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true)
    render(
      <AutonomousQuestionCard
        prompt={{
          stepIndex: 2,
          title: '账号待处理',
          question: '是否先暂停？',
          options: ['继续尝试', '先暂停，待账号可用后再继续'],
          optionIntents: ['continue', 'pause'],
          recommendedIndex: 1,
          createdAt: new Date().toISOString()
        }}
        submitting={false}
        onSubmit={onSubmit}
      />
    )

    const confirmBtn = screen.getByTestId('autonomous-confirm-btn')
    expect(confirmBtn.textContent).toContain('确认并暂停')
    fireEvent.click(confirmBtn)
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith('先暂停，待账号可用后再继续', null, 'pause')
    )

    fireEvent.click(screen.getByTestId('autonomous-pause-btn'))
    await waitFor(() => expect(onSubmit).toHaveBeenLastCalledWith('先暂停', null, 'pause'))

    fireEvent.change(screen.getByTestId('autonomous-reply-input'), {
      target: { value: '改用备用账号继续' }
    })
    expect(screen.getByTestId('autonomous-confirm-btn').textContent).toContain('确认并继续')
    fireEvent.click(screen.getByTestId('autonomous-confirm-btn'))
    await waitFor(() => expect(onSubmit).toHaveBeenLastCalledWith(null, '改用备用账号继续', null))

    fireEvent.change(screen.getByTestId('autonomous-reply-input'), {
      target: { value: '先暂停' }
    })
    expect(screen.getByTestId('autonomous-confirm-btn').textContent).toContain('确认并暂停')
    fireEvent.click(screen.getByTestId('autonomous-confirm-btn'))
    await waitFor(() => expect(onSubmit).toHaveBeenLastCalledWith(null, '先暂停', 'pause'))

    cleanup()
    const pausedSnap = makeAutonomousRunSnapshot('Paused')
    render(<AutonomousTimelineStage paneId="primary" snapshot={pausedSnap} />)
    expect(screen.getByTestId('autonomous-paused-card')).toBeTruthy()
    expect(screen.getByTestId('autonomous-resume-btn')).toBeTruthy()
    expect(screen.getByTestId('autonomous-footer-resume-btn')).toBeTruthy()
  })

  it('folds solo thinking after the answer starts and sends direct chat on Enter', async () => {
    const now = '2026-12-30T00:00:00.000Z'
    const usage = {
      inputTokens: null,
      outputTokens: null,
      contextUsedTokens: null,
      contextWindowTokens: null
    }
    const soloSnap: SoloThreadSnapshot = {
      thread: {
        threadId: 'solo_think_01',
        kind: 'native_acp',
        activeNativeSessionId: 'acp_think',
        runId: null,
        supersededRunId: null,
        title: '思考流',
        cliId: 'grok',
        model: 'grok-4.5',
        effort: 'high',
        workspaceDir: null,
        lastStatus: 'idle',
        lastError: null,
        pinned: false,
        createdAt: now,
        updatedAt: now
      },
      segments: [],
      turns: [
        {
          turnId: 'trn_think',
          clientTurnId: 'c_think',
          segmentSeq: 1,
          cliId: 'grok',
          model: 'grok-4.5',
          effort: 'high',
          userMessage: '先想想',
          attachments: [],
          assistantText: '正文已经开始',
          thinkingText: '先拆登录态',
          thinkingMs: 1800,
          toolActions: [],
          usage,
          durationMs: 1800,
          status: 'done',
          error: null,
          createdAt: now,
          completedAt: now
        },
        {
          turnId: 'trn_zero',
          clientTurnId: 'c_zero',
          segmentSeq: 2,
          cliId: 'grok',
          model: 'grok-4.5',
          effort: 'high',
          userMessage: '没计时',
          attachments: [],
          assistantText: '结果',
          thinkingText: '想过但没有计时',
          thinkingMs: 0,
          toolActions: [],
          usage,
          durationMs: 10,
          status: 'done',
          error: null,
          createdAt: now,
          completedAt: now
        },
        {
          turnId: 'trn_plain',
          clientTurnId: 'c_plain',
          segmentSeq: 3,
          cliId: 'cursor',
          model: 'auto',
          effort: null,
          userMessage: '直接答',
          attachments: [],
          assistantText: '没有思考流',
          toolActions: [],
          usage,
          durationMs: 10,
          status: 'done',
          error: null,
          createdAt: now,
          completedAt: now
        }
      ],
      activeTurn: {
        turnId: 'trn_live',
        clientTurnId: 'c_live',
        segmentSeq: 4,
        cliId: 'grok',
        model: 'grok-4.5',
        effort: 'high',
        userMessage: '继续想',
        attachments: [],
        assistantText: '',
        thinkingText: '正在组织步骤',
        thinkingStartedAt: now,
        thinkingMs: 0,
        toolActions: [],
        usage,
        status: 'running',
        pendingApproval: null,
        startedAt: now,
        seq: 4
      },
      latestSeq: 4
    }

    const { rerender } = render(
      <SingleChatStage paneId="primary" snapshot={null} soloSnapshot={soloSnap} />
    )
    expect(screen.getAllByTestId('solo-thinking-block')).toHaveLength(3)
    expect(screen.getByText('已思考 1.8s')).toBeTruthy()
    expect(screen.getByText('已思考')).toBeTruthy()
    expect(screen.queryByText('已思考 0.0s')).toBeNull()
    expect(screen.getByText('思考过程')).toBeTruthy()
    expect(screen.getByTestId('solo-live-thinking').textContent).toContain('正在组织步骤')
    fireEvent.click(screen.getByText('已思考 1.8s'))
    expect(screen.getByText('先拆登录态')).toBeTruthy()

    const calls: unknown[] = []
    setWorkflowRpcTransport({
      call: async (method, params) => {
        calls.push({ method, params })
        return { ok: false, message: '停在发送前', code: 'TEST_STOP' } as never
      },
      subscribeEvents: async () => ({ unsubscribe: () => {} })
    })
    const idleSnap: SoloThreadSnapshot = { ...soloSnap, activeTurn: null }
    rerender(<SingleChatStage paneId="primary" snapshot={null} soloSnapshot={idleSnap} />)
    const input = screen.getByTestId('single-chat-primary-input')
    fireEvent.change(input, { target: { value: '回车发送' } })
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13, shiftKey: true })
    expect(calls).toHaveLength(0)
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 229 })
    expect(calls).toHaveLength(0)
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13 })
    await waitFor(() => {
      expect(calls).toEqual([expect.objectContaining({ method: 'workflow.solo.session.ensure' })])
    })
  })

  it('refreshes an open execution drawer when the node attempt settles', () => {
    const now = '2026-01-01T00:00:00.000Z'
    const node: BlueprintNode = {
      nodeId: 'draft',
      title: '方案起草执行器',
      nodeKind: 'ai',
      cliId: 'grok',
      model: null,
      effort: 'low',
      prompt: '写方案',
      readonly: true
    }
    const blueprint = { blueprintId: 'bp_drawer' } as WorkflowBlueprint
    const detail = {
      blueprintAttempts: [],
      manifest: { summary: '' },
      rejectHistory: []
    } as unknown as WorkflowNodeDetailResult
    const runtime = {
      status: 'Running',
      attemptSeq: 1,
      attemptStartedAt: now,
      usage: { durationMs: 0, inputTokens: 0, outputTokens: 0, retryCount: 0 }
    } as NodeRuntimeRecord
    const snapshot = {
      blueprintState: {
        attempts: [],
        rejectHistory: [],
        blueprint: { stages: [] }
      }
    } as unknown as WorkflowRunSnapshot
    const props = {
      blueprint,
      node,
      stageIndex: 0,
      viewMode: 'run_live' as const,
      tab: 'live' as const,
      onTabChange: () => undefined,
      onClose: () => undefined,
      detail,
      clis: [],
      autoSaveStatus: 'idle' as const,
      canDelete: false,
      onSaveNode: async () => true,
      onDeleteNode: () => undefined
    }
    const { rerender } = render(
      <BlueprintNodeDrawer
        {...props}
        snapshot={snapshot}
        runtime={runtime}
        liveChunks={['起草中']}
      />
    )
    expect(screen.getByTestId('blueprint-execution-process').textContent).toContain('起草中')
    expect(screen.getByTestId('blueprint-node-live-output').textContent).toContain('等待执行器返回')

    const settledSnapshot = {
      blueprintState: {
        attempts: [
          {
            nodeId: 'draft',
            attemptSeq: 1,
            manifestId: null,
            summary: '方案已经写完',
            durationMs: 1200,
            inputTokens: 1,
            outputTokens: 2,
            artifacts: [],
            createdAt: now
          }
        ],
        rejectHistory: [],
        blueprint: { stages: [] }
      }
    } as unknown as WorkflowRunSnapshot
    rerender(
      <BlueprintNodeDrawer
        {...props}
        snapshot={settledSnapshot}
        runtime={{ ...runtime, status: 'Done', usage: { ...runtime.usage, durationMs: 1200 } }}
        liveChunks={[]}
      />
    )
    expect(screen.getByTestId('blueprint-node-settled-output').textContent).toContain(
      '方案已经写完'
    )
    expect(screen.queryByText('暂无输出内容')).toBeNull()
  })

  it('pins a VERDICT badge and collapses finished thinking in the execution drawer', () => {
    const node: BlueprintNode = {
      nodeId: 'review',
      title: '复审',
      nodeKind: 'ai',
      cliId: 'grok',
      model: 'grok-4.5',
      effort: 'low',
      prompt: '复审',
      readonly: true
    }
    render(
      <BlueprintNodeDrawer
        blueprint={{ blueprintId: 'bp_verdict' } as WorkflowBlueprint}
        node={node}
        stageIndex={1}
        viewMode="run_live"
        tab="live"
        onTabChange={() => undefined}
        onClose={() => undefined}
        snapshot={
          {
            blueprintState: {
              attempts: [
                {
                  nodeId: 'review',
                  attemptSeq: 1,
                  manifestId: null,
                  summary: 'VERDICT: PASS\n边界检查通过',
                  durationMs: 800,
                  inputTokens: 1,
                  outputTokens: 1,
                  artifacts: [],
                  createdAt: '2026-01-01T00:00:00.000Z'
                }
              ],
              rejectHistory: [],
              blueprint: { stages: [] }
            }
          } as unknown as WorkflowRunSnapshot
        }
        runtime={
          {
            status: 'Done',
            attemptSeq: 1,
            attemptStartedAt: '2026-01-01T00:00:00.000Z',
            usage: { durationMs: 800, inputTokens: 1, outputTokens: 1, retryCount: 0 }
          } as NodeRuntimeRecord
        }
        detail={
          {
            blueprintAttempts: [],
            manifest: { summary: 'VERDICT: PASS\n边界检查通过' },
            rejectHistory: []
          } as unknown as WorkflowNodeDetailResult
        }
        clis={[]}
        autoSaveStatus="idle"
        canDelete={false}
        onSaveNode={async () => true}
        onDeleteNode={() => undefined}
        liveChunks={['{"event":"thinking","text":"先核对门禁"}']}
      />
    )
    expect(screen.getByTestId('blueprint-verdict-badge').textContent).toContain('VERDICT: PASS')
    const process = screen.getByTestId('blueprint-execution-process')
    expect(process.querySelector('summary')?.textContent).toBe('执行过程')
    expect(process.hasAttribute('open')).toBe(false)
    expect(screen.queryByTestId('solo-thinking-toggle')).toBeNull()
    expect(screen.getByTestId('blueprint-process-thinking').textContent).toContain('先核对门禁')
  })

  it('keeps the enlarged reader on the diff tab, colors additions, and names the output folder', () => {
    const diff = [
      'diff --git a/bubble_sort.py b/bubble_sort.py',
      '@@ -1,2 +1,2 @@',
      '-old line',
      '+new line',
      ' context'
    ].join('\n')
    render(
      <BlueprintNodeDrawer
        blueprint={{ blueprintId: 'bp_diff' } as WorkflowBlueprint}
        node={{
          nodeId: 'implement',
          title: '代码实现',
          nodeKind: 'ai',
          cliId: 'grok',
          model: 'grok-4.6',
          effort: 'low',
          prompt: '写排序',
          readonly: false
        }}
        stageIndex={0}
        viewMode="run_live"
        tab="live"
        onTabChange={() => undefined}
        onClose={() => undefined}
        snapshot={
          {
            run: { repoPath: 'D:\\ignored' },
            blueprintState: {
              attempts: [],
              rejectHistory: [],
              blueprint: { stages: [] },
              outputPromotion: {
                targetDir: 'D:\\empty-project',
                copied: ['bubble_sort.py'],
                conflicts: [],
                copiedCount: 1
              }
            }
          } as unknown as WorkflowRunSnapshot
        }
        runtime={
          {
            status: 'Done',
            attemptSeq: 1,
            worktreePath: 'C:\\sandbox\\implement-a3',
            attemptStartedAt: '2026-01-01T00:00:00.000Z',
            usage: { durationMs: 800, inputTokens: 1, outputTokens: 1, retryCount: 0 }
          } as NodeRuntimeRecord
        }
        detail={
          {
            blueprintAttempts: [],
            manifest: { summary: '正文结论' },
            diff: { available: true, content: diff },
            rejectHistory: []
          } as unknown as WorkflowNodeDetailResult
        }
        clis={[]}
        autoSaveStatus="idle"
        canDelete={false}
        onSaveNode={async () => true}
        onDeleteNode={() => undefined}
        liveChunks={['{"event":"tool_call","name":"工具"}']}
      />
    )
    const output = screen.getByTestId('blueprint-node-settled-output')
    fireEvent.click(screen.getByTestId('artifact-diff-file'))
    expect(output.querySelector('[data-diff-kind="add"]')?.textContent).toContain('+new line')
    expect(output.querySelector('[data-diff-kind="del"]')?.textContent).toContain('-old line')
    expect(screen.getByTestId('blueprint-output-dir').textContent).toBe('D:\\empty-project')
    fireEvent.click(screen.getByTestId('blueprint-open-output-dir'))
    const tool = screen.getByTestId('blueprint-execution-process')
    expect(tool.textContent).toContain('调用工具 调用中')
    expect(screen.queryByText('工具 · 工具')).toBeNull()
    expect(screen.getByTestId('blueprint-live-scroller').contains(tool)).toBe(false)
    expect(
      tool.compareDocumentPosition(screen.getByText('产物预览')) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    fireEvent.click(screen.getByTestId('blueprint-enlarge-output'))
    const dialog = screen.getByTestId('blueprint-output-reader')
    expect(dialog.querySelector('[data-diff-kind="add"]')).toBeTruthy()
    fireEvent.click(within(dialog).getByTestId('blueprint-artifact-tab-body'))
    expect(dialog.textContent).toContain('正文结论')
    expect(dialog.querySelector('[data-diff-kind="add"]')).toBeNull()
  })
})
