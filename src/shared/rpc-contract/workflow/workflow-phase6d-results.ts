import type { WorkflowBlueprintDefinition } from '../../workflow/workflow-phase6a-types'
import type {
  DistillTurn,
  SoloThreadHeaderRecord,
  SoloThreadSnapshot,
  SoloUnifiedThreadListItem
} from '../../workflow/workflow-phase6d-types'
import type { WorkflowMutationResult } from '../../workflow/workflow-types'

export type WorkflowPhase6dRpcResults = {
  'workflow.solo.threads.list': { threads: SoloUnifiedThreadListItem[] }
  'workflow.solo.thread.get': SoloThreadSnapshot | null
  'workflow.solo.session.ensure': WorkflowMutationResult<{
    threadId: string
    sessionId: string
    runtimeFence: number | null
    handoffPrefix: string | null
    segmentSeq: number
    snapshot: SoloThreadSnapshot
  }>
  'workflow.solo.thread.settle': WorkflowMutationResult<{ settled: boolean }>
  'workflow.solo.thread.delete': WorkflowMutationResult<{ deleted: boolean }>
  'workflow.solo.thread.setPinned': WorkflowMutationResult<{
    thread: SoloThreadHeaderRecord
  }>
  'workflow.solo.thread.updateModel': WorkflowMutationResult<{
    thread: SoloThreadHeaderRecord
  }>
  'workflow.solo.distill': WorkflowMutationResult<{
    definition: WorkflowBlueprintDefinition
    turns: DistillTurn[]
  }>
  'workflow.autonomous.resume': WorkflowMutationResult<{ resumed: boolean; stepIndex: number }>
  'workflow.autonomous.retry': WorkflowMutationResult<{ retried: boolean; stepIndex: number }>
}
