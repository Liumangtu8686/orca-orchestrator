import { randomBytes } from 'node:crypto'
import type {
  WorkflowMode,
  WorkflowMutationResult,
  WorkflowTemplateListResult,
  WorkflowTemplateNodeSpec,
  WorkflowTemplateRecord,
  WorkflowTemplateStageSpec
} from '../../../../shared/workflow/workflow-types'
import type { CliRadarService } from '../adapters/cli-radar-service'
import type { WorkflowDb } from '../db/workflow-db'
import {
  BUILTIN_TEMPLATE_IDS,
  buildBuiltinTemplates,
  deleteCustomTemplateRow,
  listCustomTemplateRows,
  upsertCustomTemplateRow
} from '../db/workflow-db-templates'
import { failMutation } from './workflow-interventions'

export type SaveWorkflowTemplateParams = {
  templateId?: string
  name: string
  description?: string
  mode?: WorkflowMode
  stages: WorkflowTemplateStageSpec[]
}

function sanitizeTemplateNode(node: WorkflowTemplateNodeSpec): WorkflowTemplateNodeSpec {
  const isShell = node.cliId === 'shell'
  const workspacePolicy =
    isShell && node.workspacePolicy === 'readonly_base' ? 'isolated_worktree' : node.workspacePolicy
  const pinnedSkills = isShell
    ? []
    : [...new Set((node.pinnedSkills ?? []).map((s) => s.trim()).filter(Boolean))].slice(0, 12)
  const mcpPolicy = isShell
    ? undefined
    : node.mcpPolicy === 'disabled' || node.mcpPolicy === 'inherit'
      ? node.mcpPolicy
      : workspacePolicy === 'readonly_base'
        ? 'disabled'
        : undefined
  return {
    title: node.title.trim().slice(0, 120) || (isShell ? '命令校验' : node.cliId),
    cliId: node.cliId,
    model: isShell ? null : node.model?.trim() || null,
    effort: isShell ? null : (node.effort ?? null),
    role: isShell ? 'executor' : node.role,
    prompt: node.prompt,
    workspacePolicy,
    approvalPolicy: node.approvalPolicy,
    ...(mcpPolicy ? { mcpPolicy } : {}),
    ...(pinnedSkills.length > 0 ? { pinnedSkills } : {})
  }
}

export async function listWorkflowTemplates(
  db: WorkflowDb,
  radar: CliRadarService
): Promise<WorkflowTemplateListResult> {
  const radarRes = await radar.listClis(false).catch(() => ({ clis: [] }))
  const builtins = buildBuiltinTemplates(radarRes.clis)
  const custom = listCustomTemplateRows(db.rawDb())
  return { templates: [...builtins, ...custom] }
}

export function saveWorkflowTemplate(
  db: WorkflowDb,
  params: SaveWorkflowTemplateParams
): WorkflowMutationResult<{ template: WorkflowTemplateRecord }> {
  const name = params.name.trim()
  if (!name || name.length > 80) {
    return failMutation('SCHEMA_VALIDATION_FAILED', 'Template name must be 1..80 characters')
  }
  const templateId = params.templateId?.trim() || `tpl_${randomBytes(6).toString('hex')}`
  if (BUILTIN_TEMPLATE_IDS.has(templateId) || templateId.startsWith('builtin_')) {
    return failMutation('SCHEMA_VALIDATION_FAILED', 'Built-in templates cannot be overwritten')
  }
  const cleanedStages = params.stages
    .map((stage) => ({
      edgeTransferMode: stage.edgeTransferMode,
      nodes: stage.nodes.map(sanitizeTemplateNode)
    }))
    .filter((stage) => stage.nodes.length > 0)
  if (cleanedStages.length === 0) {
    return failMutation('SCHEMA_VALIDATION_FAILED', 'Template must contain at least 1 stage')
  }
  const now = new Date().toISOString()
  const existing = listCustomTemplateRows(db.rawDb()).find((t) => t.templateId === templateId)
  const record: WorkflowTemplateRecord = {
    templateId,
    name,
    description: (params.description ?? '').trim().slice(0, 200),
    mode: params.mode ?? 'dag_workflow',
    stages: cleanedStages,
    isBuiltin: false,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  }
  upsertCustomTemplateRow(db.rawDb(), record)
  return { ok: true, data: { template: record } }
}

export function deleteWorkflowTemplate(
  db: WorkflowDb,
  templateId: string
): WorkflowMutationResult<{ deleted: boolean }> {
  const trimmed = templateId.trim()
  if (!trimmed || BUILTIN_TEMPLATE_IDS.has(trimmed) || trimmed.startsWith('builtin_')) {
    return failMutation('SCHEMA_VALIDATION_FAILED', 'Built-in templates cannot be deleted')
  }
  const deleted = deleteCustomTemplateRow(db.rawDb(), trimmed)
  return { ok: true, data: { deleted } }
}
