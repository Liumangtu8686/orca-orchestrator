import type { RpcSendParams } from '../../../../../shared/rpc-contract/rpc-send-params'
import type {
  WorkflowCliId,
  WorkflowNodeRole,
  WorkspacePolicy
} from '../../../../../shared/workflow/workflow-types'
import type { DraftNodeItem, DraftStage, WorkspaceDraftConfig } from './orchestrator-types'

export {
  buildDraftFromSnapshot,
  findDownstreamNodes,
  groupRunNodesIntoStages,
  groupRunsByThread,
  hasGitApplyableWorktree,
  pickDefaultApplyNodeId
} from './orchestrator-run-helpers'

let draftCounter = 0

function nextDraftId(prefix: string): string {
  draftCounter += 1
  return `${prefix}_${Date.now().toString(36)}_${draftCounter}`
}

const CLI_DEFAULT_TITLES: Record<WorkflowCliId, string> = {
  codex: 'Codex 审查与实现',
  agy: 'AGI Neo 开发执行',
  kiro: 'Kiro 工程协作',
  grok: 'Grok 深度分析与实现',
  cursor: 'Cursor 代理开发',
  gemini: 'Gemini 测试与总结',
  claude: 'Claude 深度打磨',
  shell: '命令校验',
  custom: '自定义节点'
}

const CLI_DEFAULT_ROLES: Record<WorkflowCliId, WorkflowNodeRole> = {
  codex: 'reviewer',
  agy: 'executor',
  kiro: 'executor',
  grok: 'reviewer',
  cursor: 'executor',
  gemini: 'aggregator',
  claude: 'reviewer',
  shell: 'executor',
  custom: 'executor'
}

export function createDraftNode(
  cliId: WorkflowCliId,
  overrides?: Partial<DraftNodeItem>
): DraftNodeItem {
  if (cliId === 'shell') {
    return {
      localId: nextDraftId('node'),
      title: overrides?.title ?? CLI_DEFAULT_TITLES.shell,
      cliId: 'shell',
      model: null,
      effort: null,
      role: 'executor',
      prompt: overrides?.prompt ?? 'pnpm test',
      workspacePolicy:
        overrides?.workspacePolicy === 'readonly_base'
          ? 'isolated_worktree'
          : overrides?.workspacePolicy,
      approvalPolicy: overrides?.approvalPolicy ?? 'auto'
    }
  }
  const fallbackModel =
    cliId === 'codex'
      ? 'gpt-6-luna'
      : cliId === 'kiro'
        ? 'claude-sonnet-4.5'
        : cliId === 'agy'
          ? 'gemini-3.5-pro'
          : null
  const workspacePolicy = overrides?.workspacePolicy
  const defaultMcp = workspacePolicy === 'readonly_base' ? 'disabled' : 'inherit'
  return {
    localId: nextDraftId('node'),
    title: overrides?.title ?? CLI_DEFAULT_TITLES[cliId] ?? cliId,
    cliId,
    model: overrides?.model !== undefined ? overrides.model : fallbackModel,
    effort:
      overrides?.effort !== undefined ? overrides.effort : cliId === 'codex' ? 'medium' : null,
    role: overrides?.role ?? CLI_DEFAULT_ROLES[cliId] ?? 'executor',
    prompt: overrides?.prompt ?? '',
    workspacePolicy,
    approvalPolicy: overrides?.approvalPolicy ?? 'auto',
    mcpPolicy: overrides?.mcpPolicy ?? defaultMcp,
    pinnedSkills: overrides?.pinnedSkills ? [...overrides.pinnedSkills] : []
  }
}

export function createDefaultDraft(
  mode: 'single_chat' | 'dag_workflow' = 'single_chat',
  preferredCli: WorkflowCliId = 'codex',
  preferredModel?: string | null
): WorkspaceDraftConfig {
  const secondaryCli: WorkflowCliId = preferredCli === 'codex' ? 'kiro' : 'codex'
  const resolvedModel =
    preferredModel !== undefined
      ? preferredModel
      : preferredCli === 'codex'
        ? 'gpt-6-luna'
        : preferredCli === 'kiro'
          ? 'claude-sonnet-4.5'
          : null
  return {
    mode,
    orchestrationMode: 'autonomous',
    title: '',
    draftGoal: '',
    plannedNodeIds: [],
    workspacePolicy: 'none',
    workspaceLabel: '',
    repoPath: '',
    baseRef: 'HEAD',
    singleCliId: preferredCli,
    singleModel: resolvedModel,
    singleEffort: preferredCli === 'codex' ? 'medium' : null,
    stages: [
      {
        stageId: nextDraftId('stage'),
        edgeTransferMode: 'summary_diff',
        nodes: [
          createDraftNode(preferredCli, {
            title: '主代码重构',
            model: resolvedModel,
            role: 'executor'
          })
        ]
      },
      {
        stageId: nextDraftId('stage'),
        edgeTransferMode: 'summary_diff',
        nodes: [
          createDraftNode(secondaryCli, {
            title: '安全审阅',
            role: 'reviewer',
            approvalPolicy: 'after_run'
          })
        ]
      }
    ]
  }
}

