import type { MouseEvent } from 'react'

type RejectEndpoints = { fromNodeId: string; toNodeId: string }

export function onBlankCanvasClick(event: MouseEvent<HTMLElement>, dismiss?: () => void): void {
  if (event.target === event.currentTarget) {
    dismiss?.()
  }
}

export function collectTriggeredRejectIds(
  rejectHistory: readonly RejectEndpoints[],
  activeReject: RejectEndpoints | null,
  enabled: boolean
): { dropIds: Set<string>; targetIds: Set<string> } {
  const dropIds = new Set<string>()
  const targetIds = new Set<string>()
  if (!enabled) {
    return { dropIds, targetIds }
  }
  for (const item of rejectHistory) {
    dropIds.add(item.fromNodeId)
    targetIds.add(item.toNodeId)
  }
  if (activeReject) {
    dropIds.add(activeReject.fromNodeId)
    targetIds.add(activeReject.toNodeId)
  }
  return { dropIds, targetIds }
}
