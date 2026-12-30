import { createWorkflowRun, startWorkflowRun } from './workflow-run-creation'
import { WorkflowBlueprintService } from '../blueprint/blueprint-service'
import type { WorkflowBlueprintDefinition } from '../../../../shared/workflow/workflow-phase6a-types'
import type {
  DistillSourcePointer,
  DistillTurn,
  SoloJournalTurnRecord,
  SoloThreadSegmentRecord
} from '../../../../shared/workflow/workflow-phase6d-types'
import type {
  InjectionDeliveryMode,
  RunBoardEntry,
  RunBoardEntryKind,
  WorkflowApplyResultData,
  WorkflowChatCompactResult,
  WorkflowCliListResult,
  WorkflowDraftPlanResult,
  WorkflowInjectionRecord,
  WorkflowMutationHeader,
  WorkflowMutationResult,
  WorkflowNodeDetailResult,
  WorkflowPlannerModelPref,
  WorkflowPlannerPrefsResult,
  WorkflowRunBoardResult,
  WorkflowRunListResult,
  WorkflowRunSnapshot,
  WorkflowSkillListResult,
  WorkflowTemplateListResult,
  WorkflowTemplateRecord
} from '../../../../shared/workflow/workflow-types'
import type { normalizeWorkflowSessionSpec } from '../../../../shared/workflow/workflow-validation'
import {
  AutonomousCoordinator,
  type AutonomousCoordinatorOptions
} from '../autonomous/autonomous-coordinator'
import { saveAutonomousRunAsTemplate } from '../autonomous/autonomous-template-distiller'
import { CliRadarService } from '../adapters/cli-radar-service'
import { executeIdempotentMutation } from './workflow-mutation-receipt'
import { executeApplyResult, type ApplyResultParams } from './workflow-apply-result'
import type { EventSubscriber, WorkflowEngine } from './workflow-engine'
import { executeInjectPrompt } from './workflow-injection-action'
import {
  executeForceNode,
  executeRetryNode,
  executeSkipNode,
  failMutation
} from './workflow-interventions'
import {
  executeApproveNode,
  executeCancelRun,
  executeDeleteRun,
  executePauseNode,
  executeResumeNode
} from './workflow-lifecycle-actions'
import { executeUpdateNodeConfig, type UpdateNodeConfigParams } from './workflow-node-config'
import { WorkflowDraftPlanner, type GenerateWorkflowPlanParams } from './workflow-draft-planner'
import { getPlannerModelPrefs, setPlannerModelPref } from './workflow-planner-prefs'
import {
  listRunsSummary,
  readRunSnapshot,
  readNodeDetail as readNodeDetailQuery,
  type ListRunsParams,
  type ReadNodeDetailParams
} from './workflow-query-service'
import {
  deleteWorkflowTemplate,
  listWorkflowTemplates,
  saveWorkflowTemplate,
  type SaveWorkflowTemplateParams
} from './workflow-template-service'
import { executeCompactChatContext } from './workflow-chat-compact'
import {
  appendBoardEntryAction,
  getRunBoardSnapshot,
  updateBoardEntryAction
} from './workflow-run-board'
import { OrchestratorNativeSoloService } from '../solo/orchestrator-native-solo-service'
import { distillSourceToBlueprintDefinition } from '../solo/transcript-adapter'

export class WorkflowControlService {
  readonly blueprints: WorkflowBlueprintService
  readonly solo: OrchestratorNativeSoloService
  private readonly radar: CliRadarService
  private readonly planner: WorkflowDraftPlanner
  readonly autonomous: AutonomousCoordinator

  constructor(
    private readonly engine: WorkflowEngine,
    radar?: CliRadarService,
    autonomousOpts?: AutonomousCoordinatorOptions
  ) {
    this.radar = radar ?? new CliRadarService(engine.adapters)
    this.blueprints = new WorkflowBlueprintService(
      engine,
      (runId) => this.readSnapshot(runId),
      this.radar
    )
    this.solo = new OrchestratorNativeSoloService(engine.db, {
      runDataRoot: engine.sandbox.getRunDataRoot()
    })
    this.planner = new WorkflowDraftPlanner(
      engine.adapters,
      this.radar,
      engine.db,
      engine.skillsBridge
    )
    this.autonomous = new AutonomousCoordinator(engine, this.radar, autonomousOpts)
    this.engine.setAutonomousHooks({
      onNodeSettled: (runId) => this.autonomous.onNodeSettled(runId),
      onCancelRun: (runId) => this.autonomous.cancelRun(runId),
      isBusy: (runId) => this.autonomous.isDeciding(runId)
    })
  }

