import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  AutonomousRuntimeState,
  WorkflowEventRecord,
  WorkflowMutationResult,
  WorkflowRunRecord
} from '../../../../shared/workflow/workflow-types'
import { generateLowercaseId } from '../../../../shared/workflow/workflow-validation'
import type { CliExecutionHandle } from '../adapters/cli-adapter-types'
import type { CliRadarService } from '../adapters/cli-radar-service'
import type { WorkflowEngine } from '../engine/workflow-engine'
import { failMutation } from '../engine/workflow-interventions'
import { resolveEffectivePlannerModel } from '../engine/workflow-planner-prefs'
import { syncBoardMarkdownFile } from '../engine/workflow-run-board'
import {
  DEFAULT_AUTONOMOUS_SAFETY_VALVE,
  buildPermissionBlockedPrompt,
  buildSafetyValvePrompt,
  detectReadonlyPermissionBlock,
  evaluateStepCircuitBreakers
} from './autonomous-circuit-breaker'
import { buildCoordinatorDecisionPrompt } from './autonomous-context-firewall'
import {
  commitAutonomousFailureInTx,
  commitDecisionInTx,
  pauseForUserQuestionInTx
} from './autonomous-step-committer'
import {
  parseAndSanitizeCoordinatorDecision,
  type SanitizedCoordinatorDecision
} from './autonomous-types-and-schema'

const COORDINATOR_DECISION_TIMEOUT_MS = 60_000

export type AutonomousCoordinatorOptions = {
  safetyValveLimit?: number
  decisionTimeoutMs?: number
}

export class AutonomousCoordinator {
  private readonly decidingRuns = new Set<string>()
  private readonly activeHandles = new Map<string, CliExecutionHandle>()
  private readonly safetyValveLimit: number
  private readonly decisionTimeoutMs: number

  constructor(
    private readonly engine: WorkflowEngine,
    private readonly radar: CliRadarService,
    opts?: AutonomousCoordinatorOptions
  ) {
    this.safetyValveLimit = opts?.safetyValveLimit ?? DEFAULT_AUTONOMOUS_SAFETY_VALVE
    this.decisionTimeoutMs = opts?.decisionTimeoutMs ?? COORDINATOR_DECISION_TIMEOUT_MS
  }

  isDeciding(runId: string): boolean {
    return this.decidingRuns.has(runId) || this.activeHandles.has(runId)
  }

  createInitialState(runId: string, now: string): AutonomousRuntimeState {
    return {
      runId,
      status: 'idle',
      currentStepIndex: 0,
      steps: [],
      pendingQuestion: null,
      finalSummary: null,
      failureReason: null,
      consecutiveErrorSignature: null,
      consecutiveErrorCount: 0,
      consecutiveStagnantSteps: 0,
      lastKnownDiffFingerprint: null,
      lastKnownConclusionHash: null,
      safetyValveLimit: this.safetyValveLimit,
      updatedAt: now
    }
  }

  async startRun(runId: string): Promise<void> {
    const emitted: WorkflowEventRecord[] = []
    await this.engine.withRunLock(runId, () => {
      const run = this.engine.db.getRun(runId)
      if (!run || run.spec.orchestrationMode !== 'autonomous') {
        return
      }
      const now = new Date().toISOString()
      const existing =
        this.engine.db.getAutonomousState(runId) ?? this.createInitialState(runId, now)
      existing.status = 'deciding'
      existing.updatedAt = now
      this.engine.db.transaction(() => {
        this.engine.db.upsertAutonomousState(existing)
        emitted.push(
          this.engine.db.appendEvent(
            runId,
            'autonomous.state_changed',
            { status: existing.status, currentStepIndex: existing.currentStepIndex },
            now
          )
        )
      })
    })
    this.engine.broadcastEvents(emitted)
    void this.runDecisionCycle(runId)
  }

  async cancelRun(runId: string): Promise<void> {
    const handle = this.activeHandles.get(runId)
    this.activeHandles.delete(runId)
    if (handle) {
      await handle.terminate('cancel').catch(() => {})
    }
    const emitted: WorkflowEventRecord[] = []
    await this.engine.withRunLock(runId, () => {
      const state = this.engine.db.getAutonomousState(runId)
      if (!state) {
        return
      }
      const now = new Date().toISOString()
      state.status = 'cancelled'
      state.pendingQuestion = null
      state.updatedAt = now
      this.engine.db.transaction(() => {
        this.engine.db.upsertAutonomousState(state)
        emitted.push(
          this.engine.db.appendEvent(
            runId,
            'autonomous.state_changed',
            { status: 'cancelled', currentStepIndex: state.currentStepIndex },
            now
          )
        )
      })
    })
    this.engine.broadcastEvents(emitted)
  }

