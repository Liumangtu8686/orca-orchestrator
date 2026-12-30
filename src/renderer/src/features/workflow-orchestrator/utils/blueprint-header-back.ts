import type { BlueprintCanvasViewMode } from './blueprint-canvas-layout'

type HeaderNode = {
  status: string
  approvalPhase: string | null
}

/** Header back control only while the bottom bar is the approval bar and has no return entry. */
export function showHeaderBackToEdit(
  viewMode: BlueprintCanvasViewMode,
  nodes: readonly HeaderNode[] | null | undefined
): boolean {
  if (viewMode !== 'run_live' || !nodes) {
    return false
  }
  return nodes.some((node) => node.status === 'WaitingApproval' && node.approvalPhase === null)
}
