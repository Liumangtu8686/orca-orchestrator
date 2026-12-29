import {
  UNGROUPED_BLUEPRINT_GROUP_ID,
  type BlueprintInput,
  type BlueprintNode,
  type BlueprintStage,
  type WorkflowBlueprint,
  type WorkflowBlueprintDefinition
} from '../../../../../shared/workflow/workflow-phase6a-types'
import type {
  CliRadarEntry,
  WorkflowCliId,
  WorkflowEffort,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'

export const DRAFT_BLUEPRINT_ID = 'draft_new' as const
export const DEFAULT_DRAFT_BLUEPRINT_NAME = '未命名工作模式'

export function isDefaultDraftBlueprintName(name: string): boolean {
  const trimmed = name.trim()
  return (
    !trimmed ||
    trimmed === DEFAULT_DRAFT_BLUEPRINT_NAME ||
    new RegExp(`^${DEFAULT_DRAFT_BLUEPRINT_NAME}\\s+\\d+$`).test(trimmed)
  )
}

export function pickUniqueBlueprintName(baseName: string, existingNames: Iterable<string>): string {
  const trimmed = baseName.trim() || DEFAULT_DRAFT_BLUEPRINT_NAME
  const used = new Set<string>()
  for (const name of existingNames) {
    const normalized = name.trim()
    if (normalized) {
      used.add(normalized)
    }
  }
  if (!used.has(trimmed)) {
    return trimmed
  }
  let idx = 2
  while (used.has(`${trimmed} ${idx}`)) {
    idx += 1
  }
  return `${trimmed} ${idx}`
}

export const DEFAULT_BLUEPRINT_INPUTS: BlueprintInput[] = [
  {
    key: 'goal',
    label: '任务需求',
    kind: 'textarea',
    required: true,
    placeholder: '输入本次任务需求，按上方流程运行…'
  },
  {
    key: 'directory',
    label: '目标仓库（可选）',
    kind: 'directory',
    required: false,
    placeholder: '留空则无需绑定本地仓库'
  }
]

export function slugNodeId(raw: string, fallback: string, used: Set<string>): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/^[^a-z]+/, '')
    .slice(0, 24)
  const base = cleaned.length >= 2 ? cleaned : fallback
  let candidate = base
  let idx = 2
  while (used.has(candidate)) {
    candidate = `${base.slice(0, 24)}_${idx}`
    idx += 1
  }
  used.add(candidate)
  return candidate
}

export function slugStageId(raw: string, fallback: string, used: Set<string>): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/^[^a-z]+/, '')
    .slice(0, 48)
  const base = cleaned.length >= 2 ? cleaned : fallback
  let candidate = base
  let idx = 2
  while (used.has(candidate)) {
    candidate = `${base.slice(0, 48)}_${idx}`
    idx += 1
  }
  used.add(candidate)
  return candidate
}

export function createEmptyDraftBlueprint(
  groupId: string = UNGROUPED_BLUEPRINT_GROUP_ID,
  existingNames: Iterable<string> = []
): WorkflowBlueprint {
  const now = new Date().toISOString()
  return {
    blueprintId: DRAFT_BLUEPRINT_ID,
    groupId: groupId || UNGROUPED_BLUEPRINT_GROUP_ID,
    name: pickUniqueBlueprintName(DEFAULT_DRAFT_BLUEPRINT_NAME, existingNames),
    description: '',
    sortOrder: 0,
    isBuiltin: false,
    revision: 0,
    createdAt: now,
    updatedAt: now,
    inputs: DEFAULT_BLUEPRINT_INPUTS.map((i) => ({ ...i })),
    stages: []
  }
}

export function extractBlueprintDefinition(
  blueprint: WorkflowBlueprint
): WorkflowBlueprintDefinition {
  return {
    groupId: blueprint.groupId,
    name: blueprint.name,
    description: blueprint.description,
    sortOrder: blueprint.sortOrder,
    inputs: blueprint.inputs,
    stages: blueprint.stages
  }
}