export function createSessionId(): string {
  const rand = Math.random().toString(36).slice(2, 10)
  return `sess_${Date.now().toString(36)}_${rand}`.toLowerCase()
}

export function sanitizeNodeId(index: number, cliId: WorkflowCliId): string {
  const safeCli = cliId.replace(/[^a-z0-9]/g, '').slice(0, 8) || 'step'
  return `n${index + 1}_${safeCli}`
}

export function buildSingleChatCreateParams(
  draft: WorkspaceDraftConfig,
  initialMessage: string
): RpcSendParams<'workflow.run.create'> {
  const trimmed = initialMessage.trim()
  const title = draft.title.trim() || trimmed.slice(0, 36) || '新建单聊'
  const needsPath = draft.workspacePolicy !== 'none'
  const needsGit =
    draft.workspacePolicy === 'isolated_worktree' || draft.workspacePolicy === 'readonly_base'

  return {
    schemaVersion: '1.1.0',
    sessionId: createSessionId(),
    title,
    mode: 'single_chat',
    repoPath: needsPath ? draft.repoPath.trim() || null : null,
    baseRef: needsGit ? draft.baseRef.trim() || 'HEAD' : null,
    concurrencyLimit: 1,
    nodes: [
      {
        nodeId: 'chat_main',
        title: CLI_DEFAULT_TITLES[draft.singleCliId] ?? draft.singleCliId,
        cliId: draft.singleCliId,
        model: draft.singleModel,
        effort: draft.singleEffort,
        prompt: trimmed,
        role: 'executor',
        workspacePolicy: draft.workspacePolicy,
        approvalPolicy: 'auto'
      }
    ],
    edges: []
  }
}

/** Returns true when there is at least 1 node and every node already has a non-empty prompt/command. */
export function areDraftNodesReady(stages: readonly DraftStage[]): boolean {
  const nodes = stages.flatMap((s) => s.nodes)
  return nodes.length > 0 && nodes.every((n) => n.prompt.trim().length > 0)
}

/** Resolves fallback run title & goal when launching a ready DAG with an empty bottom composer. */
export function resolveEmptyDispatchFallback(
  draft: WorkspaceDraftConfig,
  dispatchMessage: string
): { effectiveDispatch: string; fallbackTitle: string } {
  const trimmedDispatch = dispatchMessage.trim()
  if (trimmedDispatch) {
    return {
      effectiveDispatch: trimmedDispatch,
      fallbackTitle: draft.title.trim() || trimmedDispatch.slice(0, 36)
    }
  }
  const goal = draft.draftGoal.trim()
  if (goal) {
    return {
      effectiveDispatch: goal,
      fallbackTitle: draft.title.trim() || goal.slice(0, 36)
    }
  }
  const firstNode = draft.stages.flatMap((s) => s.nodes)[0]
  const firstNodeTitle = firstNode?.title.trim() ?? ''
  const firstShellCmdLine =
    firstNode?.cliId === 'shell'
      ? (firstNode.prompt
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => l.length > 0)
          ?.slice(0, 36) ?? '')
      : ''
  const nodeFallback =
    firstNode?.cliId === 'shell' &&
    (firstNodeTitle === '' || firstNodeTitle === CLI_DEFAULT_TITLES.shell) &&
    firstShellCmdLine
      ? firstShellCmdLine
      : firstNodeTitle || firstNode?.prompt.trim().slice(0, 40) || '多模型接力编排'
  return {
    effectiveDispatch: '',
    fallbackTitle: draft.title.trim() || nodeFallback
  }
}

