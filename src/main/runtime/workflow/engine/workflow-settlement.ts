import { collectSuccessfulOutputs } from './workflow-output-collection'
import { mergeUsageMetrics } from './workflow-usage-metrics'
import type {
  ArtifactManifest,
  NodeRuntimeRecord,
  WorkflowErrorCode,
  WorkflowEventRecord,
  WorkflowNodeSpec,
  WorkflowOperationRecord,
  WorkflowRunRecord
} from '../../../../shared/workflow/workflow-types'
import type { CliExecutionExitResult } from '../adapters/cli-adapter-types'
import type { ActiveExecutionEntry, WorkflowEngine } from './workflow-engine'
import { findNodeSpec } from './workflow-graph-helpers'
import { recordNodeCompletionToBoard } from './workflow-run-board'
import { finishBlueprintRejection, recordBlueprintExit } from '../blueprint/blueprint-settlement'

function applyInterruptTransition(
  engine: WorkflowEngine,
  run: WorkflowRunRecord,
  latest: NodeRuntimeRecord,
  mode: ActiveExecutionEntry['interruptMode'],
  now: string,
  emitted: WorkflowEventRecord[]
): boolean {
  const prevStatus = latest.status
  if (mode === 'pause') {
    latest.status = 'Paused'
    latest.workspaceIntegrity = 'unverified_interrupted'
    engine.recordStatusTransition(latest, prevStatus, 'pause_confirmed', now, emitted)
    return true
  }
  if (mode === 'skip') {
    latest.status = 'Skipped'
    latest.finishedAt = now
    engine.recordStatusTransition(latest, prevStatus, 'skip_cancel_confirmed', now, emitted)
    return true
  }
  if (mode === 'retry') {
    latest.workspaceIntegrity = 'isolated_dirty'
    engine.db.upsertNode(latest, now)
    return false
  }
  if (mode === 'cancel') {
    latest.status = 'Error'
    latest.workspaceIntegrity = 'unverified_interrupted'
    latest.lastError = {
      code: 'RUNTIME_RESTART_INTERRUPTED',
      message: 'Run cancelled by user',
      recoverable: true
    }
    latest.finishedAt = now
    engine.recordStatusTransition(latest, prevStatus, 'run_cancelled', now, emitted)
    return false
  }
  // mode === 'inject_interrupt'
  latest.workspaceIntegrity = 'unverified_interrupted'
  const queued = engine.db
    .listInjections(run.runId, latest.nodeId, latest.attemptSeq)
    .filter((i) => i.status === 'queued')
  const autoResume = queued.some((i) => i.autoResumeOnInterrupted)
  latest.status = 'Paused'
  if (autoResume) {
    latest.pendingRunIntent = 'queued_inject'
  }
  engine.recordStatusTransition(
    latest,
    prevStatus,
    autoResume ? 'inject_interrupted_auto_resume' : 'inject_interrupted_paused_unverified',
    now,
    emitted
  )
  return true
}

