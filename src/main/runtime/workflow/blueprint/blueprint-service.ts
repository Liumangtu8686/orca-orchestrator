import {
  BlueprintDefinitionSchema,
  BlueprintNodeSchema
} from '#shared/workflow/workflow-blueprint-validation'
import type {
  BlueprintNode,
  WorkflowBlueprint,
  WorkflowBlueprintDefinition,
  WorkflowBlueprintGroup,
  WorkflowBlueprintRunParams,
  WorkflowGateDecideParams
} from '#shared/workflow/workflow-phase6a-types'
import type { WorkflowMutationResult, WorkflowRunSnapshot } from '#shared/workflow/workflow-types'
import { generateLowercaseId } from '#shared/workflow/workflow-validation'
import type { WorkflowEngine } from '../engine/workflow-engine'
import { failMutation } from '../engine/workflow-interventions'
import { executeIdempotentMutation } from '../engine/workflow-mutation-receipt'
import { decideBlueprintGate } from './blueprint-gate'
import { instantiateBlueprintRun } from './blueprint-instantiation'

export class WorkflowBlueprintService {
  constructor(
    private readonly engine: WorkflowEngine,
    private readonly readSnapshot: (runId: string) => WorkflowRunSnapshot | null
  ) {}

  listGroups() {
    return { groups: this.engine.db.blueprints.listGroups() }
  }
  listBlueprints(params: { groupId?: string } = {}) {
    return { blueprints: this.engine.db.blueprints.listBlueprints(params.groupId) }
  }
  getBlueprint(blueprintId: string) {
    return this.engine.db.blueprints.getBlueprint(blueprintId)
  }

  createGroup(params: {
    name: string
    description?: string
    sortOrder?: number
  }): WorkflowMutationResult<{ group: WorkflowBlueprintGroup }> {
    if (!params.name.trim() || params.name.length > 120) {
      return failMutation('SCHEMA_VALIDATION_FAILED', 'Invalid group name')
    }
    const now = new Date().toISOString()
    const group: WorkflowBlueprintGroup = {
      groupId: generateLowercaseId('group'),
      name: params.name.trim(),
      description: params.description ?? '',
      sortOrder: params.sortOrder ?? 0,
      isBuiltin: false,
      createdAt: now,
      updatedAt: now
    }
    this.engine.db.blueprints.putGroup(group)
    return { ok: true, data: { group } }
  }

  updateGroup(params: {
    groupId: string
    name?: string
    description?: string
    sortOrder?: number
  }): WorkflowMutationResult<{ group: WorkflowBlueprintGroup }> {
    const old = this.engine.db.blueprints.getGroup(params.groupId)
    if (!old) {
      return failMutation('SCHEMA_VALIDATION_FAILED', 'Group not found')
    }
    if (params.name !== undefined && (!params.name.trim() || params.name.length > 120)) {
      return failMutation('SCHEMA_VALIDATION_FAILED', 'Invalid group name')
    }
    const group = { ...old, ...params, updatedAt: new Date().toISOString() }
    this.engine.db.blueprints.putGroup(group)
    return { ok: true, data: { group } }
  }

  deleteGroup(groupId: string): WorkflowMutationResult<{ deleted: boolean }> {
    if (this.engine.db.blueprints.listBlueprints(groupId).length) {
      return failMutation(
        'INVALID_STATE_TRANSITION',
        'Move or delete blueprints before deleting their group'
      )
    }
    return { ok: true, data: { deleted: this.engine.db.blueprints.deleteGroup(groupId) } }
  }

  createBlueprint(
    params: WorkflowBlueprintDefinition
  ): WorkflowMutationResult<{ blueprint: WorkflowBlueprint }> {
    const parsed = BlueprintDefinitionSchema.safeParse(params)
    if (!parsed.success) {
      return failMutation('SCHEMA_VALIDATION_FAILED', parsed.error.message)
    }
    if (!this.engine.db.blueprints.getGroup(params.groupId)) {
      return failMutation('SCHEMA_VALIDATION_FAILED', 'Group not found')
    }
    const now = new Date().toISOString()
    const blueprint: WorkflowBlueprint = {
      ...parsed.data,
      blueprintId: generateLowercaseId('blueprint'),
      revision: 1,
      isBuiltin: false,
      createdAt: now,
      updatedAt: now
    }
    this.engine.db.blueprints.putBlueprint(blueprint)
    return { ok: true, data: { blueprint } }
  }