/** Builds a compact summary of the current draft track for incremental AI replanning. */
export function summarizeDraftTrackForPlanner(stages: readonly DraftStage[]): string {
  const nonEmpty = stages.filter((s) => s.nodes.length > 0)
  return nonEmpty
    .map((stage, idx) => {
      const edge = idx > 0 ? ` [${stage.edgeTransferMode}]` : ''
      const items = stage.nodes
        .map((n) => {
          const meta =
            n.cliId === 'shell'
              ? `shell: ${n.prompt.trim().slice(0, 50)}`
              : `${n.cliId}/${n.model ?? 'default'}${n.effort ? `/${n.effort}` : ''}, ${n.workspacePolicy ?? 'default'}`
          return `${n.title} (${meta})`
        })
        .join(' || ')
      return `阶段${idx + 1}${edge}: ${items}`
    })
    .join('\n')
}

export function buildAutonomousCreateParams(
  draft: WorkspaceDraftConfig,
  goal: string,
  coordinator: {
    cliId: WorkflowCliId
    model: string | null
    effort: WorkspaceDraftConfig['singleEffort']
  }
): RpcSendParams<'workflow.run.create'> {
  const trimmed = goal.trim()
  const title = draft.title.trim() || trimmed.slice(0, 36) || '全自动推进'
  const needsPath = draft.workspacePolicy !== 'none'
  const needsGit =
    draft.workspacePolicy === 'isolated_worktree' || draft.workspacePolicy === 'readonly_base'

  return {
    schemaVersion: '1.1.0',
    sessionId: createSessionId(),
    title,
    mode: 'dag_workflow',
    orchestrationMode: 'autonomous',
    autonomousConfig: {
      cliId: coordinator.cliId === 'shell' ? 'codex' : coordinator.cliId,
      model: coordinator.model,
      effort: coordinator.effort,
      goal: trimmed,
      workspacePolicy: draft.workspacePolicy
    },
    repoPath: needsPath ? draft.repoPath.trim() || null : null,
    baseRef: needsGit ? draft.baseRef.trim() || 'HEAD' : null,
    concurrencyLimit: 3,
    nodes: [],
    edges: []
  }
}

export function buildDagCreateParams(
  draft: WorkspaceDraftConfig,
  dispatchMessage: string,
  threadOpts?: { threadId?: string; roundIndex?: number; title?: string }
): RpcSendParams<'workflow.run.create'> {
  const { effectiveDispatch, fallbackTitle } = resolveEmptyDispatchFallback(draft, dispatchMessage)
  const title = threadOpts?.title?.trim() || fallbackTitle || '多模型接力编排'
  const nonEmptyStages = draft.stages.filter((stage) => stage.nodes.length > 0)
  const needsPath = draft.workspacePolicy !== 'none'
  const needsGit =
    draft.workspacePolicy === 'isolated_worktree' || draft.workspacePolicy === 'readonly_base'

  const nodes: RpcSendParams<'workflow.run.create'>['nodes'] = []
  const stageNodeIds: string[][] = []
  const nodePolicyById = new Map<string, WorkspacePolicy>()
  let globalIdx = 0

  for (const stage of nonEmptyStages) {
    const idsInStage: string[] = []
    for (const item of stage.nodes) {
      const isShell = item.cliId === 'shell'
      const nodeId = sanitizeNodeId(globalIdx, item.cliId)
      globalIdx += 1
      idsInStage.push(nodeId)
      const effectivePolicy: WorkspacePolicy = isShell
        ? draft.workspacePolicy === 'readonly_base'
          ? 'isolated_worktree'
          : draft.workspacePolicy
        : draft.workspacePolicy === 'isolated_worktree' && item.workspacePolicy === 'readonly_base'
          ? 'readonly_base'
          : draft.workspacePolicy
      nodePolicyById.set(nodeId, effectivePolicy)
      const nodePrompt = item.prompt.trim()
      const combinedPrompt = isShell
        ? nodePrompt || 'pnpm test'
        : effectiveDispatch
          ? nodePrompt
            ? `${effectiveDispatch}\n\n[本阶段职责：${item.title}]\n${nodePrompt}`
            : `${effectiveDispatch}\n\n[本阶段职责：${item.title}]`
          : nodePrompt || `[本阶段职责：${item.title}]`
      const effectiveMcpPolicy = isShell
        ? undefined
        : (item.mcpPolicy ?? (effectivePolicy === 'readonly_base' ? 'disabled' : 'inherit'))
      const pinnedSkills = isShell ? undefined : (item.pinnedSkills ?? []).filter(Boolean)
      nodes.push({
        nodeId,
        title: item.title.trim() || CLI_DEFAULT_TITLES[item.cliId],
        cliId: item.cliId,
        model: isShell ? null : item.model,
        effort: isShell ? null : item.effort,
        prompt: combinedPrompt,
        role: isShell ? 'executor' : item.role,
        workspacePolicy: effectivePolicy,
        approvalPolicy: item.approvalPolicy,
        ...(effectiveMcpPolicy ? { mcpPolicy: effectiveMcpPolicy } : {}),
        ...(pinnedSkills && pinnedSkills.length > 0 ? { pinnedSkills } : {})
      })
    }
    stageNodeIds.push(idsInStage)
  }

  const edges: NonNullable<RpcSendParams<'workflow.run.create'>['edges']> = []
  let edgeIdx = 0
  for (let s = 1; s < stageNodeIds.length; s += 1) {
    const prevStage = stageNodeIds[s - 1]
    const currStage = stageNodeIds[s]
    const wantsPatch = nonEmptyStages[s].edgeTransferMode === 'inherit_patch'
    for (const from of prevStage) {
      for (const to of currStage) {
        edgeIdx += 1
        const canApplyPatch =
          wantsPatch &&
          prevStage.length === 1 &&
          nodePolicyById.get(to) === 'isolated_worktree' &&
          nodePolicyById.get(from) === 'isolated_worktree'
        edges.push({
          edgeId: `edge_${edgeIdx}_${from}_${to}`.slice(0, 48),
          from,
          to,
          kind: 'data_and_order',
          transfer: {
            includeGitDiff: draft.workspacePolicy !== 'none',
            applyPatchToWorkspace: canApplyPatch,
            includeSummary: true,
            artifactNames: []
          }
        })
      }
    }
  }

  return {
    schemaVersion: '1.1.0',
    sessionId: createSessionId(),
    ...(threadOpts?.threadId ? { threadId: threadOpts.threadId } : {}),
    ...(threadOpts?.roundIndex ? { roundIndex: threadOpts.roundIndex } : {}),
    title,
    mode: 'dag_workflow',
    orchestrationMode: 'plan',
    repoPath: needsPath ? draft.repoPath.trim() || null : null,
    baseRef: needsGit ? draft.baseRef.trim() || 'HEAD' : null,
    concurrencyLimit: Math.min(4, Math.max(1, ...stageNodeIds.map((g) => g.length))),
    nodes,
    edges
  }
}