export function pickDefaultAiTarget(
  clis: readonly CliRadarEntry[],
  opts: { readonlyRequired?: boolean } = {}
): {
  cliId: Exclude<WorkflowCliId, 'shell'>
  model: string | null
  effort: WorkflowEffort
} {
  const aiClis = clis.filter((c) => c.adapterRegistered && c.id !== 'shell' && c.id !== 'custom')
  const installed = aiClis.filter((c) => c.installed)
  const pickFrom = (pool: readonly CliRadarEntry[]): CliRadarEntry | null => {
    if (opts.readonlyRequired) {
      return (
        pool.find((c) => c.online && c.capabilities.readonlySupported) ??
        pool.find((c) => c.capabilities.readonlySupported) ??
        null
      )
    }
    return pool.find((c) => c.online) ?? pool[0] ?? null
  }
  const chosen =
    pickFrom(installed) ??
    installed.find((c) => c.online) ??
    installed[0] ??
    pickFrom(aiClis) ??
    aiClis[0] ??
    null
  if (chosen) {
    const cliId = chosen.id as Exclude<WorkflowCliId, 'shell'>
    const model = chosen.defaultModel ?? chosen.availableModels[0]?.id ?? null
    const effort: WorkflowEffort = chosen.supportedEfforts.includes('medium')
      ? 'medium'
      : (chosen.supportedEfforts[0] ?? null)
    return { cliId, model, effort }
  }
  return { cliId: 'codex', model: 'gpt-6.1-sol', effort: 'medium' }
}

export function createDefaultBlueprintNode(
  existingStages: readonly BlueprintStage[],
  clis: readonly CliRadarEntry[],
  titleOverride?: string
): BlueprintNode {
  const usedIds = new Set(existingStages.flatMap((s) => s.nodes.map((n) => n.nodeId)))
  const totalCount = usedIds.size + 1
  const nodeId = slugNodeId(`step_${totalCount}`, `step_${totalCount}`, usedIds)
  const target = pickDefaultAiTarget(clis)
  return {
    nodeId,
    title: titleOverride?.trim() || `处理步骤 ${totalCount}`,
    nodeKind: 'ai',
    cliId: target.cliId,
    model: target.model,
    effort: target.effort,
    prompt: '根据任务需求完成本阶段职责：\n{{input.goal}}\n上阶段参考：{{prev.summary}}',
    readonly: false,
    rejectPolicy: null
  }
}

export function createDefaultBlueprintStage(
  existingStages: readonly BlueprintStage[],
  clis: readonly CliRadarEntry[],
  titleOverride?: string
): BlueprintStage {
  const usedStageIds = new Set(existingStages.map((s) => s.stageId))
  const nextNum = existingStages.length + 1
  const stageId = slugStageId(`stage_${nextNum}`, `stage_${nextNum}`, usedStageIds)
  const node = createDefaultBlueprintNode(existingStages, clis)
  return {
    stageId,
    title: titleOverride?.trim() || `阶段 ${nextNum}`,
    nodes: [node]
  }
}

function sanitizeTemplateVariables(text: string, allowedInputKeys: ReadonlySet<string>): string {
  return text.replace(/\{\{([^{}]+)\}\}/g, (full, rawVar: string) => {
    const variable = rawVar.trim()
    if (variable === 'prev.summary' || variable === 'reject.reason') {
      return full
    }
    if (variable.startsWith('input.') && allowedInputKeys.has(variable.slice(6))) {
      return full
    }
    return ''
  })
}

