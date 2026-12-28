import type {
  AutonomousRuntimeState,
  TemplateEdgeTransferMode,
  WorkflowMutationResult,
  WorkflowRunRecord,
  WorkflowTemplateNodeSpec,
  WorkflowTemplateRecord,
  WorkflowTemplateStageSpec
} from '../../../../shared/workflow/workflow-types'
import type { WorkflowDb } from '../db/workflow-db'
import { failMutation } from '../engine/workflow-interventions'
import { saveWorkflowTemplate } from '../engine/workflow-template-service'
import { stripInjectedPromptPrefixes } from './autonomous-types-and-schema'

/**
 * 0-Token deterministic distiller: extracts effective succeeded stages & parallel nodes
 * from a finished autonomous run, filtering out failed/superseded nodes and ask_user pauses.
 */
export function distillAutonomousRunToTemplateStages(args: {
  db: WorkflowDb
  run: WorkflowRunRecord
  autonomous: AutonomousRuntimeState
}): WorkflowTemplateStageSpec[] {
  const { db, run, autonomous } = args
  const specById = new Map(run.spec.nodes.map((n) => [n.nodeId, n]))
  const runtimeById = new Map(db.listNodes(run.runId).map((n) => [n.nodeId, n]))

  // Track any node IDs explicitly superseded by a later successful retry/replacement.
  const supersededIds = new Set<string>()
  for (const spec of run.spec.nodes) {
    if (spec.replacesNodeId && runtimeById.get(spec.nodeId)?.status === 'Done') {
      supersededIds.add(spec.replacesNodeId)
    }
  }

  const stages: WorkflowTemplateStageSpec[] = []
  for (const step of autonomous.steps) {
    if (step.kind !== 'dispatch' || step.nodeIds.length === 0) {
      continue
    }
    const effectiveNodes: WorkflowTemplateNodeSpec[] = []
    let anyInheritPatch = false

    for (const nodeId of step.nodeIds) {
      if (supersededIds.has(nodeId)) {
        continue
      }
      const rt = runtimeById.get(nodeId)
      const spec = specById.get(nodeId)
      if (!rt || !spec || rt.status !== 'Done') {
        continue
      }
      const incoming = run.spec.edges.filter((e) => e.to === nodeId)
      if (incoming.some((e) => e.transfer.applyPatchToWorkspace)) {
        anyInheritPatch = true
      }
      const rawPrompt = spec.cleanPrompt?.trim() || spec.prompt
      const cleanPrompt =
        spec.cliId === 'shell' ? rawPrompt.trim() : stripInjectedPromptPrefixes(rawPrompt)
      const isShell = spec.cliId === 'shell'
      effectiveNodes.push({
        title: spec.title,
        cliId: spec.cliId,
        model: isShell ? null : spec.model,
        effort: isShell ? null : spec.effort,
        role: isShell ? 'executor' : spec.role,
        prompt: cleanPrompt,
        workspacePolicy: spec.workspacePolicy,
        approvalPolicy: 'auto',
        ...(isShell
          ? {}
          : {
              mcpPolicy:
                spec.mcpPolicy ??
                (spec.workspacePolicy === 'readonly_base' ? 'disabled' : 'inherit'),
              ...(spec.pinnedSkills && spec.pinnedSkills.length > 0
                ? { pinnedSkills: [...spec.pinnedSkills] }
                : {})
            })
      })
    }

    if (effectiveNodes.length === 0) {
      continue
    }
    const prevStage = stages.at(-1)
    const canInherit =
      stages.length > 0 &&
      prevStage !== undefined &&
      prevStage.nodes.length === 1 &&
      prevStage.nodes[0].workspacePolicy === 'isolated_worktree' &&
      effectiveNodes.every((n) => n.workspacePolicy === 'isolated_worktree')
    const edgeTransferMode: TemplateEdgeTransferMode =
      anyInheritPatch && canInherit ? 'inherit_patch' : 'summary_diff'

    stages.push({ edgeTransferMode, nodes: effectiveNodes })
  }

  return stages
}

export function saveAutonomousRunAsTemplate(args: {
  db: WorkflowDb
  runId: string
  name: string
  description?: string
}): WorkflowMutationResult<{ template: WorkflowTemplateRecord }> {
  const run = args.db.getRun(args.runId)
  if (!run) {
    return failMutation('RUN_NOT_FOUND', `Run ${args.runId} not found`)
  }
  if (run.spec.orchestrationMode !== 'autonomous') {
    return failMutation('INVALID_STATE_TRANSITION', '仅支持从全自动推进完成的任务中提炼常用流程。')
  }
  const autonomous = args.db.getAutonomousState(args.runId)
  if (!autonomous || (autonomous.status !== 'finished' && run.state !== 'Completed')) {
    return failMutation('INVALID_STATE_TRANSITION', '请等待全自动任务成功结束后再保存为常用流程。')
  }
  const stages = distillAutonomousRunToTemplateStages({
    db: args.db,
    run,
    autonomous
  })
  if (stages.length === 0) {
    return failMutation(
      'SCHEMA_VALIDATION_FAILED',
      '本次全自动任务没有可提炼的有效执行步骤，无法保存为常用流程。'
    )
  }
  const nodeCount = stages.reduce((acc, s) => acc + s.nodes.length, 0)
  return saveWorkflowTemplate(args.db, {
    name: args.name,
    description: args.description?.trim() || `${stages.length} 阶段 · ${nodeCount} 步骤常用流程`,
    mode: 'dag_workflow',
    stages
  })
}
