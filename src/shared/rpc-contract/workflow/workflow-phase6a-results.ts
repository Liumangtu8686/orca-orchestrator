import type {
  WorkflowBlueprint,
  WorkflowBlueprintGroup,
  WorkflowGateDecideResult,
  WorkflowMutationResult,
  WorkflowRunListResult,
  WorkflowRunSnapshot
} from '../../workflow/workflow-types'

export type WorkflowPhase6aRpcResults = {
  'workflow.blueprintGroup.list': { groups: WorkflowBlueprintGroup[] }
  'workflow.blueprintGroup.create': WorkflowMutationResult<{ group: WorkflowBlueprintGroup }>
  'workflow.blueprintGroup.update': WorkflowMutationResult<{ group: WorkflowBlueprintGroup }>
  'workflow.blueprintGroup.delete': WorkflowMutationResult<{ deleted: boolean }>
  'workflow.blueprint.list': { blueprints: WorkflowBlueprint[]; dismissedBuiltinCount: number }
  'workflow.blueprint.get': WorkflowBlueprint | null
  'workflow.blueprint.create': WorkflowMutationResult<{ blueprint: WorkflowBlueprint }>
  'workflow.blueprint.update': WorkflowMutationResult<{ blueprint: WorkflowBlueprint }>
  'workflow.blueprint.delete': WorkflowMutationResult<{ deleted: boolean }>
  'workflow.blueprint.restoreBuiltins': { blueprints: WorkflowBlueprint[] }
  'workflow.blueprint.run': WorkflowMutationResult<{ snapshot: WorkflowRunSnapshot }>
  'workflow.blueprint.listRuns': WorkflowRunListResult
  'workflow.gate.decide': WorkflowMutationResult<WorkflowGateDecideResult>
  'workflow.run.setPinned': WorkflowMutationResult<{ pinned: boolean }>
}