/** Ensures all rejectPolicy targets strictly point upstream and strips unknown template variables. */
export function sanitizeBlueprintStages(
  stages: readonly BlueprintStage[],
  allowedInputKeys: ReadonlySet<string> = new Set(['goal', 'directory'])
): BlueprintStage[] {
  const stageIndexByNodeId = new Map<string, number>()
  stages.forEach((stage, idx) => {
    for (const node of stage.nodes) {
      stageIndexByNodeId.set(node.nodeId, idx)
    }
  })

  return stages.map((stage, stageIdx) => ({
    ...stage,
    nodes: stage.nodes.map((node) => {
      const targetStageIdx = node.rejectPolicy
        ? stageIndexByNodeId.get(node.rejectPolicy.targetNodeId)
        : undefined
      const validReject =
        node.rejectPolicy && targetStageIdx !== undefined && targetStageIdx < stageIdx
          ? {
              targetNodeId: node.rejectPolicy.targetNodeId,
              maxLoops: Math.max(1, Math.min(10, Math.round(node.rejectPolicy.maxLoops)))
            }
          : null

      if (node.nodeKind === 'ai') {
        const cleanedPrompt = sanitizeTemplateVariables(node.prompt, allowedInputKeys).trim()
        return { ...node, prompt: cleanedPrompt || '{{input.goal}}', rejectPolicy: validReject }
      }
      if (node.nodeKind === 'shell') {
        const cleanedCmd = sanitizeTemplateVariables(node.command, allowedInputKeys).trim()
        return { ...node, command: cleanedCmd || 'echo ok', rejectPolicy: validReject }
      }
      const cleanedInstructions = node.instructions
        ? sanitizeTemplateVariables(node.instructions, allowedInputKeys).trim()
        : undefined
      return { ...node, instructions: cleanedInstructions || undefined, rejectPolicy: validReject }
    })
  }))
}

/** Removes a node from stages and cleans any downstream rejectPolicy pointing to it. */
export function removeBlueprintNodeFromStages(
  stages: readonly BlueprintStage[],
  stageId: string,
  nodeId: string,
  allowedInputKeys?: ReadonlySet<string>
): { stages: BlueprintStage[]; emptiedStageId: string | null } {
  let emptiedStageId: string | null = null
  const updated = stages.map((stage) => {
    if (stage.stageId !== stageId) {
      return stage
    }
    const remaining = stage.nodes.filter((n) => n.nodeId !== nodeId)
    if (remaining.length === 0) {
      emptiedStageId = stage.stageId
    }
    return { ...stage, nodes: remaining }
  })
  return { stages: sanitizeBlueprintStages(updated, allowedInputKeys), emptiedStageId }
}

export function buildAiPromptWithGoalRef(rawPrompt: string, stageIndex: number): string {
  const cleaned = rawPrompt.trim()
  const hasGoal = cleaned.includes('{{input.goal}}')
  const hasPrev = cleaned.includes('{{prev.summary}}')
  if (!cleaned) {
    return stageIndex === 0
      ? '{{input.goal}}\n退回说明：{{reject.reason}}'
      : '基于任务需求与上一阶段结果继续推进：\n{{input.goal}}\n上阶段摘要：{{prev.summary}}'
  }
  const parts = [cleaned]
  if (!hasGoal) {
    parts.push('任务需求：{{input.goal}}')
  }
  if (stageIndex > 0 && !hasPrev) {
    parts.push('上阶段摘要：{{prev.summary}}')
  }
  if (stageIndex === 0 && !cleaned.includes('{{reject.reason}}')) {
    parts.push('退回说明：{{reject.reason}}')
  }
  return parts.join('\n')
}