  updateBlueprint(params: {
    blueprintId: string
    definition?: WorkflowBlueprintDefinition
    node?: BlueprintNode
    expectedRevision: number
  }): WorkflowMutationResult<{ blueprint: WorkflowBlueprint }> {
    const old = this.getBlueprint(params.blueprintId)
    if (!old) {
      return failMutation('SCHEMA_VALIDATION_FAILED', 'Blueprint not found')
    }
    if (old.revision !== params.expectedRevision) {
      return failMutation('REVISION_CONFLICT', 'Blueprint changed; reload before saving')
    }
    if (Boolean(params.definition) === Boolean(params.node)) {
      return failMutation('SCHEMA_VALIDATION_FAILED', 'Provide exactly one definition or node')
    }
    const { groupId, name, description, sortOrder, inputs, stages } = old
    let definition = params.definition ?? { groupId, name, description, sortOrder, inputs, stages }
    if (params.node) {
      const parsedNode = BlueprintNodeSchema.safeParse(params.node)
      if (!parsedNode.success) {
        return failMutation('SCHEMA_VALIDATION_FAILED', parsedNode.error.message)
      }
      if (
        !stages.some((stage) => stage.nodes.some((node) => node.nodeId === params.node!.nodeId))
      ) {
        return failMutation('NODE_NOT_FOUND', 'Blueprint node not found')
      }
      definition = {
        ...definition,
        stages: stages.map((stage) => ({
          ...stage,
          nodes: stage.nodes.map((node) =>
            node.nodeId === params.node!.nodeId ? parsedNode.data : node
          )
        }))
      }
    }
    const parsed = BlueprintDefinitionSchema.safeParse(definition)
    if (!parsed.success) {
      return failMutation('SCHEMA_VALIDATION_FAILED', parsed.error.message)
    }
    if (!this.engine.db.blueprints.getGroup(parsed.data.groupId)) {
      return failMutation('SCHEMA_VALIDATION_FAILED', 'Group not found')
    }
    const blueprint = {
      ...old,
      ...parsed.data,
      revision: old.revision + 1,
      updatedAt: new Date().toISOString()
    }
    this.engine.db.blueprints.putBlueprint(blueprint)
    return { ok: true, data: { blueprint } }
  }

  deleteBlueprint(blueprintId: string): WorkflowMutationResult<{ deleted: boolean }> {
    return { ok: true, data: { deleted: this.engine.db.blueprints.deleteBlueprint(blueprintId) } }
  }

  runBlueprint(
    params: WorkflowBlueprintRunParams,
    caller = 'local'
  ): Promise<WorkflowMutationResult<{ snapshot: WorkflowRunSnapshot }>> {
    return executeIdempotentMutation(
      this.engine.db,
      caller,
      'workflow.blueprint.run',
      params.idempotencyKey,
      params,
      async () => {
        const blueprint = this.getBlueprint(params.blueprintId)
        if (!blueprint) {
          return failMutation('SCHEMA_VALIDATION_FAILED', 'Blueprint not found')
        }
        let runId: string
        try {
          runId = await instantiateBlueprintRun(this.engine, blueprint, params)
        } catch (error) {
          return failMutation('SCHEMA_VALIDATION_FAILED', String(error))
        }
        await this.engine.pumpScheduler(runId)
        return { ok: true, data: { snapshot: this.readSnapshot(runId)! } }
      }
    )
  }

  decideGate(params: WorkflowGateDecideParams, caller = 'local') {
    return executeIdempotentMutation(
      this.engine.db,
      caller,
      'workflow.gate.decide',
      `${params.runId}:${params.nodeId}:${params.idempotencyKey}`,
      params,
      () => decideBlueprintGate(this.engine, params)
    )
  }

  setPinned(params: {
    runId: string
    pinned: boolean
  }): WorkflowMutationResult<{ pinned: boolean }> {
    if (!this.engine.db.blueprints.setPinned(params.runId, params.pinned)) {
      return failMutation('RUN_NOT_FOUND', 'Run not found')
    }
    const event = this.engine.db.appendEvent(
      params.runId,
      'run.lifecycle',
      { pinned: params.pinned },
      new Date().toISOString()
    )
    this.engine.broadcastEvents([event])
    return { ok: true, data: { pinned: params.pinned } }
  }
}
