import {
  WorkflowBlueprintGroupListParams,
  WorkflowBlueprintGroupCreateParams,
  WorkflowBlueprintGroupUpdateParams,
  WorkflowBlueprintGroupDeleteParams,
  WorkflowBlueprintListParams,
  WorkflowBlueprintGetParams,
  WorkflowBlueprintCreateParams,
  WorkflowBlueprintUpdateParams,
  WorkflowBlueprintDeleteParams,
  WorkflowBlueprintRestoreBuiltinsParams,
  WorkflowBlueprintRunParams,
  WorkflowBlueprintListRunsParams,
  WorkflowGateDecideParams,
  WorkflowRunSetPinnedParams
} from '#shared/rpc-contract/workflow/workflow-phase6a-params'
import { defineMethod } from '../../core'

const access = {
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' }
} as const

export const WORKFLOW_PHASE6A_METHODS = [
  defineMethod({
    ...access,
    name: 'workflow.blueprintGroup.list',
    params: WorkflowBlueprintGroupListParams,
    handler: async (_params, { runtime }) =>
      (await runtime.getWorkflowControl()).blueprints.listGroups()
  }),
  defineMethod({
    ...access,
    name: 'workflow.blueprintGroup.create',
    params: WorkflowBlueprintGroupCreateParams,
    handler: async (params, { runtime }) =>
      (await runtime.getWorkflowControl()).blueprints.createGroup(params)
  }),
  defineMethod({
    ...access,
    name: 'workflow.blueprintGroup.update',
    params: WorkflowBlueprintGroupUpdateParams,
    handler: async (params, { runtime }) =>
      (await runtime.getWorkflowControl()).blueprints.updateGroup(params)
  }),
  defineMethod({
    ...access,
    name: 'workflow.blueprintGroup.delete',
    params: WorkflowBlueprintGroupDeleteParams,
    handler: async ({ groupId }, { runtime }) =>
      (await runtime.getWorkflowControl()).blueprints.deleteGroup(groupId)
  }),
  defineMethod({
    ...access,
    name: 'workflow.blueprint.list',
    params: WorkflowBlueprintListParams,
    handler: async (params, { runtime }) =>
      (await runtime.getWorkflowControl()).blueprints.listBlueprintsResolved(params)
  }),
  defineMethod({
    ...access,
    name: 'workflow.blueprint.get',
    params: WorkflowBlueprintGetParams,
    handler: async ({ blueprintId }, { runtime }) =>
      (await runtime.getWorkflowControl()).blueprints.getBlueprintResolved(blueprintId)
  }),
  defineMethod({
    ...access,
    name: 'workflow.blueprint.create',
    params: WorkflowBlueprintCreateParams,
    handler: async (params, { runtime }) =>
      (await runtime.getWorkflowControl()).blueprints.createBlueprint(params)
  }),
  defineMethod({
    ...access,
    name: 'workflow.blueprint.update',
    params: WorkflowBlueprintUpdateParams,
    handler: async (params, { runtime }) =>
      (await runtime.getWorkflowControl()).blueprints.updateBlueprint(params)
  }),
  defineMethod({
    ...access,
    name: 'workflow.blueprint.delete',
    params: WorkflowBlueprintDeleteParams,
    handler: async ({ blueprintId }, { runtime }) =>
      (await runtime.getWorkflowControl()).blueprints.deleteBlueprint(blueprintId)
  }),
  defineMethod({
    ...access,
    name: 'workflow.blueprint.restoreBuiltins',
    params: WorkflowBlueprintRestoreBuiltinsParams,
    handler: async (_params, { runtime }) =>
      (await runtime.getWorkflowControl()).blueprints.restoreBuiltinBlueprints()
  }),
  defineMethod({
    ...access,
    name: 'workflow.blueprint.run',
    params: WorkflowBlueprintRunParams,
    handler: async (params, ctx) =>
      (await ctx.runtime.getWorkflowControl()).blueprints.runBlueprint(
        params,
        ctx.caller?.kind ?? 'local'
      )
  }),
  defineMethod({
    ...access,
    name: 'workflow.blueprint.listRuns',
    params: WorkflowBlueprintListRunsParams,
    handler: async (params, { runtime }) =>
      (await runtime.getWorkflowControl()).listRuns({ ...params, scope: 'blueprint' })
  }),
  defineMethod({
    ...access,
    name: 'workflow.gate.decide',
    params: WorkflowGateDecideParams,
    handler: async (params, ctx) =>
      (await ctx.runtime.getWorkflowControl()).blueprints.decideGate(
        params,
        ctx.caller?.kind ?? 'local'
      )
  }),
  defineMethod({
    ...access,
    name: 'workflow.run.setPinned',
    params: WorkflowRunSetPinnedParams,
    handler: async (params, { runtime }) =>
      (await runtime.getWorkflowControl()).blueprints.setPinned(params)
  })
] as const
