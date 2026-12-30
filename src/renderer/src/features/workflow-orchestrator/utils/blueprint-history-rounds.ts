export type HistoryRoundView = {
  key: string
  index: number
  reason: string | null
  routeLabel: string | null
  summary: string | null
  durationMs: number | null
}

type PriorAttempt = {
  attemptSeq: number
  durationMs: number
  summary: string
  createdAt: string
}

type RejectRecord = {
  loopIndex: number
  fromNodeId: string
  toNodeId: string
  reason: string
  createdAt: string
}

export function mergeHistoryRounds(
  priorAttempts: readonly PriorAttempt[],
  rejects: readonly RejectRecord[],
  titleOf: (nodeId: string) => string
): HistoryRoundView[] {
  const byIndex = new Map<number, HistoryRoundView>()
  const ensure = (index: number): HistoryRoundView => {
    const existing = byIndex.get(index)
    if (existing) {
      return existing
    }
    const created: HistoryRoundView = {
      key: `round-${index}`,
      index,
      reason: null,
      routeLabel: null,
      summary: null,
      durationMs: null
    }
    byIndex.set(index, created)
    return created
  }
  for (const attempt of priorAttempts) {
    const round = ensure(attempt.attemptSeq)
    if (attempt.summary.trim()) {
      round.summary = attempt.summary
    }
    round.durationMs = attempt.durationMs
  }
  for (const item of rejects) {
    const round = ensure(item.loopIndex)
    round.reason = item.reason
    round.routeLabel = `${titleOf(item.fromNodeId)} → ${titleOf(item.toNodeId)}`
  }
  return [...byIndex.values()].sort((left, right) => left.index - right.index)
}