function applySuccessTransition(
  engine: WorkflowEngine,
  run: WorkflowRunRecord,
  spec: WorkflowNodeSpec,
  latest: NodeRuntimeRecord,
  entry: ActiveExecutionEntry,
  exit: CliExecutionExitResult,
  collected: { manifest: ArtifactManifest; manifestPath: string } | null,
  now: string,
  emitted: WorkflowEventRecord[]
): boolean {
  const prevStatus = latest.status
  if (run.mode === 'single_chat') {
    engine.db.insertChatTurn({
      runId: run.runId,
      nodeId: latest.nodeId,
      attemptSeq: latest.attemptSeq,
      subTurnSeq: entry.subTurnSeq,
      userMessage: entry.currentUserMessage ?? latest.promptOverride ?? spec.prompt,
      assistantSummary: exit.assistantSummary,
      turnKind: 'chat',
      usage: {
        inputTokens: exit.usage.inputTokens,
        outputTokens: exit.usage.outputTokens,
        cachedInputTokens: exit.usage.cachedInputTokens ?? null,
        contextUsedTokens: latest.usage.contextUsedTokens ?? null,
        contextWindowTokens: latest.usage.contextWindowTokens ?? null,
        durationMs: exit.usage.durationMs
      },
      createdAt: now
    })
  }
  // Single linearization point: re-check queued injections inside the commit transaction.
  const queuedNow = engine.db
    .listInjections(run.runId, latest.nodeId, latest.attemptSeq)
    .filter((i) => i.status === 'queued')
  if (queuedNow.length > 0) {
    latest.workspaceIntegrity = 'modified_clean_exit'
    latest.status = 'Paused'
    latest.pendingRunIntent = 'queued_inject'
    engine.recordStatusTransition(
      latest,
      prevStatus,
      'graceful_turn_boundary_continue',
      now,
      emitted
    )
    return true
  }
  if (!collected) {
    return false
  }
  const staleUpstream = latest.consumedInputs.some((ref) => {
    if (!ref.manifestId) {
      return false
    }
    return engine.db.getManifest(ref.manifestId)?.superseded === true
  })
  if (staleUpstream) {
    latest.status = 'Error'
    latest.lastError = {
      code: 'MANIFEST_SUPERSEDED',
      message: 'Upstream manifest superseded during execution',
      recoverable: true
    }
    latest.finishedAt = now
    engine.recordStatusTransition(latest, prevStatus, 'upstream_superseded', now, emitted)
    return false
  }

  engine.db.saveManifest(collected.manifest)
  latest.workspaceIntegrity = 'modified_clean_exit'
  latest.currentManifestId = collected.manifest.manifestId
  latest.changedFileCount = collected.manifest.changedFiles.length
  emitted.push(
    engine.db.appendEvent(
      run.runId,
      'node.artifact_ready',
      {
        nodeId: latest.nodeId,
        attemptSeq: latest.attemptSeq,
        manifestId: collected.manifest.manifestId,
        manifestPath: collected.manifestPath,
        changedFileCount: collected.manifest.changedFiles.length
      },
      now
    )
  )
  if (spec.approvalPolicy === 'after_run' || spec.approvalPolicy === 'both') {
    latest.status = 'WaitingApproval'
    latest.approvalPhase = 'post_run'
    latest.pendingApprovalManifestId = collected.manifest.manifestId
    engine.recordStatusTransition(latest, prevStatus, 'post_run_approval_required', now, emitted)
  } else {
    latest.status = 'Done'
    latest.finishedAt = now
    engine.recordStatusTransition(latest, prevStatus, 'exec_succeeded', now, emitted)
  }
  return true
}

function applyFailureTransition(
  engine: WorkflowEngine,
  latestRun: WorkflowRunRecord,
  latest: NodeRuntimeRecord,
  exit: CliExecutionExitResult,
  spec: WorkflowNodeSpec,
  entry: ActiveExecutionEntry,
  now: string,
  emitted: WorkflowEventRecord[]
): boolean {
  if (
    latestRun.mode === 'single_chat' &&
    exit.usedNativeSession &&
    !exit.timedOut &&
    !exit.cancelled &&
    !exit.authBlocked
  ) {
    // Native CLI session resume failed (e.g. pruned/missing session): clear nativeSessionId,
    // restore delivered messages back to queued, and retry once with structured sliding window.
    const prev = latest.status
    latest.nativeSessionId = null
    latest.status = 'Paused'
    latest.pendingRunIntent = 'queued_inject'
    if (entry.deliveredInjectionIds.length > 0) {
      const deliveredSet = new Set(entry.deliveredInjectionIds)
      for (const inj of engine.db.listInjections(
        latestRun.runId,
        latest.nodeId,
        latest.attemptSeq
      )) {
        if (deliveredSet.has(inj.injectionId) && inj.status === 'acknowledged') {
          inj.status = 'queued'
          inj.updatedAt = now
          engine.db.upsertInjection(inj)
        }
      }
    }
    engine.recordStatusTransition(latest, prev, 'native_session_fallback_window', now, emitted)
    return true
  }

  const prev = latest.status
  latest.status = 'Error'
  latest.workspaceIntegrity = 'unverified_interrupted'
  const stderrTail = exit.rawStderrTail.trim().slice(-600)
  const stdoutTail = exit.rawStdoutTail.trim().slice(-600)
  const failureDetail = stderrTail || stdoutTail
  latest.lastError = {
    code: exit.timedOut ? 'PROCESS_TEARDOWN_TIMEOUT' : 'INTERNAL_ERROR',
    message: exit.silentTimedOut
      ? '任务长时间无任何输出（疑似假死），已自动中止'
      : exit.timedOut
        ? 'Node execution timed out'
        : spec.cliId === 'shell'
          ? `命令退出码 ${exit.exitCode}${failureDetail ? `:\n${failureDetail}` : ''}`
          : `CLI exited with code ${exit.exitCode}: ${exit.rawStderrTail.slice(-300)}`,
    recoverable: true
  }
  latest.finishedAt = now
  engine.recordStatusTransition(
    latest,
    prev,
    exit.timedOut ? 'timeout' : 'exit_nonzero',
    now,
    emitted
  )
  return true
}

