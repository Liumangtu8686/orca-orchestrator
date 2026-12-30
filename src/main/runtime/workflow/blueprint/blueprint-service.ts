import {
  BlueprintDefinitionSchema,
  BlueprintNodeSchema
} from '#shared/workflow/workflow-blueprint-validation'
import { friendlyCliToolName } from '#shared/workflow/workflow-error-copy'
import {
  UNGROUPED_BLUEPRINT_GROUP_ID,
  type BlueprintNode,
  type WorkflowBlueprint,
  type WorkflowBlueprintDefinition,
  type WorkflowBlueprintGroup,
  type WorkflowBlueprintRunParams,
  type WorkflowGateDecideParams
} from '#shared/workflow/workflow-phase6a-types'
import type {
  CliRadarEntry,
  WorkflowMutationResult,
  WorkflowRunSnapshot
} from '#shared/workflow/workflow-types'
import { generateLowercaseId } from '#shared/workflow/workflow-validation'
import type { CliRadarService } from '../adapters/cli-radar-service'
import type { WorkflowEngine } from '../engine/workflow-engine'
import { failMutation } from '../engine/workflow-interventions'
import { executeIdempotentMutation } from '../engine/workflow-mutation-receipt'
import { adaptBuiltinBlueprintClis } from './blueprint-builtins'
import { decideBlueprintGate } from './blueprint-gate'
import { instantiateBlueprintRun } from './blueprint-instantiation'
import { BLUEPRINT_DELETE_BUSY_MESSAGE, removeBlueprint } from './blueprint-removal'
import { openNextSessionTurn, resumeSessionInput } from '../session/session-lifecycle'
import { deriveSessionPhase, primaryInstruction } from '#shared/workflow/session-model'

export class WorkflowBlueprintService {
  constructor(
    private readonly engine: WorkflowEngine,
    private readonly readSnapshot: (runId: string) => WorkflowRunSnapshot | null,
    private readonly radar?: CliRadarService
  ) {}

  private validateRunnableBlueprintClis(
    blueprint: WorkflowBlueprint,
    clis: readonly CliRadarEntry[]
  ): ReturnType<typeof failMutation> | null {
    if (clis.length === 0) {
      return null
    }
    const cliById = new Map(clis.map((c) => [c.id, c]))
    for (const stage of blueprint.stages) {
      for (const node of stage.nodes) {
        if (node.nodeKind !== 'ai' || node.cliId === 'custom') {
          continue
        }
        const entry = cliById.get(node.cliId)
        if (entry && !entry.installed) {
          return failMutation(
            'CLI_UNAVAILABLE',
            `节点「${node.title}」所选的 ${friendlyCliToolName(node.cliId)} 工具在本机未安装，请点击该节点切换为已安装的执行器后重试。`
          )
        }
        if (node.readonly && entry && !entry.capabilities.readonlySupported) {
          return failMutation(
            'READONLY_UNSUPPORTED',
            `节点「${node.title}」开启了只读审阅模式，但 ${friendlyCliToolName(node.cliId)} 暂不支持只读模式，请关闭只读模式或切换执行器后重试。`
          )
        }
      }
    }
    return null
  }

  listGroups() {
    return { groups: this.engine.db.blueprints.listGroups() }
  }
  listBlueprints(params: { groupId?: string } = {}) {
    const cachedClis = this.radar?.getCachedClis() ?? []
    const raw = this.engine.db.blueprints.listBlueprints(params.groupId)
    return {
      blueprints:
        cachedClis.length > 0 ? raw.map((bp) => adaptBuiltinBlueprintClis(bp, cachedClis)) : raw,
      dismissedBuiltinCount: this.engine.db.blueprints.dismissedBuiltinCount()
    }
  }
  async listBlueprintsResolved(params: { groupId?: string } = {}) {
    const clis = this.radar ? (await this.radar.listClis(false)).clis : []
    const raw = this.engine.db.blueprints.listBlueprints(params.groupId)
    return {
      blueprints: clis.length > 0 ? raw.map((bp) => adaptBuiltinBlueprintClis(bp, clis)) : raw,
      dismissedBuiltinCount: this.engine.db.blueprints.dismissedBuiltinCount()
    }
  }
  getBlueprint(blueprintId: string) {
    const bp = this.engine.db.blueprints.getBlueprint(blueprintId)
    if (!bp) {
      return null
    }
    const cachedClis = this.radar?.getCachedClis() ?? []
    return cachedClis.length > 0 ? adaptBuiltinBlueprintClis(bp, cachedClis) : bp
  }
  async getBlueprintResolved(blueprintId: string) {
    const bp = this.engine.db.blueprints.getBlueprint(blueprintId)
    if (!bp) {
      return null
    }
    const clis = this.radar ? (await this.radar.listClis(false)).clis : []
    return clis.length > 0 ? adaptBuiltinBlueprintClis(bp, clis) : bp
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
    const rows = this.engine.db.blueprints.listBlueprintRows(groupId)
    const dismissed = this.engine.db.blueprints.dismissedBuiltinIds()
    const hidden = rows.filter((row) => row.isBuiltin && dismissed.has(row.blueprintId))
    const visibleIds = rows
      .filter((row) => !hidden.some((item) => item.blueprintId === row.blueprintId))
      .map((row) => row.blueprintId)
    if (this.groupHasRunningSession(visibleIds)) {
      return failMutation('INVALID_STATE_TRANSITION', BLUEPRINT_DELETE_BUSY_MESSAGE, true)
    }
    if (visibleIds.length > 0) {
      return failMutation(
        'INVALID_STATE_TRANSITION',
        'Move or delete blueprints before deleting their group'
      )
    }
    const deleted = this.engine.db.transaction(() => {
      for (const row of hidden) {
        this.engine.db.blueprints.deleteBlueprint(row.blueprintId)
      }
      return this.engine.db.blueprints.deleteGroup(groupId)
    })
    return { ok: true, data: { deleted } }
  }