  private async runIdempotent<T>(
    caller: string,
    method: string,
    key: string,
    payload: unknown,
    exec: () => Promise<WorkflowMutationResult<T>>
  ): Promise<WorkflowMutationResult<T>> {
    return executeIdempotentMutation(this.engine.db, caller, method, key, payload, async () => {
      const runId = (payload as { runId?: string } | null)?.runId
      if (
        method.startsWith('workflow.node.') &&
        runId &&
        this.engine.db.getRun(runId)?.blueprintState
      ) {
        return failMutation(
          'INVALID_STATE_TRANSITION',
          'Use workflow.gate.decide for blueprint gates; cancel and rerun a blueprint to reset it'
        )
      }
      return exec()
    })
  }

  createRun(
    rawInput: Parameters<typeof normalizeWorkflowSessionSpec>[0]
  ): Promise<WorkflowMutationResult<{ snapshot: WorkflowRunSnapshot }>> {
    return createWorkflowRun(
      this.engine,
      this.autonomous,
      (runId) => this.readSnapshot(runId),
      rawInput
    )
  }

  readSnapshot(runId: string): WorkflowRunSnapshot | null {
    return readRunSnapshot(this.engine.db, runId)
  }

  async startRun(
    params: { runId: string; idempotencyKey: string },
    caller = 'local'
  ): Promise<WorkflowMutationResult<{ state: string }>> {
    return this.runIdempotent(
      caller,
      'workflow.run.start',
      `${params.runId}:${params.idempotencyKey}`,
      params,
      () => startWorkflowRun(this.engine, this.autonomous, params)
    )
  }

  private nodeKey(params: { runId: string; nodeId: string; idempotencyKey: string }): string {
    return `${params.runId}:${params.nodeId}:${params.idempotencyKey}`
  }

  cancelRun(params: Parameters<typeof executeCancelRun>[1], caller = 'local') {
    return this.runIdempotent(
      caller,
      'workflow.run.cancel',
      `${params.runId}:${params.idempotencyKey}`,
      params,
      () => executeCancelRun(this.engine, params)
    )
  }

  approveNode(params: Parameters<typeof executeApproveNode>[1], caller = 'local') {
    return this.runIdempotent(caller, 'workflow.node.approve', this.nodeKey(params), params, () =>
      executeApproveNode(this.engine, params)
    )
  }

  pauseNode(params: Parameters<typeof executePauseNode>[1], caller = 'local') {
    return this.runIdempotent(caller, 'workflow.node.pause', this.nodeKey(params), params, () =>
      executePauseNode(this.engine, params)
    )
  }

  resumeNode(params: Parameters<typeof executeResumeNode>[1], caller = 'local') {
    return this.runIdempotent(caller, 'workflow.node.resume', this.nodeKey(params), params, () =>
      executeResumeNode(this.engine, params)
    )
  }

  forceExecuteNode(params: Parameters<typeof executeForceNode>[1], caller = 'local') {
    return this.runIdempotent(
      caller,
      'workflow.node.forceExecute',
      this.nodeKey(params),
      params,
      () => executeForceNode(this.engine, params)
    )
  }

  skipNode(params: Parameters<typeof executeSkipNode>[1], caller = 'local') {
    return this.runIdempotent(caller, 'workflow.node.skip', this.nodeKey(params), params, () =>
      executeSkipNode(this.engine, params)
    )
  }

  retryNode(params: Parameters<typeof executeRetryNode>[1], caller = 'local') {
    return this.runIdempotent(caller, 'workflow.node.retry', this.nodeKey(params), params, () =>
      executeRetryNode(this.engine, params)
    )
  }

  updateNodeConfig(params: UpdateNodeConfigParams, caller = 'local') {
    return this.runIdempotent(
      caller,
      'workflow.node.updateConfig',
      this.nodeKey(params),
      params,
      () => executeUpdateNodeConfig(this.engine, this.radar, params)
    )
  }

  async injectPrompt(
    params: WorkflowMutationHeader & {
      instruction: string
      attachments?: { sourcePath: string; displayName?: string }[]
      deliveryMode?: InjectionDeliveryMode
      autoResume?: boolean
      autoResumeOnInterrupted?: boolean
      acknowledgeUnverifiedWorkspace?: boolean
    },
    caller = 'local'
  ): Promise<WorkflowMutationResult<{ injection: WorkflowInjectionRecord }>> {
    return this.runIdempotent(
      caller,
      'workflow.node.injectPrompt',
      `${params.runId}:${params.nodeId}:${params.idempotencyKey}`,
      params,
      () => executeInjectPrompt(this.engine, params)
    )
  }

