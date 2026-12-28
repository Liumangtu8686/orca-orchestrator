import type { WorkflowApplyResultData } from '../../../../../shared/workflow/workflow-types'

export type ApplyPreviewData = Extract<WorkflowApplyResultData, { mode: 'preview' }>

export type ApplyModalUiState = {
  previewReady: boolean
  hasChanges: boolean
  canApplyWorkingTree: boolean
  canCreateBranch: boolean
  conflictBlocked: boolean
}

export function computeApplyModalUiState(input: {
  selectedNodeId: string
  previewNodeId: string | null
  preview: ApplyPreviewData | null
  loadingPreview: boolean
  submitting: 'working_tree' | 'branch' | null
  branchName: string
}): ApplyModalUiState {
  const previewReady =
    !input.loadingPreview &&
    input.preview !== null &&
    input.previewNodeId !== null &&
    input.previewNodeId === input.selectedNodeId

  const hasChanges =
    previewReady && (input.preview!.changedFiles.length > 0 || input.preview!.patchBytes > 0)

  const conflictBlocked = previewReady && hasChanges && !input.preview!.canApplyCleanly

  return {
    previewReady,
    hasChanges,
    canApplyWorkingTree:
      previewReady && hasChanges && input.preview!.canApplyCleanly && input.submitting === null,
    canCreateBranch:
      previewReady && hasChanges && input.branchName.trim().length > 0 && input.submitting === null,
    conflictBlocked
  }
}
