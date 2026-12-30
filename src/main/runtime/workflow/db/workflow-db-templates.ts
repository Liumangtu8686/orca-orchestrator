import type { DatabaseSync } from 'node:sqlite'
import type {
  CliRadarEntry,
  WorkflowCliId,
  WorkflowMode
} from '../../../../shared/workflow/workflow-types'
import type {
  WorkflowTemplateRecord,
  WorkflowTemplateStageSpec
} from '../../../../shared/workflow/workflow-phase4-types'

export const BUILTIN_TEMPLATE_IDS = new Set([
  'builtin_fast_single',
  'builtin_write_review',
  'builtin_write_verify_review'
])

const BUILTIN_CREATED_AT = '2026-01-01T00:00:00.000Z'

function resolveOnlineAiCli(
  clis: CliRadarEntry[],
  preferred?: WorkflowCliId
): { cliId: WorkflowCliId; model: string | null; effort: 'low' | 'medium' | 'high' | null } {
  const candidates: WorkflowCliId[] = preferred
    ? [preferred, 'codex', 'kiro', 'agy', 'grok', 'cursor']
    : ['codex', 'kiro', 'agy', 'grok', 'cursor']
  for (const id of candidates) {
    if (id === 'shell' || id === 'custom') {
      continue
    }
    const entry = clis.find((c) => c.id === id && c.adapterRegistered && c.online)
    if (entry) {
      const model = entry.defaultModel ?? entry.availableModels[0]?.id ?? null
      const modelMeta = entry.availableModels.find((m) => m.id === model)
      const effort =
        id === 'kiro' && model === 'auto'
          ? null
          : modelMeta?.defaultEffort === 'low' ||
              modelMeta?.defaultEffort === 'medium' ||
              modelMeta?.defaultEffort === 'high'
            ? modelMeta.defaultEffort
            : id === 'codex'
              ? 'medium'
              : null
      return { cliId: id, model, effort }
    }
  }
  const fallbackEntry = clis.find((c) => c.id === 'codex')
  return {
    cliId: 'codex',
    model: fallbackEntry?.defaultModel ?? 'gpt-6-luna',
    effort: 'medium'
  }
}

function resolveSecondaryReviewCli(
  clis: CliRadarEntry[],
  primaryCliId: WorkflowCliId
): { cliId: WorkflowCliId; model: string | null; effort: 'low' | 'medium' | 'high' | null } {
  const alt = clis.find(
    (c) =>
      c.id !== primaryCliId &&
      c.id !== 'shell' &&
      c.id !== 'custom' &&
      c.adapterRegistered &&
      c.online
  )
  if (alt) {
    const model = alt.defaultModel ?? alt.availableModels[0]?.id ?? null
    const modelMeta = alt.availableModels.find((m) => m.id === model)
    const effort =
      alt.id === 'kiro' && model === 'auto'
        ? null
        : modelMeta?.defaultEffort === 'low' ||
            modelMeta?.defaultEffort === 'medium' ||
            modelMeta?.defaultEffort === 'high'
          ? modelMeta.defaultEffort
          : alt.id === 'codex'
            ? 'medium'
            : null
    return { cliId: alt.id as WorkflowCliId, model, effort }
  }
  return resolveOnlineAiCli(clis, primaryCliId)
}