async function publishCompletionBoard(
  engine: WorkflowEngine,
  run: WorkflowRunRecord,
  nodeId: string,
  spec: WorkflowNodeSpec,
  exit: CliExecutionExitResult,
  normalSuccess: boolean,
  collected: { manifest: ArtifactManifest; manifestPath: string } | null
): Promise<void> {
  if (normalSuccess && collected && run.mode === 'dag_workflow' && engine.db.isOpen()) {
    const settledNode = engine.db.getNode(run.runId, nodeId)
    if (
      settledNode &&
      (settledNode.status === 'Done' || settledNode.status === 'WaitingApproval')
    ) {
      const boardEvent = await recordNodeCompletionToBoard({
        db: engine.db,
        runDataRoot: engine.sandbox.getRunDataRoot(),
        run,
        spec,
        manifest: collected.manifest,
        fullAssistantText: exit.fullAssistantText ?? exit.assistantSummary,
        now: new Date().toISOString()
      })
      if (boardEvent && engine.db.isOpen()) {
        engine.broadcastEvents([boardEvent])
      }
    }
  }
}

async function commitExecutionExit(
  engine: WorkflowEngine,
  run: WorkflowRunRecord,
  nodeId: string,
  executionId: string,
  op: WorkflowOperationRecord,
  entry: ActiveExecutionEntry,
  exit: CliExecutionExitResult,
  spec: WorkflowNodeSpec,
  normalSuccess: boolean,
  collected: { manifest: ArtifactManifest; manifestPath: string } | null,
  emitted: WorkflowEventRecord[]
): Promise<boolean> {
  let shouldRepump = false
  await engine.withRunLock(run.runId, () => {
    const latestRun = engine.db.getRun(run.runId)
    const latest = engine.db.getNode(run.runId, nodeId)
    if (!latestRun || !latest || latest.activeExecutionId !== executionId) {
      return
    }
    const now = new Date().toISOString()
    engine.db.transaction(() => {
      latest.activeExecutionId = null
      mergeUsageMetrics(latest, exit, spec)
      op.phase = exit.exitProof === 'unproven' ? 'failed' : 'verified'
      op.updatedAt = now
      engine.db.upsertOperation(op)

      // P0-2: Check exit proof FIRST before applying any interrupt transition!
      if (
        entry.interruptMode === 'none' &&
        recordBlueprintExit(engine, latestRun, latest, exit, collected, now, emitted)
      ) {
        shouldRepump = true
      } else if (exit.exitProof === 'unproven') {
        const prev = latest.status
        latest.status = 'Error'
        latest.workspaceIntegrity = 'isolated_dirty'
        latest.lastError = {
          code: 'PROCESS_TEARDOWN_TIMEOUT',
          message: 'Process tree exit could not be verified; sandbox isolated.',
          recoverable: true
        }
        latest.finishedAt = now
        engine.recordStatusTransition(latest, prev, 'exit_unproven', now, emitted)
        shouldRepump = true // P1-6: release slot and schedule independent queued siblings
      } else if (entry.interruptMode !== 'none') {
        shouldRepump = applyInterruptTransition(
          engine,
          latestRun,
          latest,
          entry.interruptMode,
          now,
          emitted
        )
      } else if (exit.authBlocked) {
        const prev = latest.status
        latest.status = 'Error'
        latest.lastError = {
          code: 'CLI_UNAVAILABLE',
          message: exit.authMessage ?? 'CLI requires authentication',
          recoverable: true
        }
        latest.finishedAt = now
        engine.recordStatusTransition(latest, prev, 'cli_auth_blocked', now, emitted)
        shouldRepump = true
      } else if (!normalSuccess) {
        shouldRepump = applyFailureTransition(
          engine,
          latestRun,
          latest,
          exit,
          spec,
          entry,
          now,
          emitted
        )
      } else {
        shouldRepump = applySuccessTransition(
          engine,
          latestRun,
          spec,
          latest,
          entry,
          exit,
          collected,
          now,
          emitted
        )
      }
      engine.updateRunLifecycleInTx(latestRun, now, emitted)
    })
  })

  return shouldRepump
}

