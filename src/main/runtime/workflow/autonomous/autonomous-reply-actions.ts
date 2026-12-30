import type { AutonomousOptionIntent } from '../../../../shared/workflow/workflow-phase5b-types'
import type {
  WorkflowCliId,
  WorkflowEffort,
  WorkflowEventRecord,
  WorkflowMutationResult
} from '../../../../shared/workflow/workflow-types'
import { generateLowercaseId } from '../../../../shared/workflow/workflow-validation'
import type { WorkflowEngine } from '../engine/workflow-engine'
import { failMutation } from '../engine/workflow-interventions'
import { syncBoardMarkdownFile } from '../engine/workflow-run-board'
import { commitAutonomousFollowUpInTx } from './autonomous-follow-up'
import {
  commitAutonomousCancelledInTx,
  commitAutonomousPausedInTx,
  commitAutonomousResumeOrRetryInTx
} from './autonomous-step-committer'
import { resolveAutonomousReply } from './autonomous-types-and-schema'

export async function executeAutonomousReply(args: {
  engine: WorkflowEngine
  safetyValveLimit: number
  wakeCoordinator: (runId: string) => void
  params: {
    runId: string
    selectedOption?: string | null
    optionIntent?: AutonomousOptionIntent | null
    freeText?: string | null
  }
}): Promise<WorkflowMutationResult<{ resumed: boolean; stepIndex: number }>> {
  const { engine, safetyValveLimit, wakeCoordinator, params } = args
  const selectedOption = params.selectedOption?.trim() || null
  const freeText = params.freeText?.trim() || null
  if (!selectedOption && !freeText) {
    return failMutation('SCHEMA_VALIDATION_FAILED', '请选择一个选项或输入你的补充要求。')
  }

  const emitted: WorkflowEventRecord[] = []
  let repliedStepIndex = 0
  let shouldWakeCoordinator = false
  const err = await engine.withRunLock(params.runId, () => {
    const run = engine.db.getRun(params.runId)
    if (!run) {
      return failMutation('RUN_NOT_FOUND', `Run ${params.runId} not found`)
    }
    if (run.spec.orchestrationMode !== 'autonomous') {
      return failMutation('INVALID_STATE_TRANSITION', '该会话不是全自动推进模式。')
    }
    const state = engine.db.getAutonomousState(params.runId)
    if (!state || state.status !== 'waiting_user_reply' || !state.pendingQuestion) {
      return failMutation('INVALID_STATE_TRANSITION', '当前没有等待你回复的确认项。')
    }

    const optionIdx = selectedOption ? state.pendingQuestion.options.indexOf(selectedOption) : -1
    const schemaIntent =
      optionIdx !== -1 ? (state.pendingQuestion.optionIntents?.[optionIdx] ?? null) : null
    const resolved = resolveAutonomousReply({
      selectedOption,
      freeText,
      optionIntent: params.optionIntent ?? schemaIntent
    })

    const now = new Date().toISOString()
    const questionStep = state.steps
      .toReversed()
      .find((s) => (s.kind === 'ask_user' || s.kind === 'breaker_pause') && !s.userReply)
    if (questionStep) {
      questionStep.userReply = {
        selectedOption: resolved.summaryOption,
        optionIntent: resolved.intent,
        freeText: resolved.freeText,
        repliedAt: now
      }
      questionStep.completedAt = now
      repliedStepIndex = questionStep.stepIndex
    } else {
      repliedStepIndex = state.currentStepIndex
    }

    const replySummary = [resolved.summaryOption, resolved.freeText]
      .filter(Boolean)
      .join('；补充：')
    if (resolved.intent === 'pause') {
      commitAutonomousPausedInTx(engine.db, run, state, replySummary, now, emitted)
      shouldWakeCoordinator = false
      return null
    }
    if (resolved.intent === 'cancel') {
      commitAutonomousCancelledInTx(engine.db, run, state, replySummary, now, emitted)
      shouldWakeCoordinator = false
      return null
    }

    const wasSafetyValve = state.pendingQuestion.breakerReason === 'safety_valve'
    state.pendingQuestion = null
    state.status = 'deciding'
    state.consecutiveErrorCount = 0
    state.consecutiveErrorSignature = null
    state.consecutiveStagnantSteps = 0
    if (wasSafetyValve) {
      state.safetyValveLimit = state.currentStepIndex + safetyValveLimit
    }
    state.updatedAt = now

    engine.db.transaction(() => {
      engine.db.upsertAutonomousState(state)
      engine.db.updateRunState(params.runId, 'Running', now)
      engine.db.insertBoardEntry({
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
        engine.db.appendEvent(
          params.runId,
          'run.board_updated',
          { count: engine.db.listBoardEntries(params.runId).length },
          now
        ),
        engine.db.appendEvent(params.runId, 'run.lifecycle', { state: 'Running' }, now),
        engine.db.appendEvent(
          params.runId,
          'autonomous.state_changed',
          { status: 'deciding', currentStepIndex: state.currentStepIndex },
          now
        )
      )
    })
    shouldWakeCoordinator = true
    return null
  })

  if (err) {
    return err
  }
  engine.broadcastEvents(emitted)
  await syncBoardMarkdownFile(engine.db, engine.sandbox.getRunDataRoot(), params.runId)
  if (shouldWakeCoordinator) {
    wakeCoordinator(params.runId)
  }
  return { ok: true, data: { resumed: shouldWakeCoordinator, stepIndex: repliedStepIndex } }
}

export async function executeAutonomousResume(args: {
  engine: WorkflowEngine
  wakeCoordinator: (runId: string) => void
  params: {
    runId: string
    cliId?: WorkflowCliId
    model?: string | null
    effort?: WorkflowEffort
    followUp?: string | null
  }
}): Promise<WorkflowMutationResult<{ resumed: boolean; stepIndex: number }>> {
  const { engine, wakeCoordinator, params } = args
  const emitted: WorkflowEventRecord[] = []
  const followUp = params.followUp?.trim() || null
  let stepIndex = 0
  let syncBoard = false
  const err = await engine.withRunLock(params.runId, () => {
    const run = engine.db.getRun(params.runId)
    if (!run) {
      return failMutation('RUN_NOT_FOUND', `Run ${params.runId} not found`)
    }
    if (run.spec.orchestrationMode !== 'autonomous') {
      return failMutation('INVALID_STATE_TRANSITION', '该会话不是全自动推进模式。')
    }
    const state = engine.db.getAutonomousState(params.runId)
    if (!state) {
      return failMutation('INVALID_STATE_TRANSITION', '当前任务没有可继续的主控状态。')
    }
    const terminal =
      state.status === 'finished' ||
      state.status === 'cancelled' ||
      run.state === 'Completed' ||
      run.state === 'Cancelled'
    if (terminal) {
      if (!followUp) {
        return failMutation('SCHEMA_VALIDATION_FAILED', '任务已结束。请补充新的要求后再继续。')
      }
      stepIndex = commitAutonomousFollowUpInTx({
        db: engine.db,
        run,
        state,
        message: followUp,
        now: new Date().toISOString(),
        emitted
      })
      syncBoard = true
      return null
    }
    if (state.status !== 'paused') {
      return failMutation('INVALID_STATE_TRANSITION', '当前任务未处于暂停状态。')
    }
    stepIndex = commitAutonomousResumeOrRetryInTx({
      db: engine.db,
      run,
      state,
      cliId: params.cliId,
      model: params.model,
      effort: params.effort,
      clearFailure: false,
      now: new Date().toISOString(),
      emitted
    })
    return null
  })
  if (err) {
    return err
  }
  engine.broadcastEvents(emitted)
  if (syncBoard) {
    await syncBoardMarkdownFile(engine.db, engine.sandbox.getRunDataRoot(), params.runId)
  }
  wakeCoordinator(params.runId)
  return { ok: true, data: { resumed: true, stepIndex } }
}

export async function executeAutonomousRetry(args: {
  engine: WorkflowEngine
  wakeCoordinator: (runId: string) => void
  params: {
    runId: string
    cliId?: WorkflowCliId
    model?: string | null
    effort?: WorkflowEffort
  }
}): Promise<WorkflowMutationResult<{ retried: boolean; stepIndex: number }>> {
  const { engine, wakeCoordinator, params } = args
  const emitted: WorkflowEventRecord[] = []
  let stepIndex = 0
  const err = await engine.withRunLock(params.runId, () => {
    const run = engine.db.getRun(params.runId)
    if (!run) {
      return failMutation('RUN_NOT_FOUND', `Run ${params.runId} not found`)
    }
    const state = engine.db.getAutonomousState(params.runId)
    const canRetry =
      state &&
      state.status !== 'waiting_user_reply' &&
      (state.status === 'failed' || run.state === 'Failed' || run.state === 'Blocked')
    if (!canRetry) {
      return failMutation('INVALID_STATE_TRANSITION', '当前任务不处于可重试的失败状态。')
    }
    stepIndex = commitAutonomousResumeOrRetryInTx({
      db: engine.db,
      run,
      state,
      cliId: params.cliId,
      model: params.model,
      effort: params.effort,
      clearFailure: true,
      now: new Date().toISOString(),
      emitted
    })
    return null
  })
  if (err) {
    return err
  }
  engine.broadcastEvents(emitted)
  wakeCoordinator(params.runId)
  return { ok: true, data: { retried: true, stepIndex } }
}