/** Builds the 3 immutable built-in templates dynamically matched to currently online CLIs. */
export function buildBuiltinTemplates(clis: CliRadarEntry[]): WorkflowTemplateRecord[] {
  const primary = resolveOnlineAiCli(clis)
  const reviewer = resolveSecondaryReviewCli(clis, primary.cliId)

  return [
    {
      templateId: 'builtin_fast_single',
      name: '极速单步',
      description: '1 阶段单 AI 快速改动或问答',
      mode: 'dag_workflow',
      isBuiltin: true,
      createdAt: BUILTIN_CREATED_AT,
      updatedAt: BUILTIN_CREATED_AT,
      stages: [
        {
          edgeTransferMode: 'summary_diff',
          nodes: [
            {
              title: '快速实现',
              cliId: primary.cliId,
              model: primary.model,
              effort: primary.effort,
              role: 'executor',
              prompt: '',
              workspacePolicy: 'isolated_worktree',
              approvalPolicy: 'auto'
            }
          ]
        }
      ]
    },
    {
      templateId: 'builtin_write_review',
      name: '写 + 审双步',
      description: '可写沙箱实现 → 只读独立审阅',
      mode: 'dag_workflow',
      isBuiltin: true,
      createdAt: BUILTIN_CREATED_AT,
      updatedAt: BUILTIN_CREATED_AT,
      stages: [
        {
          edgeTransferMode: 'summary_diff',
          nodes: [
            {
              title: '主代码实现',
              cliId: primary.cliId,
              model: primary.model,
              effort: primary.effort,
              role: 'executor',
              prompt: '',
              workspacePolicy: 'isolated_worktree',
              approvalPolicy: 'auto'
            }
          ]
        },
        {
          edgeTransferMode: 'summary_diff',
          nodes: [
            {
              title: '只读审阅',
              cliId: reviewer.cliId,
              model: reviewer.model,
              effort: reviewer.effort,
              role: 'reviewer',
              prompt: '审查上游改动与边界风险，列出 P0/P1 问题并给出修改建议。',
              workspacePolicy: 'readonly_base',
              approvalPolicy: 'after_run',
              mcpPolicy: 'disabled'
            }
          ]
        }
      ]
    },
    {
      templateId: 'builtin_write_verify_review',
      name: '写 + 校验 + 审阅',
      description: '实现 → 0 Token 命令校验 → 只读审阅',
      mode: 'dag_workflow',
      isBuiltin: true,
      createdAt: BUILTIN_CREATED_AT,
      updatedAt: BUILTIN_CREATED_AT,
      stages: [
        {
          edgeTransferMode: 'summary_diff',
          nodes: [
            {
              title: '主代码实现',
              cliId: primary.cliId,
              model: primary.model,
              effort: primary.effort,
              role: 'executor',
              prompt: '',
              workspacePolicy: 'isolated_worktree',
              approvalPolicy: 'auto'
            }
          ]
        },
        {
          edgeTransferMode: 'inherit_patch',
          nodes: [
            {
              title: '命令校验',
              cliId: 'shell',
              model: null,
              effort: null,
              role: 'executor',
              prompt: 'pnpm test',
              workspacePolicy: 'isolated_worktree',
              approvalPolicy: 'auto'
            }
          ]
        },
        {
          edgeTransferMode: 'summary_diff',
          nodes: [
            {
              title: '只读审阅',
              cliId: reviewer.cliId,
              model: reviewer.model,
              effort: reviewer.effort,
              role: 'reviewer',
              prompt: '结合上游代码改动与命令校验结果进行审阅，确认无回归与风险。',
              workspacePolicy: 'readonly_base',
              approvalPolicy: 'after_run',
              mcpPolicy: 'disabled'
            }
          ]
        }
      ]
    }
  ]
}

export function listCustomTemplateRows(db: DatabaseSync): WorkflowTemplateRecord[] {
  const rows = db
    .prepare(
      `SELECT template_id, name, description, mode, spec_json, is_builtin, created_at, updated_at
       FROM workflow_templates
       WHERE is_builtin = 0
       ORDER BY updated_at DESC, created_at DESC`
    )
    .all() as Record<string, unknown>[]
  const out: WorkflowTemplateRecord[] = []
  for (const row of rows) {
    try {
      const stages = JSON.parse(String(row.spec_json)) as WorkflowTemplateStageSpec[]
      if (!Array.isArray(stages) || stages.length === 0) {
        continue
      }
      out.push({
        templateId: String(row.template_id),
        name: String(row.name),
        description: String(row.description ?? ''),
        mode: (row.mode === 'single_chat' ? 'single_chat' : 'dag_workflow') as WorkflowMode,
        stages,
        isBuiltin: false,
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at)
      })
    } catch {
      // Skip malformed rows gracefully
    }
  }
  return out
}

export function upsertCustomTemplateRow(
  db: DatabaseSync,
  record: WorkflowTemplateRecord
): WorkflowTemplateRecord {
  db.prepare(
    `INSERT INTO workflow_templates
     (template_id, name, description, mode, spec_json, is_builtin, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?)
     ON CONFLICT(template_id) DO UPDATE SET
       name = excluded.name,
       description = excluded.description,
       mode = excluded.mode,
       spec_json = excluded.spec_json,
       updated_at = excluded.updated_at`
  ).run(
    record.templateId,
    record.name,
    record.description,
    record.mode,
    JSON.stringify(record.stages),
    record.createdAt,
    record.updatedAt
  )
  return record
}

export function deleteCustomTemplateRow(db: DatabaseSync, templateId: string): boolean {
  const res = db
    .prepare('DELETE FROM workflow_templates WHERE template_id = ? AND is_builtin = 0')
    .run(templateId)
  return Number(res.changes ?? 0) > 0
}
