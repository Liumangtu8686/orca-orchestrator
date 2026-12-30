import type {
  BlueprintNode,
  BlueprintStage,
  WorkflowBlueprint
} from '../../../../../shared/workflow/workflow-phase6a-types'
import type {
  CliRadarEntry,
  WorkflowCliId,
  WorkflowEffort,
  WorkflowTemplateStageSpec
} from '../../../../../shared/workflow/workflow-types'
import { friendlyCliToolName } from '../../../../../shared/workflow/workflow-error-copy'
import {
  buildAiPromptWithGoalRef,
  DEFAULT_DRAFT_BLUEPRINT_NAME,
  pickDefaultAiTarget,
  sanitizeBlueprintStages,
  slugNodeId,
  slugStageId
} from './blueprint-distill'

export function deriveConciseBlueprintTitle(
  plannedTitle: string | null | undefined,
  rawPrompt: string
): string {
  const fromPlan = (plannedTitle ?? '')
    .replace(/[《》「」【】"']/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (fromPlan && fromPlan !== DEFAULT_DRAFT_BLUEPRINT_NAME) {
    return fromPlan.slice(0, 22)
  }
  const firstClause = rawPrompt
    .replace(/^(请|帮我|我想|做一个|生成一个|搭建一个|设计一个|创建一个)/, '')
    .split(/[，。！？\n;；]/)[0]
    ?.trim()
  if (firstClause && firstClause.length >= 2) {
    return firstClause.slice(0, 20)
  }
  return DEFAULT_DRAFT_BLUEPRINT_NAME
}

export function summarizeBlueprintForPlanner(blueprint: WorkflowBlueprint): string {
  return blueprint.stages
    .map((stage, idx) => {
      const nodeSummary = stage.nodes
        .map((n) => {
          if (n.nodeKind === 'shell') {
            return `${n.title}[脚本:${n.command.slice(0, 40)}]`
          }
          if (n.nodeKind === 'human_gate') {
            const back = n.rejectPolicy ? `,驳回退回:${n.rejectPolicy.targetNodeId}` : ''
            return `${n.title}[人工门禁${back}]`
          }
          const modelSuffix = n.model ? `/${n.model}` : ''
          const back = n.rejectPolicy ? `,退回:${n.rejectPolicy.targetNodeId}` : ''
          return `${n.title}[${n.cliId}${modelSuffix}${n.readonly ? ',只读' : ''}${back}]`
        })
        .join(' + ')
      return `阶段${idx + 1}(${stage.title}): ${nodeSummary}`
    })
    .join('\n')
}

/** Converts WorkflowDraftPlanner stages into validated Blueprint stages without auto-running. */
export function convertPlannedStagesToBlueprintStages(
  plannedStages: readonly WorkflowTemplateStageSpec[],
  allowedInputKeys: ReadonlySet<string> = new Set(['goal', 'directory']),
  clis: readonly CliRadarEntry[] = []
): BlueprintStage[] {
  const cliById = new Map(clis.map((c) => [c.id, c]))
  const hasAnyInstalledCli = clis.some(
    (c) => c.adapterRegistered && c.installed && c.id !== 'shell' && c.id !== 'custom'
  )
  const usedStageIds = new Set<string>()
  const usedNodeIds = new Set<string>()
  const stages: BlueprintStage[] = []
  let firstExecNodeId: string | null = null

  plannedStages.forEach((rawStage, stageIdx) => {
    const nodes: BlueprintNode[] = []
    let wantsHumanGate = false

    for (const rawNode of rawStage.nodes) {
      if (rawNode.approvalPolicy === 'after_run' || rawNode.approvalPolicy === 'both') {
        wantsHumanGate = true
      }
      const nodeId = slugNodeId(rawNode.title, `step_${stageIdx + 1}`, usedNodeIds)
      if (stageIdx === 0 && !firstExecNodeId) {
        firstExecNodeId = nodeId
      }

      if (rawNode.cliId === 'shell') {
        // Never interpolate user multiline {{input.goal}} into shell commands (Windows safety).
        const safeCommand = rawNode.prompt.replace(/\{\{\s*input\.goal\s*\}\}/g, '').trim()
        nodes.push({
          nodeId,
          title: rawNode.title.trim() || '本地校验',
          nodeKind: 'shell',
          command: safeCommand || 'echo ok',
          rejectPolicy:
            stageIdx > 0 && firstExecNodeId ? { targetNodeId: firstExecNodeId, maxLoops: 2 } : null
        })
      } else {
        const isReviewer =
          rawNode.role === 'reviewer' || rawNode.workspacePolicy === 'readonly_base'
        const readonly = rawNode.workspacePolicy === 'readonly_base' || rawNode.role === 'reviewer'
        const rawCliEntry = rawNode.cliId === 'custom' ? null : (cliById.get(rawNode.cliId) ?? null)
        const needsFallback =
          rawNode.cliId === 'custom' ||
          (hasAnyInstalledCli && Boolean(rawCliEntry && !rawCliEntry.installed))
        const target = needsFallback
          ? pickDefaultAiTarget(clis, { readonlyRequired: readonly })
          : {
              cliId: rawNode.cliId as Exclude<typeof rawNode.cliId, 'shell' | 'custom'>,
              model: rawNode.model ?? null,
              effort: rawNode.effort ?? 'medium'
            }
        const resolvedEntry = cliById.get(target.cliId) ?? null
        const effectiveReadonly =
          readonly && resolvedEntry && !resolvedEntry.capabilities.readonlySupported
            ? false
            : readonly
        nodes.push({
          nodeId,
          title: rawNode.title.trim() || 'AI 处理',
          nodeKind: 'ai',
          cliId: target.cliId,
          model: target.model,
          effort: target.effort,
          prompt: buildAiPromptWithGoalRef(rawNode.prompt, stageIdx),
          readonly: effectiveReadonly,
          rejectPolicy:
            stageIdx > 0 && isReviewer && firstExecNodeId
              ? { targetNodeId: firstExecNodeId, maxLoops: 2 }
              : null
        })
      }
    }

    if (nodes.length > 0) {
      const stageTitle =
        nodes.length === 1
          ? nodes[0]!.title
          : stageIdx === 0
            ? '拆解与实现'
            : `协同处理 ${stageIdx + 1}`
      stages.push({
        stageId: slugStageId(`stage_${stageIdx + 1}`, `stage_${stageIdx + 1}`, usedStageIds),
        title: stageTitle,
        nodes
      })
    }

    if (wantsHumanGate && firstExecNodeId && stageIdx === plannedStages.length - 1) {
      stages.push({
        stageId: slugStageId('stage_approval', 'stage_approval', usedStageIds),
        title: '人工拍板',
        nodes: [
          {
            nodeId: slugNodeId('human_gate', 'gate_final', usedNodeIds),
            title: '人工复核并放行',
            nodeKind: 'human_gate',
            rejectPolicy: { targetNodeId: firstExecNodeId, maxLoops: 2 }
          }
        ]
      })
    }
  })

  return sanitizeBlueprintStages(stages, allowedInputKeys)
}

export type BlueprintModelChoice = {
  value: string
  label: string
  cliId: Exclude<WorkflowCliId, 'shell'>
  model: string | null
  installed: boolean
}

export type BlueprintNodeFormDraft = {
  title: string
  nodeKind: BlueprintNode['nodeKind']
  aiCliId: Exclude<WorkflowCliId, 'shell'>
  aiModel: string | null
  aiEffort: WorkflowEffort
  aiReadonly: boolean
  prompt: string
  command: string
  instructions: string
  rejectTarget: string
  maxLoops: number
}

export function buildBlueprintModelChoices(
  clis: readonly CliRadarEntry[],
  currentCliId: Exclude<WorkflowCliId, 'shell'>,
  currentModel: string | null
): BlueprintModelChoice[] {
  const cliById = new Map(clis.map((c) => [c.id, c]))
  const hasRadarData = clis.length > 0
  const choices: BlueprintModelChoice[] = []
  const seen = new Set<string>()
  const pushChoice = (
    cliId: Exclude<WorkflowCliId, 'shell'>,
    model: string | null,
    displayLabel?: string
  ): void => {
    const val = `${cliId}::${model ?? ''}`
    if (seen.has(val)) {
      return
    }
    seen.add(val)
    const entry = cliById.get(cliId)
    const installed = !hasRadarData || cliId === 'custom' || Boolean(entry?.installed)
    const modelText = displayLabel?.trim() || model
    const baseLabel = modelText
      ? `${friendlyCliToolName(cliId)} · ${modelText}`
      : `${friendlyCliToolName(cliId)} · 默认模型`
    choices.push({
      value: val,
      label: installed ? baseLabel : `${baseLabel}（本机未安装）`,
      cliId,
      model,
      installed
    })
  }

  const installedClis = clis.filter(
    (cli) => cli.id !== 'shell' && cli.id !== 'custom' && cli.adapterRegistered && cli.installed
  )
  const currentIsInstalledListed = installedClis.some(
    (cli) =>
      cli.id === currentCliId &&
      (cli.availableModels.length === 0
        ? (cli.defaultModel ?? null) === currentModel
        : cli.availableModels.some((m) => m.id === currentModel))
  )

  // Only echo the current selection first when it is missing locally or absent from probed catalogs.
  if (!currentIsInstalledListed) {
    pushChoice(currentCliId, currentModel)
  }

  for (const cli of installedClis) {
    const id = cli.id as Exclude<WorkflowCliId, 'shell'>
    if (cli.availableModels.length === 0) {
      pushChoice(id, cli.defaultModel)
    } else {
      for (const m of cli.availableModels) {
        pushChoice(id, m.id, m.label)
      }
    }
  }
  return choices
}

export function toInitialNodeFormDraft(
  node: BlueprintNode,
  clis: readonly CliRadarEntry[]
): BlueprintNodeFormDraft {
  const defaultTarget = pickDefaultAiTarget(clis)
  return {
    title: node.title,
    nodeKind: node.nodeKind,
    aiCliId: node.nodeKind === 'ai' ? node.cliId : defaultTarget.cliId,
    aiModel: node.nodeKind === 'ai' ? node.model : defaultTarget.model,
    aiEffort: node.nodeKind === 'ai' ? node.effort : defaultTarget.effort,
    aiReadonly: node.nodeKind === 'ai' ? node.readonly : false,
    prompt: node.nodeKind === 'ai' ? node.prompt : '{{input.goal}}',
    command: node.nodeKind === 'shell' ? node.command : 'echo ok',
    instructions: node.nodeKind === 'human_gate' ? (node.instructions ?? '') : '',
    rejectTarget: node.rejectPolicy?.targetNodeId ?? '',
    maxLoops: node.rejectPolicy?.maxLoops ?? 2
  }
}

/** Builds a schema-valid BlueprintNode while strictly preserving all unedited optional fields. */
export function buildUpdatedBlueprintNode(
  baseNode: BlueprintNode,
  draft: BlueprintNodeFormDraft,
  validUpstreamIds: ReadonlySet<string>
): BlueprintNode | null {
  const trimmedTitle = draft.title.trim()
  if (!trimmedTitle) {
    return null
  }
  const rejectPolicy =
    draft.rejectTarget && validUpstreamIds.has(draft.rejectTarget)
      ? {
          targetNodeId: draft.rejectTarget,
          maxLoops: Math.max(1, Math.min(10, draft.maxLoops))
        }
      : null
  const preservedArtifacts = baseNode.expectedArtifacts
    ? { expectedArtifacts: baseNode.expectedArtifacts }
    : {}

  if (draft.nodeKind === 'shell') {
    const preservedShellWorkspace =
      baseNode.nodeKind === 'shell' && baseNode.workspacePolicy
        ? { workspacePolicy: baseNode.workspacePolicy }
        : {}
    return {
      ...preservedArtifacts,
      ...preservedShellWorkspace,
      nodeId: baseNode.nodeId,
      title: trimmedTitle,
      nodeKind: 'shell',
      command: draft.command.trim() || 'echo ok',
      rejectPolicy
    }
  }
  if (draft.nodeKind === 'human_gate') {
    return {
      ...preservedArtifacts,
      nodeId: baseNode.nodeId,
      title: trimmedTitle,
      nodeKind: 'human_gate',
      instructions: draft.instructions.trim() || undefined,
      rejectPolicy
    }
  }
  const preservedAiFields =
    baseNode.nodeKind === 'ai'
      ? {
          ...(baseNode.customCommandRef !== undefined && draft.aiCliId === baseNode.cliId
            ? { customCommandRef: baseNode.customCommandRef }
            : {}),
          ...(baseNode.workspacePolicy ? { workspacePolicy: baseNode.workspacePolicy } : {})
        }
      : {}
  return {
    ...preservedArtifacts,
    ...preservedAiFields,
    nodeId: baseNode.nodeId,
    title: trimmedTitle,
    nodeKind: 'ai',
    cliId: draft.aiCliId,
    model: draft.aiModel,
    effort: draft.aiEffort,
    prompt: draft.prompt.trim() || '{{input.goal}}',
    readonly: draft.aiReadonly,
    rejectPolicy
  }
}
