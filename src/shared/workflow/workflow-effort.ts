import type { CliRadarEntry, WorkflowEffort } from './workflow-types'

export type CliEffortCatalogLike = Pick<
  CliRadarEntry,
  'id' | 'availableModels' | 'defaultModel' | 'supportedEfforts' | 'effortSupport'
>

/** Resolves model-level supported effort levels, keeping Kiro `auto` and `effortSupport === 'none'` empty. */
export function resolveModelSupportedEfforts(
  entry: CliEffortCatalogLike,
  modelId: string | null
): Exclude<WorkflowEffort, null>[] {
  if (entry.effortSupport === 'none') {
    return []
  }
  const effectiveModelId = modelId ?? entry.defaultModel
  if (entry.id === 'kiro' && effectiveModelId === 'auto') {
    return []
  }
  const desc = effectiveModelId
    ? entry.availableModels.find((m) => m.id === effectiveModelId)
    : undefined
  return desc?.supportedEfforts ?? entry.supportedEfforts
}

/** Auto-converges an incompatible effort against model-level `supportedEfforts`. */
export function normalizeEffortForModel(
  entry: CliEffortCatalogLike,
  modelId: string | null,
  preferred: WorkflowEffort
): WorkflowEffort {
  if (preferred === null) {
    return null
  }
  const allowed = resolveModelSupportedEfforts(entry, modelId)
  if (allowed.length === 0) {
    return null
  }
  if (allowed.includes(preferred)) {
    return preferred
  }
  const effectiveModelId = modelId ?? entry.defaultModel
  const desc = effectiveModelId
    ? entry.availableModels.find((m) => m.id === effectiveModelId)
    : undefined
  return desc?.defaultEffort && allowed.includes(desc.defaultEffort) ? desc.defaultEffort : null
}
