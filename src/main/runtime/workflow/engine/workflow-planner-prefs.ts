import { normalizeEffortForModel } from '../../../../shared/workflow/workflow-effort'
import type {
  CliRadarEntry,
  WorkflowCliId,
  WorkflowEffort,
  WorkflowMutationResult,
  WorkflowPlannerModelPref,
  WorkflowPlannerPrefsResult
} from '../../../../shared/workflow/workflow-types'
import type { WorkflowDb } from '../db/workflow-db'
import { failMutation } from './workflow-interventions'

const PLANNER_PREF_META_KEY = 'planner_model_pref_v1'
export const PLANNER_CLI_FALLBACK_ORDER: WorkflowCliId[] = [
  'codex',
  'kiro',
  'agy',
  'grok',
  'cursor'
]

function isValidPlannerCliId(value: unknown): value is WorkflowCliId {
  return (
    value === 'codex' ||
    value === 'kiro' ||
    value === 'agy' ||
    value === 'grok' ||
    value === 'cursor' ||
    value === 'claude' ||
    value === 'gemini'
  )
}

function isValidEffort(value: unknown): value is WorkflowEffort {
  return (
    value === null ||
    value === 'low' ||
    value === 'medium' ||
    value === 'high' ||
    value === 'xhigh' ||
    value === 'max'
  )
}

export function readStoredPlannerPref(db: WorkflowDb): WorkflowPlannerModelPref | null {
  const raw = db.getMeta(PLANNER_PREF_META_KEY)
  if (!raw) {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as Partial<WorkflowPlannerModelPref>
    if (!isValidPlannerCliId(parsed.cliId)) {
      return null
    }
    const model =
      typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : null
    const effort: WorkflowEffort = isValidEffort(parsed.effort) ? parsed.effort : null
    return { cliId: parsed.cliId, model, effort }
  } catch {
    return null
  }
}

export function resolveEffectivePlannerModel(
  clis: readonly CliRadarEntry[],
  preferred: Partial<WorkflowPlannerModelPref> | null | undefined
): { effective: WorkflowPlannerModelPref | null; fallbackUsed: boolean } {
  const onlineAi = clis.filter(
    (c) => c.adapterRegistered && c.online && c.id !== 'shell' && c.id !== 'custom'
  )
  if (onlineAi.length === 0) {
    return { effective: null, fallbackUsed: Boolean(preferred?.cliId) }
  }

  const prefCli =
    preferred?.cliId && isValidPlannerCliId(preferred.cliId)
      ? onlineAi.find((c) => c.id === preferred.cliId)
      : undefined

  if (prefCli) {
    const reqModel = preferred?.model?.trim() || null
    const modelValid =
      reqModel !== null &&
      (prefCli.availableModels.length === 0 ||
        prefCli.availableModels.some((m) => m.id === reqModel))
    const model = modelValid
      ? reqModel
      : (prefCli.defaultModel ?? prefCli.availableModels[0]?.id ?? null)
    const fallbackEffort: WorkflowEffort = prefCli.id === 'codex' ? 'medium' : null
    const rawEffort = preferred?.effort !== undefined ? preferred.effort : fallbackEffort
    const effort = normalizeEffortForModel(prefCli, model, rawEffort)
    return {
      effective: { cliId: prefCli.id as WorkflowCliId, model, effort },
      fallbackUsed: false
    }
  }

  let fallbackCli: CliRadarEntry | undefined
  for (const id of PLANNER_CLI_FALLBACK_ORDER) {
    fallbackCli = onlineAi.find((c) => c.id === id)
    if (fallbackCli) {
      break
    }
  }
  fallbackCli = fallbackCli ?? onlineAi[0]
  const model = fallbackCli.defaultModel ?? fallbackCli.availableModels[0]?.id ?? null
  const defaultEffort: WorkflowEffort = fallbackCli.id === 'codex' ? 'medium' : null
  const effort = normalizeEffortForModel(fallbackCli, model, defaultEffort)
  return {
    effective: { cliId: fallbackCli.id as WorkflowCliId, model, effort },
    fallbackUsed: Boolean(preferred?.cliId)
  }
}

export function getPlannerModelPrefs(
  db: WorkflowDb,
  clis: readonly CliRadarEntry[]
): WorkflowPlannerPrefsResult {
  const pref = readStoredPlannerPref(db)
  const { effective, fallbackUsed } = resolveEffectivePlannerModel(clis, pref)
  return { pref, effective, fallbackUsed }
}

export function setPlannerModelPref(
  db: WorkflowDb,
  clis: readonly CliRadarEntry[],
  input: WorkflowPlannerModelPref
): WorkflowMutationResult<WorkflowPlannerPrefsResult> {
  if (!isValidPlannerCliId(input.cliId)) {
    return failMutation('SCHEMA_VALIDATION_FAILED', `CLI "${input.cliId}" 不支持作为规划主模型`)
  }
  const matched = clis.find((c) => c.id === input.cliId)
  if (matched && !matched.adapterRegistered) {
    return failMutation('CLI_UNAVAILABLE', `CLI "${input.cliId}" 未注册执行适配器`)
  }
  const reqModel = input.model?.trim() || null
  if (
    matched &&
    reqModel !== null &&
    matched.availableModels.length > 0 &&
    !matched.availableModels.some((m) => m.id === reqModel)
  ) {
    return failMutation(
      'SCHEMA_VALIDATION_FAILED',
      `模型 "${reqModel}" 不在 CLI "${input.cliId}" 的可用列表中`
    )
  }
  const resolvedModel = reqModel ?? matched?.defaultModel ?? matched?.availableModels[0]?.id ?? null
  const resolvedEffort = matched
    ? normalizeEffortForModel(matched, resolvedModel, input.effort)
    : input.effort
  const saved: WorkflowPlannerModelPref = {
    cliId: input.cliId,
    model: resolvedModel,
    effort: resolvedEffort
  }
  db.setMeta(PLANNER_PREF_META_KEY, JSON.stringify(saved))
  const { effective, fallbackUsed } = resolveEffectivePlannerModel(clis, saved)
  return {
    ok: true,
    data: {
      pref: saved,
      effective,
      fallbackUsed
    }
  }
}
