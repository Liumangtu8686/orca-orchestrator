import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  WorkflowDraftPlanResult,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { setWorkflowRpcTransport, type WorkflowRpcTransport } from '../rpc/workflow-rpc-client'
import {
  areDraftNodesReady,
  buildDagCreateParams,
  buildDraftFromSnapshot,
  createDefaultDraft,
  createDraftNode,
  resolveEmptyDispatchFallback,
  summarizeDraftTrackForPlanner
} from '../store/orchestrator-draft-helpers'
import { syncPanesDraftNodeConfig } from '../store/orchestrator-run-helpers'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'

afterEach(() => {
  setWorkflowRpcTransport(null)
  useWorkflowOrchestratorStore.getState().resetForTests()
})

describe('Phase 4B frontend empty-input launch, draftGoal incremental replan, and MCP/Skills wiring', () => {
  it('allows empty bottom input launch for pure shell node and generates sensible fallback title', () => {
    const draft = createDefaultDraft('dag_workflow', 'codex')
    draft.stages = [
      {
        stageId: 'st_shell_only',
        edgeTransferMode: 'summary_diff',
        nodes: [
          createDraftNode('shell', {
            title: '运行回归测试',
            prompt: 'pnpm test && tsc --noEmit'
          })
        ]
      }
    ]
    expect(areDraftNodesReady(draft.stages)).toBe(true)
    const fb = resolveEmptyDispatchFallback(draft, '')
    expect(fb.effectiveDispatch).toBe('')
    expect(fb.fallbackTitle).toBe('运行回归测试')

    const params = buildDagCreateParams(draft, '')
    expect(params.title).toBe('运行回归测试')
    expect(params.nodes).toHaveLength(1)
    expect(params.nodes[0].cliId).toBe('shell')
    expect(params.nodes[0].prompt).toBe('pnpm test && tsc --noEmit')
    expect(params.nodes[0].mcpPolicy).toBeUndefined()
  })

  it('serializes mcpPolicy and pinnedSkills on AI nodes and uses draftGoal when launching with empty input', () => {
    const draft = createDefaultDraft('dag_workflow', 'codex')
    draft.workspacePolicy = 'isolated_worktree'
    draft.repoPath = 'D:/repo'
    draft.draftGoal = '重构支付回调签名校验'
    draft.stages = [
      {
        stageId: 'st1',
        edgeTransferMode: 'summary_diff',
        nodes: [
          createDraftNode('codex', {
            title: '实现签名校验',
            prompt: '更新 webhook 验签',
            workspacePolicy: 'isolated_worktree',
            mcpPolicy: 'inherit',
            pinnedSkills: ['code-review-and-quality']
          })
        ]
      },
      {
        stageId: 'st2',
        edgeTransferMode: 'summary_diff',
        nodes: [
          createDraftNode('kiro', {
            title: '安全审阅',
            prompt: '检查重放攻击',
            workspacePolicy: 'readonly_base',
            approvalPolicy: 'after_run'
          })
        ]
      }
    ]

    const params = buildDagCreateParams(draft, '')
    expect(params.title).toBe('重构支付回调签名校验')
    expect(params.nodes[0].prompt).toContain('重构支付回调签名校验')
    expect(params.nodes[0].mcpPolicy).toBe('inherit')
    expect(params.nodes[0].pinnedSkills).toEqual(['code-review-and-quality'])
    expect(params.nodes[1].mcpPolicy).toBe('disabled')
    expect(summarizeDraftTrackForPlanner(draft.stages)).toContain('实现签名校验')
  })

  it('lifts draftGoal after AI plan generation and sends incremental replan context with preferred planner model', async () => {
    const planCalls: unknown[] = []
    const planResult: WorkflowDraftPlanResult = {
      requestId: 'plan_1',
      plannerCliId: 'codex',
      plannerModel: 'gpt-6-luna',
      plannerEffort: 'medium',
      title: '鉴权改造',
      rationale: '已按要求拆分阶段',
      stages: [
        {
          edgeTransferMode: 'summary_diff',
          nodes: [
            {
              title: '实现改造',
              cliId: 'codex',
              model: 'gpt-6-luna',
              effort: 'medium',
              role: 'executor',
              prompt: '改造鉴权逻辑',
              workspacePolicy: 'isolated_worktree',
              approvalPolicy: 'auto',
              mcpPolicy: 'inherit',
              pinnedSkills: ['code-review-and-quality']
            }
          ]
        }
      ]
    }

    const transport: WorkflowRpcTransport = {
      call: vi.fn(async (method, params) => {
        if (method === 'workflow.plan.generate') {
          planCalls.push(params)
          return { ok: true, data: planResult } as never
        }
        if (method === 'workflow.prefs.setPlannerModel') {
          return {
            ok: true,
            data: { pref: params, effective: params, fallbackUsed: false }
          } as never
        }
        return { ok: true, data: {} } as never
      }),
      subscribeEvents: vi.fn(async () => ({ unsubscribe: () => {} }))
    }
    setWorkflowRpcTransport(transport)

    const store = useWorkflowOrchestratorStore.getState()
    await store.setPlannerModelPref({ cliId: 'codex', model: 'gpt-6-luna', effort: 'medium' })
    store.updatePaneDraft('primary', { mode: 'dag_workflow', stages: [] })

    // Initial generation lifts draftGoal
    const ok1 = await useWorkflowOrchestratorStore
      .getState()
      .generatePlanInPane('primary', '重构用户鉴权系统')
    expect(ok1).toBe(true)
    expect(useWorkflowOrchestratorStore.getState().panes.primary.draft.draftGoal).toBe(
      '重构用户鉴权系统'
    )
    expect(planCalls[0]).toMatchObject({
      prompt: '重构用户鉴权系统',
      preferredCliId: 'codex',
      preferredModel: 'gpt-6-luna',
      preferredEffort: 'medium'
    })

    // Second generation on non-empty track sends incremental draftGoal + currentTrackSummary
    const ok2 = await useWorkflowOrchestratorStore
      .getState()
      .generatePlanInPane('primary', '中间加一个命令节点跑单测')
    expect(ok2).toBe(true)
    expect(planCalls[1]).toMatchObject({
      prompt: '中间加一个命令节点跑单测',
      draftGoal: '重构用户鉴权系统'
    })
    expect((planCalls[1] as { currentTrackSummary?: string }).currentTrackSummary).toContain(
      '实现改造'
    )
  })

  it('restores draftGoal from snapshot and preserves independent next-round MCP/Skills edits during config sync', () => {
    const snap: WorkflowRunSnapshot = {
      latestSeq: 2,
      pendingInjections: [],
      nodes: [
        {
          runId: 'run_restore01',
          nodeId: 'n1_codex',
          status: 'Error',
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
          usage: { inputTokens: null, outputTokens: null, durationMs: 0, retryCount: 0 },
          lastError: null,
          attemptStartedAt: null,
          finishedAt: null
        }
      ],
      run: {
        runId: 'run_restore01',
        sessionId: 'sess_restore01',
        threadId: 'run_restore01',
        roundIndex: 1,
        title: '重构任务',
        mode: 'dag_workflow',
        repoPath: 'D:/repo',
        baseRef: 'HEAD',
        baseCommitSha: null,
        concurrencyLimit: 1,
        state: 'Failed',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        spec: {
          schemaVersion: '1.1.0',
          sessionId: 'sess_restore01',
          runId: 'run_restore01',
          title: '重构任务',
          mode: 'dag_workflow',
          repoPath: 'D:/repo',
          baseRef: 'HEAD',
          concurrencyLimit: 1,
          globalConstraints: [],
          nodes: [
            {
              nodeId: 'n1_codex',
              title: '实现',
              cliId: 'codex',
              customCommandRef: null,
              model: 'gpt-6-luna',
              effort: 'medium',
              prompt: '原始总目标文本\n\n[本阶段职责：实现]\n只改 auth.ts',
              role: 'executor',
              workspacePolicy: 'isolated_worktree',
              approvalPolicy: 'auto',
              mcpPolicy: 'inherit',
              pinnedSkills: [],
              turnTimeoutMs: 60_000,
              hardTimeoutMs: 120_000,
              retryPolicy: { maxAutoRetries: 0, backoffMs: 1000 },
              expectedArtifacts: [],
              contextBudgetBytes: 131_072
            }
          ],
          edges: []
        }
      }
    }

    const restored = buildDraftFromSnapshot(snap)
    expect(restored.draftGoal).toBe('原始总目标文本')
    expect(restored.stages[0].nodes[0].prompt).toBe('只改 auth.ts')

    restored.stages[0].nodes[0].mcpPolicy = 'disabled'
    restored.stages[0].nodes[0].pinnedSkills = ['tdd']
    const panes = {
      primary: {
        paneId: 'primary' as const,
        runId: 'run_restore01',
        draftSyncedFromRunId: 'run_restore01',
        draft: restored
      },
      secondary: useWorkflowOrchestratorStore.getState().panes.secondary
    }
    const prevSpec = snap.run.spec.nodes[0]
    const nextSpec = { ...prevSpec, model: 'gpt-6-mini', effort: 'low' as const }
    const synced = syncPanesDraftNodeConfig(panes, 'run_restore01', 'n1_codex', prevSpec, nextSpec)
    expect(synced.primary.draft.stages[0].nodes[0].model).toBe('gpt-6-mini')
    expect(synced.primary.draft.stages[0].nodes[0].mcpPolicy).toBe('disabled')
    expect(synced.primary.draft.stages[0].nodes[0].pinnedSkills).toEqual(['tdd'])
  })

  it('optimistically updates plannerModelPref immediately and rolls back on RPC failure', async () => {
    let resolveRpc: (value: unknown) => void = () => {}
    const rpcResult = new Promise<unknown>((resolve) => {
      resolveRpc = resolve
    })
    const transport: WorkflowRpcTransport = {
      call: (() => rpcResult) as unknown as WorkflowRpcTransport['call'],
      subscribeEvents: async () => ({ unsubscribe: () => {} })
    }
    setWorkflowRpcTransport(transport)

    useWorkflowOrchestratorStore.setState({
      plannerModelPref: { cliId: 'codex', model: 'gpt-6-luna', effort: 'medium' },
      plannerModelEffective: { cliId: 'codex', model: 'gpt-6-luna', effort: 'medium' },
      plannerModelFallbackUsed: false
    })

    const pending = useWorkflowOrchestratorStore
      .getState()
      .setPlannerModelPref({ cliId: 'kiro', model: 'claude-sonnet-4.5', effort: 'high' })

    // Immediately updated synchronously before RPC resolves
    expect(useWorkflowOrchestratorStore.getState().plannerModelEffective).toEqual({
      cliId: 'kiro',
      model: 'claude-sonnet-4.5',
      effort: 'high'
    })

    resolveRpc({ ok: false, code: 'INTERNAL_ERROR', message: 'disk locked' })
    const ok = await pending
    expect(ok).toBe(false)
    // Rolled back to previous model with error notice
    expect(useWorkflowOrchestratorStore.getState().plannerModelEffective).toEqual({
      cliId: 'codex',
      model: 'gpt-6-luna',
      effort: 'medium'
    })
    expect(useWorkflowOrchestratorStore.getState().notice?.tone).toBe('error')
  })

  it('clears stale draftGoal when removing the last node or applying a template', () => {
    const store = useWorkflowOrchestratorStore.getState()
    const node = createDraftNode('codex', { title: '旧节点', prompt: '旧指令' })
    store.updatePaneDraft('primary', {
      mode: 'dag_workflow',
      draftGoal: '上一轮旧规划目标',
      stages: [{ stageId: 'st_old', edgeTransferMode: 'summary_diff', nodes: [node] }]
    })

    // Removing the last node clears stale draftGoal
    store.removeDraftNode('primary', 'st_old', node.localId)
    expect(useWorkflowOrchestratorStore.getState().panes.primary.draft.stages).toHaveLength(0)
    expect(useWorkflowOrchestratorStore.getState().panes.primary.draft.draftGoal).toBe('')

    // Applying a template also clears stale draftGoal
    useWorkflowOrchestratorStore.getState().updatePaneDraft('primary', {
      draftGoal: '残留目标',
      stages: [{ stageId: 'st_old2', edgeTransferMode: 'summary_diff', nodes: [node] }]
    })
    useWorkflowOrchestratorStore.getState().applyTemplateToPane('primary', {
      templateId: 'tpl_quick',
      name: '极速单步',
      description: '单步模板',
      mode: 'dag_workflow',
      isBuiltin: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      stages: [
        {
          edgeTransferMode: 'summary_diff',
          nodes: [
            {
              title: '校验命令',
              cliId: 'shell',
              model: null,
              effort: null,
              role: 'executor',
              prompt: 'pnpm test',
              workspacePolicy: 'none',
              approvalPolicy: 'auto'
            }
          ]
        }
      ]
    })
    expect(useWorkflowOrchestratorStore.getState().panes.primary.draft.draftGoal).toBe('')
    expect(useWorkflowOrchestratorStore.getState().panes.primary.draft.title).toBe('')
  })
})