/** Converts a completed solo/autonomous run into a valid reusable Blueprint definition. */
export function distillRunSnapshotToBlueprint(
  snapshot: WorkflowRunSnapshot,
  groupId: string = UNGROUPED_BLUEPRINT_GROUP_ID,
  clis: readonly CliRadarEntry[] = []
): WorkflowBlueprintDefinition {
  const usedIds = new Set<string>()
  const specById = new Map(snapshot.run.spec.nodes.map((n) => [n.nodeId, n]))
  const stages: BlueprintStage[] = []
  const autonomousSteps = (snapshot.autonomous?.steps ?? []).filter(
    (s) => s.kind === 'dispatch' && s.nodeIds.length > 0
  )

  if (autonomousSteps.length > 0) {
    autonomousSteps.forEach((step, idx) => {
      const nodes: BlueprintNode[] = []
      for (const nodeId of step.nodeIds) {
        const spec = specById.get(nodeId)
        if (!spec) {
          continue
        }
        const safeId = slugNodeId(spec.nodeId, `step_${idx + 1}`, usedIds)
        nodes.push(
          spec.cliId === 'shell'
            ? {
                nodeId: safeId,
                title: spec.title,
                nodeKind: 'shell',
                command: spec.prompt.trim() || 'echo ok'
              }
            : {
                nodeId: safeId,
                title: spec.title,
                nodeKind: 'ai',
                cliId: spec.cliId,
                model: spec.model,
                effort: spec.effort,
                prompt: buildAiPromptWithGoalRef(
                  spec.cleanPrompt?.trim() || spec.prompt.trim(),
                  idx
                ),
                readonly: spec.workspacePolicy === 'readonly_base'
              }
        )
      }
      if (nodes.length > 0) {
        stages.push({ stageId: `stage_${idx + 1}`, title: step.title || `阶段 ${idx + 1}`, nodes })
      }
    })
  } else {
    const first = snapshot.run.spec.nodes[0]
    if (first) {
      const safeId = slugNodeId(first.nodeId, 'main_step', usedIds)
      stages.push({
        stageId: 'stage_1',
        title: '核心处理',
        nodes:
          first.cliId === 'shell'
            ? [
                {
                  nodeId: safeId,
                  title: first.title || '命令执行',
                  nodeKind: 'shell',
                  command: first.prompt.trim() || 'echo ok'
                }
              ]
            : [
                {
                  nodeId: safeId,
                  title: first.title || 'AI 执行',
                  nodeKind: 'ai',
                  cliId: first.cliId,
                  model: first.model,
                  effort: first.effort,
                  prompt: '{{input.goal}}',
                  readonly: first.workspacePolicy === 'readonly_base'
                }
              ]
      })
    }
  }

  if (stages.length === 0) {
    const fallbackTarget = pickDefaultAiTarget(clis)
    stages.push({
      stageId: 'stage_1',
      title: '拆解与实现',
      nodes: [
        {
          nodeId: 'implement',
          title: '核心执行',
          nodeKind: 'ai',
          cliId: fallbackTarget.cliId,
          model: fallbackTarget.model,
          effort: fallbackTarget.effort,
          prompt: '{{input.goal}}',
          readonly: false
        }
      ]
    })
  }

  stages.push({
    stageId: `stage_${stages.length + 1}`,
    title: '人工拍板',
    nodes: [
      {
        nodeId: slugNodeId('human_review', 'gate_final', usedIds),
        title: '审阅结果并放行',
        nodeKind: 'human_gate',
        rejectPolicy: { targetNodeId: stages[0]!.nodes[0]!.nodeId, maxLoops: 2 }
      }
    ]
  })

  return {
    groupId: groupId || UNGROUPED_BLUEPRINT_GROUP_ID,
    name: `${snapshot.run.title.slice(0, 32) || '提炼工作模式'}`,
    description: '由单聊会话提炼生成的可复用工作模式',
    sortOrder: 0,
    inputs: DEFAULT_BLUEPRINT_INPUTS.map((i) => ({ ...i })),
    stages: sanitizeBlueprintStages(stages)
  }
}

export function buildStarterBlueprintDefinition(
  groupId: string,
  name: string,
  description: string,
  clis: readonly CliRadarEntry[] = []
): WorkflowBlueprintDefinition {
  const target = pickDefaultAiTarget(clis)
  return {
    groupId: groupId || UNGROUPED_BLUEPRINT_GROUP_ID,
    name: name.trim() || DEFAULT_DRAFT_BLUEPRINT_NAME,
    description: description.trim() || '自定义工作模式',
    sortOrder: 0,
    inputs: DEFAULT_BLUEPRINT_INPUTS.map((i) => ({ ...i })),
    stages: [
      {
        stageId: 'stage_1',
        title: '核心执行',
        nodes: [
          {
            nodeId: 'execute',
            title: '方案与实现',
            nodeKind: 'ai',
            cliId: target.cliId,
            model: target.model,
            effort: target.effort,
            prompt: '{{input.goal}}\n退回说明：{{reject.reason}}',
            readonly: false
          }
        ]
      },
      {
        stageId: 'stage_2',
        title: '人工拍板',
        nodes: [
          {
            nodeId: 'approve_gate',
            title: '人工复核放行',
            nodeKind: 'human_gate',
            rejectPolicy: { targetNodeId: 'execute', maxLoops: 2 }
          }
        ]
      }
    ]
  }
}