  private groupHasRunningSession(blueprintIds: readonly string[]): boolean {
    for (const blueprintId of blueprintIds) {
      for (const runId of this.engine.db.blueprints.listRunIdsByBlueprint(blueprintId)) {
        const run = this.engine.db.getRun(runId)
        if (!run) {
          continue
        }
        const waitingGateCount = this.engine.db
          .listNodes(runId)
          .filter((node) => node.status === 'WaitingApproval').length
        if (deriveSessionPhase({ state: run.state, waitingGateCount }) === 'RUNNING') {
          return true
        }
      }
    }
    return false
  }

  private ensureGroupExists(groupId: string): boolean {
    if (this.engine.db.blueprints.getGroup(groupId)) {
      return true
    }
    if (groupId !== UNGROUPED_BLUEPRINT_GROUP_ID) {
      return false
    }
    const now = new Date().toISOString()
    this.engine.db.blueprints.putGroup({
      groupId: UNGROUPED_BLUEPRINT_GROUP_ID,
      name: '未分组',
      description: '',
      sortOrder: 999_999,
      isBuiltin: true,
      createdAt: now,
      updatedAt: now
    })
    return true
  }

  createBlueprint(
    params: WorkflowBlueprintDefinition
  ): WorkflowMutationResult<{ blueprint: WorkflowBlueprint }> {
    const parsed = BlueprintDefinitionSchema.safeParse(params)
    if (!parsed.success) {
      return failMutation('SCHEMA_VALIDATION_FAILED', parsed.error.message)
    }
    if (!this.ensureGroupExists(parsed.data.groupId)) {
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
    const rawOld = this.engine.db.blueprints.getBlueprint(params.blueprintId)
    if (!rawOld) {
      return failMutation('SCHEMA_VALIDATION_FAILED', 'Blueprint not found')
    }
    if (rawOld.revision !== params.expectedRevision) {
      return failMutation('REVISION_CONFLICT', 'Blueprint changed; reload before saving')
    }
    if (Boolean(params.definition) === Boolean(params.node)) {
      return failMutation('SCHEMA_VALIDATION_FAILED', 'Provide exactly one definition or node')
    }
    const cachedClis = this.radar?.getCachedClis() ?? []
    const old =
      params.node && cachedClis.length > 0 ? adaptBuiltinBlueprintClis(rawOld, cachedClis) : rawOld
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
    if (!this.ensureGroupExists(parsed.data.groupId)) {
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

  deleteBlueprint(blueprintId: string): Promise<WorkflowMutationResult<{ deleted: boolean }>> {
    return removeBlueprint(this.engine, blueprintId)
  }

  restoreBuiltinBlueprints(): { blueprints: WorkflowBlueprint[] } {
    this.engine.db.blueprints.clearDismissedBuiltins()
    this.engine.db.blueprints.seed()
    return this.listBlueprints()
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
        const rawBlueprint = this.engine.db.blueprints.getBlueprint(params.blueprintId)
        if (!rawBlueprint) {
          return failMutation('SCHEMA_VALIDATION_FAILED', 'Blueprint not found')
        }
        const needsCliRadar = rawBlueprint.stages.some((stage) =>
          stage.nodes.some((node) => node.nodeKind === 'ai' && node.cliId !== 'custom')
        )
        const clis = needsCliRadar && this.radar ? (await this.radar.listClis(false)).clis : []
        const blueprint =
          clis.length > 0 ? adaptBuiltinBlueprintClis(rawBlueprint, clis) : rawBlueprint
        const cliCheckError = this.validateRunnableBlueprintClis(blueprint, clis)
        if (cliCheckError) {
          return cliCheckError
        }
        if (params.replyToRunId) {
          const resumed = await resumeSessionInput(
            this.engine,
            params.replyToRunId,
            primaryInstruction(params.inputs)
          )
          if (!resumed.ok) {
            return resumed
          }
          return { ok: true, data: { snapshot: this.readSnapshot(params.replyToRunId)! } }
        }
        let runId: string
        if (params.continueFromRunId) {
          const opened = await openNextSessionTurn(this.engine, blueprint, params)
          if (!opened.ok) {
            return opened
          }
          runId = opened.data.runId
        } else {
          try {
            runId = await instantiateBlueprintRun(this.engine, blueprint, params)
          } catch (error) {
            return failMutation('SCHEMA_VALIDATION_FAILED', String(error))
          }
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