function buildStaleGoalTransport(
  createPayloads: { title: string; nodes: { prompt: string }[] }[]
): WorkflowRpcTransport {
  const planResult: WorkflowDraftPlanResult = {
    requestId: 'plan_stale_test',
    plannerCliId: 'codex',
    plannerModel: 'gpt-6-luna',
    plannerEffort: 'medium',
    title: '旧目标文案测试',
    rationale: '已生成测试草案',
    stages: [
      {
        edgeTransferMode: 'summary_diff',
        nodes: [
          {
            title: '规划节点A',
            cliId: 'codex',
            model: 'gpt-6-luna',
            effort: 'medium',
            role: 'executor',
            prompt: '执行旧目标',
            workspacePolicy: 'none',
            approvalPolicy: 'auto',
            mcpPolicy: 'inherit',
            pinnedSkills: []
          }
        ]
      }
    ]
  }
  let runSeq = 0
  return {
    call: vi.fn(async (method, params) => {
      if (method === 'workflow.plan.generate') {
        return { ok: true, data: planResult } as never
      }
      if (method === 'workflow.run.create') {
        const p = params as { title: string; nodes: { prompt: string }[] }
        createPayloads.push(p)
        runSeq += 1
        const runId = `run_clean_${runSeq}`
        return {
          ok: true,
          data: {
            snapshot: {
              latestSeq: 1,
              pendingInjections: [],
              nodes: [],
              run: {
                runId,
                sessionId: `sess_${runSeq}`,
                threadId: runId,
                roundIndex: 1,
                title: p.title,
                mode: 'dag_workflow',
                repoPath: null,
                baseRef: null,
                baseCommitSha: null,
                concurrencyLimit: 1,
                state: 'Created',
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
                spec: {
                  schemaVersion: '1.1.0',
                  sessionId: `sess_${runSeq}`,
                  runId,
                  title: p.title,
                  mode: 'dag_workflow',
                  repoPath: null,
                  baseRef: null,
                  concurrencyLimit: 1,
                  globalConstraints: [],
                  nodes: [],
                  edges: []
                }
              }
            }
          }
        } as never
      }
      if (method === 'workflow.run.list') {
        return { runs: [], total: 0 } as never
      }
      return { ok: true, data: {} } as never
    }),
    subscribeEvents: vi.fn(async () => ({ unsubscribe: () => {} }))
  }
}

