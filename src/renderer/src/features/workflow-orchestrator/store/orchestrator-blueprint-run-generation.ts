const generationByBlueprintId = new Map<string, number>()

export function nextBlueprintRunsGeneration(blueprintId: string): number {
  const next = (generationByBlueprintId.get(blueprintId) ?? 0) + 1
  generationByBlueprintId.set(blueprintId, next)
  return next
}

export function blueprintRunsGeneration(blueprintId: string): number {
  return generationByBlueprintId.get(blueprintId) ?? 0
}

export function invalidateBlueprintRuns(blueprintId: string): void {
  generationByBlueprintId.set(blueprintId, (generationByBlueprintId.get(blueprintId) ?? 0) + 1)
}