export function updateDraftStageNode(
  stages: DraftStage[],
  stageId: string,
  localId: string,
  patch: Partial<DraftNodeItem>
): DraftStage[] {
  return stages.map((stage) =>
    stage.stageId !== stageId
      ? stage
      : {
          ...stage,
          nodes: stage.nodes.map((n) => (n.localId === localId ? { ...n, ...patch } : n))
        }
  )
}

export function removeDraftStageNode(
  stages: DraftStage[],
  stageId: string,
  localId: string
): DraftStage[] {
  return stages
    .map((stage) =>
      stage.stageId !== stageId
        ? stage
        : { ...stage, nodes: stage.nodes.filter((n) => n.localId !== localId) }
    )
    .filter((stage) => stage.nodes.length > 0)
}

export function reorderDraftStages(
  stages: DraftStage[],
  stageId: string,
  direction: -1 | 1
): DraftStage[] {
  const idx = stages.findIndex((s) => s.stageId === stageId)
  const target = idx + direction
  if (idx === -1 || target < 0 || target >= stages.length) {
    return stages
  }
  const nextStages = [...stages]
  const [moved] = nextStages.splice(idx, 1)
  nextStages.splice(target, 0, moved)
  return nextStages
}

export function formatWorkspacePolicyHint(policy: WorkspacePolicy): string {
  switch (policy) {
    case 'none':
      return '无仓库纯聊'
    case 'ephemeral_dir':
      return '普通目录隔离'
    case 'isolated_worktree':
      return 'Git 仓库隔离'
    case 'readonly_base':
      return 'Git 只读审校'
  }
}

export function normalizeStagesForAppend(
  stages: DraftStage[],
  cliId: WorkflowCliId,
  mode: 'new_stage' | 'parallel_last',
  model?: string | null
): DraftStage[] {
  const node = createDraftNode(cliId, model !== undefined ? { model } : undefined)
  if (mode === 'parallel_last' && stages.length > 0) {
    return stages.map((stage, idx) =>
      idx === stages.length - 1 ? { ...stage, nodes: [...stage.nodes, node] } : stage
    )
  }
  return [
    ...stages,
    { stageId: nextDraftId('stage'), edgeTransferMode: 'summary_diff', nodes: [node] }
  ]
}