  subscribeEvents(
    params: { runId: string; afterSeq?: number; includeLogs?: boolean },
    emit: EventSubscriber
  ): () => void {
    const afterSeq = params.afterSeq ?? 0
    const replay = this.engine.db.listEventsAfterSeq(params.runId, afterSeq)
    if (replay.expired) {
      emit({
        seq: 0,
        runId: params.runId,
        type: 'stream.cursor_expired',
        payload: { code: 'CURSOR_EXPIRED', afterSeq },
        createdAt: new Date().toISOString()
      })
    } else {
      for (const evt of replay.events) {
        emit(evt)
      }
    }
    return this.engine.addSubscriber(params.runId, params.includeLogs === true, emit)
  }

  async sendChatMessage(
    params: {
      runId: string
      idempotencyKey: string
      message: string
      attachments?: { sourcePath: string; displayName?: string }[]
      deliveryMode?: InjectionDeliveryMode
      expectedAttemptSeq?: number
      expectedRevision?: number
    },
    caller = 'local'
  ): Promise<WorkflowMutationResult<{ injection: WorkflowInjectionRecord }>> {
    return this.runIdempotent(
      caller,
      'workflow.chat.sendMessage',
      `${params.runId}:${params.idempotencyKey}`,
      params,
      async () => {
        const run = this.engine.db.getRun(params.runId)
        if (!run) {
          return failMutation('RUN_NOT_FOUND', `Run ${params.runId} not found`)
        }
        if (run.mode !== 'single_chat' || run.spec.nodes.length !== 1) {
          return failMutation(
            'INVALID_STATE_TRANSITION',
            'workflow.chat.sendMessage is only supported for single_chat runs'
          )
        }
        const singleNodeId = run.spec.nodes[0].nodeId
        return executeInjectPrompt(this.engine, {
          runId: params.runId,
          nodeId: singleNodeId,
          idempotencyKey: params.idempotencyKey,
          expectedAttemptSeq: params.expectedAttemptSeq,
          expectedRevision: params.expectedRevision,
          instruction: params.message,
          attachments: params.attachments,
          deliveryMode: params.deliveryMode ?? 'graceful_turn_boundary',
          autoResume: true
        })
      }
    )
  }

  listRuns(params: ListRunsParams = {}): WorkflowRunListResult {
    return listRunsSummary(this.engine.db, params)
  }

  deleteRun(params: {
    runId: string
    includeThread?: boolean
  }): Promise<WorkflowMutationResult<{ deletedRunIds: string[] }>> {
    return executeDeleteRun(this.engine, params)
  }

  async listClis(params: { refresh?: boolean } = {}): Promise<WorkflowCliListResult> {
    return this.radar.listClis(params.refresh === true)
  }

  async readNodeDetail(params: ReadNodeDetailParams): Promise<WorkflowNodeDetailResult | null> {
    return readNodeDetailQuery(this.engine.db, params)
  }

  async applyResult(
    params: ApplyResultParams,
    caller = 'local'
  ): Promise<WorkflowMutationResult<WorkflowApplyResultData>> {
    if (params.mode === 'preview') {
      return executeApplyResult(this.engine, params)
    }
    if (!params.idempotencyKey?.trim()) {
      return failMutation(
        'SCHEMA_VALIDATION_FAILED',
        `idempotencyKey is required for applyResult mode "${params.mode}"`
      )
    }
    return this.runIdempotent(
      caller,
      'workflow.run.applyResult',
      `${params.runId}:${params.nodeId}:${params.mode}:${params.idempotencyKey}`,
      params,
      () => executeApplyResult(this.engine, params)
    )
  }

  listTemplates(): Promise<WorkflowTemplateListResult> {
    return listWorkflowTemplates(this.engine.db, this.radar)
  }

  saveTemplate(
    params: SaveWorkflowTemplateParams
  ): WorkflowMutationResult<{ template: WorkflowTemplateRecord }> {
    return saveWorkflowTemplate(this.engine.db, params)
  }

  deleteTemplate(templateId: string): WorkflowMutationResult<{ deleted: boolean }> {
    return deleteWorkflowTemplate(this.engine.db, templateId)
  }

  generatePlan(
    params: GenerateWorkflowPlanParams,
    signal?: AbortSignal
  ): Promise<WorkflowMutationResult<WorkflowDraftPlanResult>> {
    return this.planner.generate(params, signal)
  }