describe('draftGoal and title isolation regression', () => {
  it('prevents stale draftGoal/title across delete-all, add-before-delete, and clearDraftTrack flows', async () => {
    const createPayloads: { title: string; nodes: { prompt: string }[] }[] = []
    setWorkflowRpcTransport(buildStaleGoalTransport(createPayloads))

    // 1. Delete all planned nodes one by one, drag in shell, empty-input launch
    useWorkflowOrchestratorStore
      .getState()
      .updatePaneDraft('primary', { mode: 'dag_workflow', stages: [] })
    await useWorkflowOrchestratorStore.getState().generatePlanInPane('primary', '旧目标文案测试')
    const stage1 = useWorkflowOrchestratorStore.getState().panes.primary.draft.stages[0]
    useWorkflowOrchestratorStore
      .getState()
      .removeDraftNode('primary', stage1.stageId, stage1.nodes[0].localId)
    expect(useWorkflowOrchestratorStore.getState().panes.primary.draft.draftGoal).toBe('')
    expect(useWorkflowOrchestratorStore.getState().panes.primary.draft.title).toBe('')
    useWorkflowOrchestratorStore.getState().insertDraftStageAt('primary', 0, 'shell')
    await useWorkflowOrchestratorStore.getState().launchDagWorkflow('primary', '')
    expect(createPayloads[0].title).toBe('pnpm test')
    expect(
      useWorkflowOrchestratorStore.getState().snapshotsByRunId.run_clean_1.activities[0].detail
    ).toBe('pnpm test')

    // 2. Drag in shell FIRST, then delete all planned nodes, empty-input launch
    useWorkflowOrchestratorStore.getState().startNewDraftInPane('primary', 'dag_workflow')
    useWorkflowOrchestratorStore.getState().updatePaneDraft('primary', { stages: [] })
    await useWorkflowOrchestratorStore.getState().generatePlanInPane('primary', '旧目标文案测试')
    const stage2 = useWorkflowOrchestratorStore.getState().panes.primary.draft.stages[0]
    useWorkflowOrchestratorStore.getState().insertDraftStageAt('primary', 1, 'shell')
    useWorkflowOrchestratorStore
      .getState()
      .removeDraftNode('primary', stage2.stageId, stage2.nodes[0].localId)
    expect(useWorkflowOrchestratorStore.getState().panes.primary.draft.draftGoal).toBe('')
    expect(useWorkflowOrchestratorStore.getState().panes.primary.draft.title).toBe('')
    await useWorkflowOrchestratorStore.getState().launchDagWorkflow('primary', '')
    expect(createPayloads[1].title).toBe('pnpm test')
    expect(
      useWorkflowOrchestratorStore.getState().snapshotsByRunId.run_clean_2.activities[0].detail
    ).toBe('pnpm test')

    // 3. Click "清空轨道" (clearDraftTrack), drag in shell, empty-input launch
    useWorkflowOrchestratorStore.getState().startNewDraftInPane('primary', 'dag_workflow')
    useWorkflowOrchestratorStore.getState().updatePaneDraft('primary', { stages: [] })
    await useWorkflowOrchestratorStore.getState().generatePlanInPane('primary', '旧目标文案测试')
    useWorkflowOrchestratorStore.getState().clearDraftTrack('primary')
    expect(useWorkflowOrchestratorStore.getState().panes.primary.draft.stages).toHaveLength(0)
    expect(useWorkflowOrchestratorStore.getState().panes.primary.draft.draftGoal).toBe('')
    expect(useWorkflowOrchestratorStore.getState().panes.primary.draft.title).toBe('')
    useWorkflowOrchestratorStore.getState().insertDraftStageAt('primary', 0, 'shell')
    await useWorkflowOrchestratorStore.getState().launchDagWorkflow('primary', '')
    expect(createPayloads[2].title).toBe('pnpm test')
    expect(
      useWorkflowOrchestratorStore.getState().snapshotsByRunId.run_clean_3.activities[0].detail
    ).toBe('pnpm test')
  })
})
