/** Live node clocks and stdout folding for reject-and-rerun rounds. */

export function isLiveAttemptStatus(status: string | null | undefined): boolean {
  return status === 'Running' || status === 'WaitingApproval'
}

export function liveRoundLabel(
  attemptSeq: number,
  status: string | null | undefined
): string | null {
  if (attemptSeq <= 1) {
    return null
  }
  if (status === 'Running') {
    return `第 ${attemptSeq} 轮运行中`
  }
  if (status === 'WaitingApproval') {
    return `第 ${attemptSeq} 轮待复核`
  }
  return null
}

/** While the current attempt is in progress, ignore the previous round's frozen duration. */
export function resolveAttemptDurationMs(args: {
  status: string | null | undefined
  attemptStartedAt: string | null | undefined
  usageDurationMs: number
  previousDurationMs: number
  nowMs: number
}): number {
  if (isLiveAttemptStatus(args.status)) {
    if (args.attemptStartedAt) {
      const start = Date.parse(args.attemptStartedAt)
      if (Number.isFinite(start)) {
        return Math.max(0, args.nowMs - start)
      }
    }
    return Math.max(0, args.usageDurationMs)
  }
  if (args.usageDurationMs > 0) {
    return args.usageDurationMs
  }
  return Math.max(0, args.previousDurationMs)
}

/**
 * Joins CLI stdout chunks. A later chunk that extends the text so far replaces it
 * (cumulative snapshots). Anything else is a new delta and is appended.
 */
export function foldLiveStreamText(chunks: readonly string[]): string {
  let acc = ''
  for (const chunk of chunks) {
    if (!chunk) {
      continue
    }
    if (!acc || chunk.startsWith(acc)) {
      acc = chunk
      continue
    }
    if (acc.startsWith(chunk)) {
      continue
    }
    acc += chunk
  }
  return acc
}

export function chunksForAttempt(
  lines: readonly { chunk: string; attemptSeq?: number }[],
  attemptSeq: number
): string[] {
  const chunks: string[] = []
  for (const line of lines) {
    const owned = line.attemptSeq === undefined ? attemptSeq <= 1 : line.attemptSeq === attemptSeq
    if (owned && line.chunk) {
      chunks.push(line.chunk)
    }
  }
  return chunks
}

/** An empty detail attempt list must not hide the fresher snapshot the card already shows. */
export function preferAttemptList<T extends { attemptSeq: number }>(
  detailAttempts: readonly T[],
  snapshotAttempts: readonly T[]
): readonly T[] {
  if (detailAttempts.length === 0) {
    return snapshotAttempts
  }
  if (snapshotAttempts.length === 0) {
    return detailAttempts
  }
  const detailSeq = detailAttempts.at(-1)?.attemptSeq ?? 0
  const snapshotSeq = snapshotAttempts.at(-1)?.attemptSeq ?? 0
  if (snapshotSeq > detailSeq) {
    return snapshotAttempts
  }
  if (snapshotSeq === detailSeq && snapshotAttempts.length >= detailAttempts.length) {
    return snapshotAttempts
  }
  return detailAttempts
}

export function firstNonBlank(...parts: readonly (string | null | undefined)[]): string {
  for (const part of parts) {
    const text = part?.trim()
    if (text) {
      return text
    }
  }
  return ''
}
