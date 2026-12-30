/** Ids removed locally before the main-process delete returns. Stale list refreshes must not put them back. */

const blueprintIds = new Set<string>()
const runIds = new Set<string>()
const soloThreadIds = new Set<string>()

export function holdBlueprintDelete(blueprintId: string): void {
  blueprintIds.add(blueprintId)
}

export function releaseBlueprintDelete(blueprintId: string): void {
  blueprintIds.delete(blueprintId)
}

export function holdRunDelete(runId: string): void {
  runIds.add(runId)
}

export function releaseRunDelete(runId: string): void {
  runIds.delete(runId)
}

export function holdSoloThreadDelete(threadId: string): void {
  soloThreadIds.add(threadId)
}

export function releaseSoloThreadDelete(threadId: string): void {
  soloThreadIds.delete(threadId)
}

export function omitPendingBlueprintDeletes<T extends { blueprintId: string }>(
  items: readonly T[]
): T[] {
  if (blueprintIds.size === 0) {
    return items as T[]
  }
  return items.filter((item) => !blueprintIds.has(item.blueprintId))
}

export function omitPendingRunDeletes<T extends { runId: string }>(items: readonly T[]): T[] {
  if (runIds.size === 0) {
    return items as T[]
  }
  return items.filter((item) => !runIds.has(item.runId))
}

export function omitPendingSoloDeletes<T extends { threadId: string | null }>(
  items: readonly T[]
): T[] {
  if (soloThreadIds.size === 0) {
    return items as T[]
  }
  return items.filter((item) => !item.threadId || !soloThreadIds.has(item.threadId))
}

export function resetOptimisticDeletes(): void {
  blueprintIds.clear()
  runIds.clear()
  soloThreadIds.clear()
}
