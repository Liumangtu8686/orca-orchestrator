import type { NodeUsageMetrics } from './workflow-types'

const EXACT_CONTEXT_WINDOWS: Readonly<Record<string, number>> = {
  'gpt-reserve': 272_000,
  'codex-auto-review': 272_000,
  o3: 200_000,
  'o3-mini': 200_000,
  'o4-mini': 200_000
}

const PREFIX_CONTEXT_WINDOWS: readonly (readonly [string, number])[] = [
  ['gpt-6', 272_000],
  ['gpt-5', 272_000],
  ['gpt-4.1', 1_047_576],
  ['gpt-4o', 128_000],
  ['o3-', 200_000],
  ['o4-', 200_000],
  ['claude-sonnet-4', 200_000],
  ['claude-opus-4', 200_000],
  ['claude-haiku-4', 200_000],
  ['claude-3-7', 200_000],
  ['claude-3.7', 200_000],
  ['claude-3-5', 200_000],
  ['claude-3.5', 200_000],
  ['gemini-3', 1_000_000],
  ['gemini-2.5', 1_000_000],
  ['gemini-2.0', 1_000_000],
  ['gemini-1.5', 1_000_000]
]

function normalizeModelSlug(model: string): string {
  const trimmed = model.trim().toLowerCase()
  const slashIdx = trimmed.lastIndexOf('/')
  return slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed
}

/** Resolves known context window limit for a model via exact/prefix match; returns null for unknown models. */
export function resolveModelContextWindow(model: string | null | undefined): number | null {
  if (!model || !model.trim()) {
    return null
  }
  const slug = normalizeModelSlug(model)
  if (!slug || slug === 'auto' || slug === 'default') {
    return null
  }
  const exact = EXACT_CONTEXT_WINDOWS[slug]
  if (exact !== undefined) {
    return exact
  }
  for (const [prefix, limit] of PREFIX_CONTEXT_WINDOWS) {
    if (slug.startsWith(prefix)) {
      return limit
    }
  }
  return null
}

export type ContextWatermarkLevel = 'normal' | 'warning' | 'critical' | 'unknown'

export type ContextWatermarkSummary = {
  usedTokens: number | null
  windowTokens: number | null
  ratio: number | null
  percent: number | null
  level: ContextWatermarkLevel
}

/** Computes context watermark ratio and severity threshold (<75% normal, 75-89% warning, >=90% critical). */
export function computeContextWatermark(
  usage:
    | Pick<NodeUsageMetrics, 'inputTokens' | 'contextUsedTokens' | 'contextWindowTokens'>
    | null
    | undefined,
  model?: string | null
): ContextWatermarkSummary {
  // Distinguish explicit null (context window reset/unknown) from undefined (legacy row without field).
  const hasExplicitContextField =
    usage !== null && usage !== undefined && usage.contextUsedTokens !== undefined
  const usedTokens = hasExplicitContextField
    ? typeof usage.contextUsedTokens === 'number' && usage.contextUsedTokens >= 0
      ? usage.contextUsedTokens
      : null
    : typeof usage?.inputTokens === 'number' && usage.inputTokens >= 0
      ? usage.inputTokens
      : null
  const windowTokens =
    typeof usage?.contextWindowTokens === 'number' && usage.contextWindowTokens > 0
      ? usage.contextWindowTokens
      : resolveModelContextWindow(model)
  if (usedTokens === null || windowTokens === null || windowTokens <= 0) {
    return { usedTokens, windowTokens, ratio: null, percent: null, level: 'unknown' }
  }
  const ratio = usedTokens / windowTokens
  const percent = Math.round(ratio * 100)
  const level: ContextWatermarkLevel =
    ratio >= 0.9 ? 'critical' : ratio >= 0.75 ? 'warning' : 'normal'
  return { usedTokens, windowTokens, ratio, percent, level }
}

/** Formats token counts concisely (e.g. 24500 -> "24.5K", 1000000 -> "1M", 850 -> "850"). */
export function formatCompactTokenCount(tokens: number | null | undefined): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens < 0) {
    return '0'
  }
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000
    return Number.isInteger(m) ? `${m}M` : `${m.toFixed(1).replace(/\.0$/, '')}M`
  }
  if (tokens >= 1000) {
    const k = tokens / 1000
    return k >= 100 ? `${Math.round(k)}K` : `${k.toFixed(1).replace(/\.0$/, '')}K`
  }
  return String(Math.round(tokens))
}
