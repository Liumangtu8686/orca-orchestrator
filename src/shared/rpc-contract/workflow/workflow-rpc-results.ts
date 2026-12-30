import type { WorkflowPhase6aRpcResults } from './workflow-phase6a-results'
import type { WorkflowPhase6dRpcResults } from './workflow-phase6d-results'
import type {
  RunBoardEntry,
  WorkflowApplyResultData,
  WorkflowChatCompactResult,
  WorkflowCliListResult,
  WorkflowDraftPlanResult,
  WorkflowInjectionRecord,
  WorkflowMutationResult,
  WorkflowNodeDetailResult,
  WorkflowNodeSpec,
  WorkflowPlannerPrefsResult,
  WorkflowRunBoardResult,
  WorkflowRunListResult,
  WorkflowRunSnapshot,
  WorkflowSkillListResult,
  WorkflowTemplateListResult,
  WorkflowTemplateRecord
} from '../../workflow/workflow-types'

export type WorkflowRpcResults = WorkflowPhase6aRpcResults &
  WorkflowPhase6dRpcResults & {
    'workflow.run.create': WorkflowMutationResult<{ snapshot: WorkflowRunSnapshot }>
    'workflow.run.start': WorkflowMutationResult<{ state: string }>
    'workflow.run.readSnapshot': WorkflowRunSnapshot | null
    'workflow.run.list': WorkflowRunListResult
    'workflow.run.delete': WorkflowMutationResult<{ deletedRunIds: string[] }>
    'workflow.run.cancel': WorkflowMutationResult<{ cancelledNodes: string[] }>
    'workflow.run.applyResult': WorkflowMutationResult<WorkflowApplyResultData>
    'workflow.run.getBoard': WorkflowRunBoardResult | null
    'workflow.run.appendBoardEntry': WorkflowMutationResult<{
      entry: RunBoardEntry
      boardPath: string
    }>
    'workflow.run.updateBoardEntry': WorkflowMutationResult<{
      entry?: RunBoardEntry
      deleted?: boolean
    }>
    'workflow.cli.list': WorkflowCliListResult
    'workflow.node.readDetail': WorkflowNodeDetailResult | null
    'workflow.node.approve': WorkflowMutationResult<{ approvedPhase: string }>
    'workflow.node.pause': WorkflowMutationResult<{ paused: boolean }>
    'workflow.node.resume': WorkflowMutationResult<{ queued: boolean }>
    'workflow.node.forceExecute': WorkflowMutationResult<{ forced: boolean }>
    'workflow.node.skip': WorkflowMutationResult<{ skippedNodes: string[] }>
    'workflow.node.retry': WorkflowMutationResult<{
      cleanedOldSandbox: boolean
      queuedCleanupId: string | null
    }>
    'workflow.node.updateConfig': WorkflowMutationResult<{
      nodeSpec: WorkflowNodeSpec
      effortAdjusted: boolean
    }>
    'workflow.node.injectPrompt': WorkflowMutationResult<{ injection: WorkflowInjectionRecord }>
    'workflow.chat.sendMessage': WorkflowMutationResult<{ injection: WorkflowInjectionRecord }>
    'workflow.chat.compactContext': WorkflowMutationResult<WorkflowChatCompactResult>
    'workflow.template.list': WorkflowTemplateListResult
    'workflow.template.save': WorkflowMutationResult<{ template: WorkflowTemplateRecord }>
    'workflow.template.delete': WorkflowMutationResult<{ deleted: boolean }>
    'workflow.plan.generate': WorkflowMutationResult<WorkflowDraftPlanResult>
    'workflow.plan.cancel': { ok: true; cancelled: boolean }
    'workflow.prefs.getPlannerModel': WorkflowPlannerPrefsResult
    'workflow.prefs.setPlannerModel': WorkflowMutationResult<WorkflowPlannerPrefsResult>
    'workflow.skills.list': WorkflowSkillListResult
    'workflow.autonomous.reply': WorkflowMutationResult<{ resumed: boolean; stepIndex: number }>
    'workflow.autonomous.saveAsTemplate': WorkflowMutationResult<{
      template: WorkflowTemplateRecord
    }>
  }