  /** Event-driven wakeup called whenever any node settles in an autonomous run. */
  async onNodeSettled(runId: string): Promise<void> {
    if (!this.engine.db.isOpen()) {
      return
    }
    let shouldWakeCoordinator = false
    const emitted: WorkflowEventRecord[] = []

    await this.engine.withRunLock(runId, () => {
      const run = this.engine.db.getRun(runId)
      if (!run || run.spec.orchestrationMode !== 'autonomous' || run.state !== 'Running') {
        return
      }
      const state = this.engine.db.getAutonomousState(runId)
      if (!state || state.status !== 'executing_step') {
        return
      }
      const activeStep = state.steps.at(-1)
      if (!activeStep || activeStep.kind !== 'dispatch' || activeStep.nodeIds.length === 0) {
        return
      }
      const stepNodes = activeStep.nodeIds.map((id) => this.engine.db.getNode(runId, id))
      const allSettled = stepNodes.every(
        (n) => n !== null && (n.status === 'Done' || n.status === 'Error' || n.status === 'Skipped')
      )
      if (!allSettled) {
        return
      }

      const now = new Date().toISOString()
      activeStep.completedAt = now
      const evalRes = evaluateStepCircuitBreakers({
        db: this.engine.db,
        run,
        state,
        stepNodeIds: activeStep.nodeIds,
        now
      })
      Object.assign(state, evalRes.nextStatePatch)
      state.updatedAt = now

      if (evalRes.tripped && evalRes.prompt) {
        pauseForUserQuestionInTx(
          this.engine.db,
          run,
          state,
          evalRes.prompt,
          'breaker_pause',
          now,
          emitted
        )
        return
      }

      if (state.currentStepIndex >= state.safetyValveLimit) {
        const valvePrompt = buildSafetyValvePrompt(state.currentStepIndex, now)
        pauseForUserQuestionInTx(
          this.engine.db,
          run,
          state,
          valvePrompt,
          'breaker_pause',
          now,
          emitted
        )
        return
      }

      state.status = 'deciding'
      this.engine.db.transaction(() => {
        this.engine.db.upsertAutonomousState(state)
        emitted.push(
          this.engine.db.appendEvent(
            runId,
            'autonomous.state_changed',
            { status: 'deciding', currentStepIndex: state.currentStepIndex },
            now
          )
        )
      })
      shouldWakeCoordinator = true
    })

    this.engine.broadcastEvents(emitted)
    if (shouldWakeCoordinator) {
      void this.runDecisionCycle(runId)
    }
  }

  async replyToQuestion(params: {
    runId: string
    selectedOption?: string | null
    freeText?: string | null
  }): Promise<WorkflowMutationResult<{ resumed: boolean; stepIndex: number }>> {
    const selectedOption = params.selectedOption?.trim() || null
    const freeText = params.freeText?.trim() || null
    if (!selectedOption && !freeText) {
      return failMutation('SCHEMA_VALIDATION_FAILED', '请选择一个选项或输入你的补充要求。')
    }

    const emitted: WorkflowEventRecord[] = []
    let repliedStepIndex = 0
    const err = await this.engine.withRunLock(params.runId, () => {
      const run = this.engine.db.getRun(params.runId)
      if (!run) {
        return failMutation('RUN_NOT_FOUND', `Run ${params.runId} not found`)
      }
      if (run.spec.orchestrationMode !== 'autonomous') {
        return failMutation('INVALID_STATE_TRANSITION', '该会话不是全自动推进模式。')
      }
      const state = this.engine.db.getAutonomousState(params.runId)
      if (!state || state.status !== 'waiting_user_reply' || !state.pendingQuestion) {
        return failMutation('INVALID_STATE_TRANSITION', '当前没有等待你回复的确认项。')
      }

      const now = new Date().toISOString()
      const questionStep = [...state.steps]
        .reverse()
        .find((s) => (s.kind === 'ask_user' || s.kind === 'breaker_pause') && !s.userReply)
      if (questionStep) {
        questionStep.userReply = { selectedOption, freeText, repliedAt: now }
        questionStep.completedAt = now
        repliedStepIndex = questionStep.stepIndex
      } else {
        repliedStepIndex = state.currentStepIndex
      }

      const replySummary = [selectedOption, freeText].filter(Boolean).join('；补充：')
      const wasSafetyValve = state.pendingQuestion.breakerReason === 'safety_valve'
      state.pendingQuestion = null
      state.status = 'deciding'
      state.consecutiveErrorCount = 0
      state.consecutiveErrorSignature = null
      state.consecutiveStagnantSteps = 0
      if (wasSafetyValve) {
        state.safetyValveLimit = state.currentStepIndex + this.safetyValveLimit
      }
      state.updatedAt = now

      this.engine.db.transaction(() => {
        this.engine.db.upsertAutonomousState(state)
        this.engine.db.updateRunState(params.runId, 'Running', now)
        this.engine.db.insertBoardEntry({
          id: generateLowercaseId('brd'),
          runId: params.runId,
          kind: 'decision',
          authorNodeId: null,
          authorLabel: '你的决定',
          content: replySummary.slice(0, 1000),
          artifactPath: null,
          artifactMime: null,
          pinned: true,
          createdAt: now
        })
        emitted.push(
          this.engine.db.appendEvent(
            params.runId,
            'run.board_updated',
            { count: this.engine.db.listBoardEntries(params.runId).length },
            now
          ),
          this.engine.db.appendEvent(params.runId, 'run.lifecycle', { state: 'Running' }, now),
          this.engine.db.appendEvent(
            params.runId,
            'autonomous.state_changed',
            { status: 'deciding', currentStepIndex: state.currentStepIndex },
            now
          )
        )
      })
      return null
    })

    if (err) {
      return err
    }
    this.engine.broadcastEvents(emitted)
    await syncBoardMarkdownFile(this.engine.db, this.engine.sandbox.getRunDataRoot(), params.runId)
    void this.runDecisionCycle(params.runId)
    return { ok: true, data: { resumed: true, stepIndex: repliedStepIndex } }
  }