export async function settleExecutionExit(
  engine: WorkflowEngine,
  run: WorkflowRunRecord,
  nodeId: string,
  executionId: string,
  op: WorkflowOperationRecord,
  entry: ActiveExecutionEntry,
  exit: CliExecutionExitResult
): Promise<void> {
  engine.clearActiveExecution(run.runId, nodeId, executionId)

  const spec = findNodeSpec(run, nodeId)
  const preNode = engine.db.getNode(run.runId, nodeId)
  if (!spec || !preNode || preNode.activeExecutionId !== executionId) {
    return
  }

  const normalSuccess =
    entry.interruptMode === 'none' &&
    exit.exitCode === 0 &&
    !exit.timedOut &&
    !exit.cancelled &&
    !exit.authBlocked &&
    exit.exitProof !== 'unproven'

  let collected: { manifest: ArtifactManifest; manifestPath: string } | null = null
  const pendingBefore = engine.db
    .listInjections(run.runId, nodeId, preNode.attemptSeq)
    .filter((i) => i.status === 'queued')

  const collectBlueprintFailure = Boolean(
    run.blueprintState && entry.interruptMode === 'none' && exit.exitProof !== 'unproven'
  )
  if ((normalSuccess || collectBlueprintFailure) && pendingBefore.length === 0) {
    try {
      collected = await collectSuccessfulOutputs(engine, run, nodeId, preNode, spec, exit)
    } catch (error) {
      if (normalSuccess) {
        await settleLaunchFailure(engine, run.runId, nodeId, executionId, op, error)
        return
      }
    }
  }

  const emitted: WorkflowEventRecord[] = []
  const shouldRepump = await commitExecutionExit(
    engine,
    run,
    nodeId,
    executionId,
    op,
    entry,
    exit,
    spec,
    normalSuccess,
    collected,
    emitted
  )

  if (!engine.db.isOpen()) {
    return
  }
  // Broadcast status/lifecycle events immediately in commit seq order BEFORE async board markdown I/O.
  engine.broadcastEvents(emitted)

  if (run.blueprintState) {
    await finishBlueprintRejection(engine, run.runId, nodeId)
  }

  await publishCompletionBoard(engine, run, nodeId, spec, exit, normalSuccess, collected)

  if (shouldRepump && engine.db.isOpen()) {
    await engine.pumpScheduler(run.runId)
  }
  if (run.spec.orchestrationMode === 'autonomous' && engine.db.isOpen()) {
    await engine.notifyAutonomousNodeSettled(run.runId)
  }
}

export async function settleLaunchFailure(
  engine: WorkflowEngine,
  runId: string,
  nodeId: string,
  executionId: string,
  op: WorkflowOperationRecord,
  error: unknown
): Promise<void> {
  if (!engine.db.isOpen()) {
    return
  }
  const rawMsg = error instanceof Error ? error.message : String(error)
  const code = (/^([A-Z_]+):/.exec(rawMsg)?.[1] ?? 'INTERNAL_ERROR') as WorkflowErrorCode
  const emitted: WorkflowEventRecord[] = []
  await engine.withRunLock(runId, () => {
    if (!engine.db.isOpen()) {
      return
    }
    const run = engine.db.getRun(runId)
    const node = engine.db.getNode(runId, nodeId)
    if (!run || !node || node.activeExecutionId !== executionId) {
      return
    }
    const now = new Date().toISOString()
    engine.db.transaction(() => {
      const prev = node.status
      node.activeExecutionId = null
      node.status = 'Error'
      node.lastError = { code, message: rawMsg, recoverable: true }
      node.finishedAt = now
      op.phase = 'failed'
      op.detail = rawMsg
      op.updatedAt = now
      engine.db.upsertOperation(op)
      engine.recordStatusTransition(node, prev, 'launch_or_collect_failed', now, emitted)
      recordBlueprintExit(
        engine,
        run,
        node,
        {
          exitCode: 1,
          timedOut: false,
          cancelled: false,
          authBlocked: false,
          exitProof: 'verified_root_only',
          assistantSummary: rawMsg,
          rawStdoutTail: '',
          rawStderrTail: rawMsg,
          nativeSessionId: null,
          usedNativeSession: false,
          usage: { inputTokens: null, outputTokens: null, durationMs: 0 }
        },
        null,
        now,
        emitted
      )
      engine.updateRunLifecycleInTx(run, now, emitted)
    })
  })
  engine.broadcastEvents(emitted)
  if (engine.db.getRun(runId)?.blueprintState) {
    await finishBlueprintRejection(engine, runId, nodeId)
  }
  await engine.pumpScheduler(runId)
  const latestRun = engine.db.isOpen() ? engine.db.getRun(runId) : null
  if (latestRun?.spec.orchestrationMode === 'autonomous') {
    await engine.notifyAutonomousNodeSettled(runId)
  }
}
