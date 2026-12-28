import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

function summarizeProviderLimit(limits: ProviderRateLimits | null | undefined): string | null {
  if (!limits || limits.status !== 'ok') {
    return null
  }
  const parts: string[] = []
  if (limits.session && typeof limits.session.usedPercent === 'number') {
    const rem = Math.max(0, Math.round(100 - limits.session.usedPercent))
    parts.push(`5h剩余${rem}%`)
  }
  if (limits.weekly && typeof limits.weekly.usedPercent === 'number') {
    const rem = Math.max(0, Math.round(100 - limits.weekly.usedPercent))
    parts.push(`7d剩余${rem}%`)
  }
  if (parts.length === 0 && limits.buckets && limits.buckets.length > 0) {
    const worstUsed = Math.max(...limits.buckets.map((b) => b.usedPercent))
    const rem = Math.max(0, Math.round(100 - worstUsed))
    parts.push(`剩余${rem}%`)
  }
  return parts.length > 0 ? parts.join(', ') : null
}

/** Reads Orca's live cached quota state (if present in desktop renderer) for Planner quota awareness. */
export async function readCliQuotaHints(): Promise<Record<string, string>> {
  try {
    const api = (
      window as unknown as {
        api?: { rateLimits?: { get?: () => Promise<RateLimitState> } }
      }
    ).api
    if (!api?.rateLimits?.get) {
      return {}
    }
    const state = await api.rateLimits.get()
    if (!state) {
      return {}
    }
    const hints: Record<string, string> = {}
    const codex = summarizeProviderLimit(state.codex)
    if (codex) {
      hints.codex = codex
    }
    const agy = summarizeProviderLimit(state.antigravity)
    if (agy) {
      hints.agy = agy
    }
    const claude = summarizeProviderLimit(state.claude)
    if (claude) {
      hints.claude = claude
    }
    const gemini = summarizeProviderLimit(state.gemini)
    if (gemini) {
      hints.gemini = gemini
    }
    return hints
  } catch {
    return {}
  }
}