  private async runDecisionCycle(runId: string): Promise<void> {
    if (this.decidingRuns.has(runId) || !this.engine.db.isOpen()) {
      return
    }
    this.decidingRuns.add(runId)
    let tempCwd: string | null = null

    try {
      const run = this.engine.db.getRun(runId)
      const state = this.engine.db.getAutonomousState(runId)
      if (
        !run ||
        !state ||
        run.spec.orchestrationMode !== 'autonomous' ||
        run.state !== 'Running' ||
        state.status !== 'deciding'
      ) {
        return
      }

      const radarRes = await this.radar.listClis(false)
      const onlineAi = radarRes.clis.filter(
        (c) => c.adapterRegistered && c.online && c.id !== 'shell' && c.id !== 'custom'
      )
      const cfg = run.spec.autonomousConfig
      const preferred = cfg ? { cliId: cfg.cliId, model: cfg.model, effort: cfg.effort } : null
      const { effective: chosen } = resolveEffectivePlannerModel(radarRes.clis, preferred)
      if (!chosen || onlineAi.length === 0) {
        await this.failAutonomousRun(runId, '当前没有在线且已登录的主控 AI CLI，无法继续推进。')
        return
      }

      const skills = await this.engine.skillsBridge
        .listSkills(run.repoPath ?? null, false)
        .catch(() => [])
      const promptText = buildCoordinatorDecisionPrompt({
        db: this.engine.db,
        runDataRoot: this.engine.sandbox.getRunDataRoot(),
        run,
        state,
        coordinatorProfile: chosen,
        availableSkills: skills
      })

      tempCwd = await mkdtemp(join(tmpdir(), 'orca-wf-coord-'))
      const execId = `coord_${randomBytes(5).toString('hex')}`
      const handle = await this.engine.adapters.spawnExecutionAsync({
        executionId: execId,
        mode: 'dag_workflow',
        cliId: chosen.cliId,
        customCommandRef: null,
        model: chosen.model,
        effort: chosen.effort,
        workspacePolicy: 'none',
        mcpPolicy: 'disabled',
        cwd: tempCwd,
        promptText,
        plannerMode: true,
        maxSummaryChars: 65_536,
        turnTimeoutMs: this.decisionTimeoutMs,
        hardDeadlineMs: Date.now() + this.decisionTimeoutMs + 3000,
        onLogChunk: () => {}
      })
      this.activeHandles.set(runId, handle)
      const exit = await handle.done
      this.activeHandles.delete(runId)

      if (!this.engine.db.isOpen()) {
        return
      }
      const latestRun = this.engine.db.getRun(runId)
      if (!latestRun || latestRun.state === 'Cancelled' || exit.cancelled) {
        return
      }
      if (exit.timedOut) {
        await this.pauseForCoordinatorRetry(runId, '主控决策超时未返回结果，是否重新尝试决策？')
        return
      }
      if (exit.authBlocked) {
        await this.failAutonomousRun(runId, exit.authMessage ?? '主控 CLI 需要登录认证。')
        return
      }

      const rawOutput = exit.fullAssistantText || exit.assistantSummary || exit.rawStdoutTail
      const latestWritableId = this.findLatestWritableDoneNodeId(latestRun)
      const parsed = parseAndSanitizeCoordinatorDecision(rawOutput, {
        workspacePolicy: cfg?.workspacePolicy ?? 'none',
        onlineClis: onlineAi,
        allClis: radarRes.clis,
        hasWritableUpstream: latestWritableId !== null,
        coordinator: chosen,
        userGoal: cfg?.goal || latestRun.title
      })
      if (!parsed.ok) {
        await this.pauseForCoordinatorRetry(
          runId,
          `主控返回格式异常（${parsed.error}），是否重试？`
        )
        return
      }

      await this.applyCoordinatorDecision(runId, parsed.decision, latestWritableId)
    } catch (err) {
      if (this.engine.db.isOpen()) {
        await this.failAutonomousRun(runId, `主控决策执行异常：${String(err)}`)
      }
    } finally {
      this.activeHandles.delete(runId)
      this.decidingRuns.delete(runId)
      if (tempCwd) {
        await rm(tempCwd, { recursive: true, force: true }).catch(() => {})
      }
    }
  }