  async cancelPlan(requestId: string): Promise<{ ok: true; cancelled: boolean }> {
    const cancelled = await this.planner.cancel(requestId)
    return { ok: true, cancelled }
  }

  async getPlannerModelPref(): Promise<WorkflowPlannerPrefsResult> {
    const radarRes = await this.radar.listClis(false)
    return getPlannerModelPrefs(this.engine.db, radarRes.clis)
  }

  async setPlannerModelPref(
    input: WorkflowPlannerModelPref
  ): Promise<WorkflowMutationResult<WorkflowPlannerPrefsResult>> {
    const radarRes = await this.radar.listClis(false)
    return setPlannerModelPref(this.engine.db, radarRes.clis, input)
  }

  async listSkills(
    params: { cwd?: string | null; refresh?: boolean } = {}
  ): Promise<WorkflowSkillListResult> {
    const skills = await this.engine.skillsBridge.listSkills(
      params.cwd ?? null,
      params.refresh === true
    )
    return { skills }
  }

  getRunBoard(runId: string): WorkflowRunBoardResult | null {
    return getRunBoardSnapshot(this.engine, runId)
  }

  appendBoardEntry(params: {
    runId: string
    kind: RunBoardEntryKind
    content: string
    authorLabel?: string
    artifactPath?: string | null
    artifactMime?: string | null
    pinned?: boolean
  }): Promise<WorkflowMutationResult<{ entry: RunBoardEntry; boardPath: string }>> {
    return appendBoardEntryAction(this.engine, params)
  }

  updateBoardEntry(params: {
    runId: string
    entryId: string
    pinned?: boolean
    delete?: boolean
  }): Promise<WorkflowMutationResult<{ entry?: RunBoardEntry; deleted?: boolean }>> {
    return updateBoardEntryAction(this.engine, params)
  }

  async compactChatContext(
    params: { runId: string; idempotencyKey: string },
    caller = 'local'
  ): Promise<WorkflowMutationResult<WorkflowChatCompactResult>> {
    return this.runIdempotent(
      caller,
      'workflow.chat.compactContext',
      `${params.runId}:${params.idempotencyKey}`,
      params,
      () => executeCompactChatContext(this.engine, this.radar, params)
    )
  }

  async replyAutonomous(
    params: Parameters<AutonomousCoordinator['replyToQuestion']>[0] & { idempotencyKey: string },
    caller = 'local'
  ): Promise<WorkflowMutationResult<{ resumed: boolean; stepIndex: number }>> {
    return this.runIdempotent(
      caller,
      'workflow.autonomous.reply',
      `${params.runId}:${params.idempotencyKey}`,
      params,
      () => this.autonomous.replyToQuestion(params)
    )
  }

  async resumeAutonomous(
    params: Parameters<AutonomousCoordinator['resumeFromPause']>[0] & { idempotencyKey: string },
    caller = 'local'
  ): Promise<WorkflowMutationResult<{ resumed: boolean; stepIndex: number }>> {
    return this.runIdempotent(
      caller,
      'workflow.autonomous.resume',
      `${params.runId}:${params.idempotencyKey}`,
      params,
      () => this.autonomous.resumeFromPause(params)
    )
  }

  async retryAutonomous(
    params: Parameters<AutonomousCoordinator['retryFromFailure']>[0] & { idempotencyKey: string },
    caller = 'local'
  ): Promise<WorkflowMutationResult<{ retried: boolean; stepIndex: number }>> {
    return this.runIdempotent(
      caller,
      'workflow.autonomous.retry',
      `${params.runId}:${params.idempotencyKey}`,
      params,
      () => this.autonomous.retryFromFailure(params)
    )
  }

  async distillSolo(
    params: {
      source: DistillSourcePointer
      groupId?: string
    },
    readNativeTurns?: (segment: SoloThreadSegmentRecord) => Promise<SoloJournalTurnRecord[]>
  ): Promise<
    WorkflowMutationResult<{ definition: WorkflowBlueprintDefinition; turns: DistillTurn[] }>
  > {
    const radarRes = await this.radar.listClis(false)
    return distillSourceToBlueprintDefinition({
      db: this.engine.db,
      journalStore: this.solo.journalStore,
      source: params.source,
      clis: radarRes.clis,
      groupId: params.groupId,
      readNativeTurns
    })
  }

  saveAutonomousAsTemplate(params: {
    runId: string
    name: string
    description?: string
  }): WorkflowMutationResult<{ template: WorkflowTemplateRecord }> {
    return saveAutonomousRunAsTemplate({
      db: this.engine.db,
      runId: params.runId,
      name: params.name,
      description: params.description
    })
  }
}