  private findLatestWritableDoneNodeId(run: WorkflowRunRecord): string | null {
    const nodes = this.engine.db.listNodes(run.runId)
    const rtById = new Map(nodes.map((n) => [n.nodeId, n]))
    for (let i = run.spec.nodes.length - 1; i >= 0; i -= 1) {
      const spec = run.spec.nodes[i]
      const rt = rtById.get(spec.nodeId)
      if (
        spec.workspacePolicy === 'isolated_worktree' &&
        rt?.status === 'Done' &&
        rt.currentManifestId !== null
      ) {
        return spec.nodeId
      }
    }
    return null
  }

  private async applyCoordinatorDecision(
    runId: string,
    decision: SanitizedCoordinatorDecision,
    latestWritableId: string | null
  ): Promise<void> {
    const emitted: WorkflowEventRecord[] = []
    let outcome = { shouldPump: false, syncBoard: false }

    await this.engine.withRunLock(runId, () => {
      const run = this.engine.db.getRun(runId)
      const state = this.engine.db.getAutonomousState(runId)
      if (!run || !state || run.state === 'Cancelled' || state.status !== 'deciding') {
        return
      }
      const now = new Date().toISOString()
      if (
        decision.action === 'fail' &&
        detectReadonlyPermissionBlock(`${decision.reason}\n${decision.rationale}`, true)
      ) {
        pauseForUserQuestionInTx(
          this.engine.db,
          run,
          state,
          buildPermissionBlockedPrompt(
            state.currentStepIndex + 1,
            decision.reason.slice(0, 500),
            now
          ),
          'breaker_pause',
          now,
          emitted
        )
        return
      }
      outcome = commitDecisionInTx({
        db: this.engine.db,
        run,
        state,
        decision,
        latestWritableId,
        now,
        emitted
      })
    })

    this.engine.broadcastEvents(emitted)
    if (outcome.syncBoard) {
      await syncBoardMarkdownFile(this.engine.db, this.engine.sandbox.getRunDataRoot(), runId)
    }
    if (outcome.shouldPump) {
      await this.engine.pumpScheduler(runId)
    }
  }

  private async failAutonomousRun(runId: string, reason: string): Promise<void> {
    const emitted: WorkflowEventRecord[] = []
    await this.engine.withRunLock(runId, () => {
      const run = this.engine.db.getRun(runId)
      const state = this.engine.db.getAutonomousState(runId)
      if (!run || !state || run.state === 'Cancelled') {
        return
      }
      commitAutonomousFailureInTx(
        this.engine.db,
        run,
        state,
        reason,
        '',
        new Date().toISOString(),
        emitted
      )
    })
    this.engine.broadcastEvents(emitted)
  }

  private async pauseForCoordinatorRetry(runId: string, detail: string): Promise<void> {
    const emitted: WorkflowEventRecord[] = []
    await this.engine.withRunLock(runId, () => {
      const run = this.engine.db.getRun(runId)
      const state = this.engine.db.getAutonomousState(runId)
      if (!run || !state || run.state === 'Cancelled') {
        return
      }
      const now = new Date().toISOString()
      pauseForUserQuestionInTx(
        this.engine.db,
        run,
        state,
        {
          stepIndex: state.currentStepIndex + 1,
          title: '下一步决策需要你确认',
          question: detail,
          options: ['重新尝试决策并继续推进', '基于当前成果直接结束'],
          recommendedIndex: 0,
          breakerReason: null,
          createdAt: now
        },
        'breaker_pause',
        now,
        emitted
      )
    })
    this.engine.broadcastEvents(emitted)
  }
}
