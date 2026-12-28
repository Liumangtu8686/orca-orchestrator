import { stat } from 'node:fs/promises'
import type {
  WorkflowMutationResult,
  WorkflowRunSnapshot,
  WorkflowEventRecord,
  WorkflowSessionSpec,
  WorkflowRunRecord
} from '#shared/workflow/workflow-types'
import {
  normalizeWorkflowSessionSpec,
  validateWorkflowSessionSpec,
  specRequiresGitRepo
} from '#shared/workflow/workflow-validation'
import type { AutonomousCoordinator } from '../autonomous/autonomous-coordinator'
import type { WorkflowEngine } from './workflow-engine'
import {
  createInitialNodeRecord,
  injectPreviousRoundSummaryIntoFirstStage
} from './workflow-graph-helpers'
import { inheritBoardFromPreviousRoundInTx, syncBoardMarkdownFile } from './workflow-run-board'
import { failMutation } from './workflow-interventions'

export async function createWorkflowRun(
  engine: WorkflowEngine,
  autonomous: AutonomousCoordinator,
  readSnapshot: (runId: string) => WorkflowRunSnapshot | null,
  rawInput: Parameters<typeof normalizeWorkflowSessionSpec>[0]
): Promise<WorkflowMutationResult<{ snapshot: WorkflowRunSnapshot }>> {
  const normalized = normalizeWorkflowSessionSpec(rawInput)
  const validated = validateWorkflowSessionSpec(normalized, {
    registeredCustomRefs: engine.adapters.getRegisteredCustomRefs()
  })
  if (!validated.ok) {
    return failMutation('SCHEMA_VALIDATION_FAILED', validated.errors.join('; '))
  }

  const requiresGit = specRequiresGitRepo(validated.spec)
  let baseCommitSha: string | null = validated.spec.baseCommitSha ?? null
  if (requiresGit) {
    if (!baseCommitSha) {
      try {
        baseCommitSha = await engine.sandbox.resolveCommitSha(
          validated.spec.repoPath!,
          validated.spec.baseRef!
        )
      } catch (err) {
        return failMutation(
          'SCHEMA_VALIDATION_FAILED',
          `Failed to resolve baseRef "${validated.spec.baseRef}": ${String(err)}`
        )
      }
    }
  } else if (validated.spec.repoPath) {
    const st = await stat(validated.spec.repoPath).catch(() => null)
    if (!st || !st.isDirectory()) {
      return failMutation(
        'SCHEMA_VALIDATION_FAILED',
        `repoPath is not an existing directory: ${validated.spec.repoPath}`
      )
    }
  }
  const now = new Date().toISOString()
  const threadId = validated.spec.threadId ?? validated.spec.runId
  const events: WorkflowEventRecord[] = []
  let createdRunId = validated.spec.runId
  let inheritedBoardCount = 0

  engine.db.transaction(() => {
    const prevRuns = validated.spec.threadId ? engine.db.listRunsByThread(threadId) : []
    const maxExistingRound = prevRuns.reduce((max, r) => Math.max(max, r.roundIndex), 0)
    const roundIndex =
      prevRuns.length > 0
        ? Math.max(validated.spec.roundIndex ?? 1, maxExistingRound + 1)
        : (validated.spec.roundIndex ?? 1)
    let frozenSpec: WorkflowSessionSpec = {
      ...validated.spec,
      threadId,
      roundIndex,
      ...(baseCommitSha ? { baseCommitSha } : {})
    }
    if (frozenSpec.mode === 'dag_workflow' && prevRuns.length > 0) {
      frozenSpec = injectPreviousRoundSummaryIntoFirstStage(engine.db, prevRuns.at(-1)!, frozenSpec)
    }
    const run: WorkflowRunRecord = {
      runId: frozenSpec.runId,
      sessionId: frozenSpec.sessionId,
      threadId,
      roundIndex,
      title: frozenSpec.title,
      mode: frozenSpec.mode,
      repoPath: frozenSpec.repoPath,
      baseRef: frozenSpec.baseRef,
      baseCommitSha,
      concurrencyLimit: frozenSpec.concurrencyLimit,
      state: 'Created',
      spec: frozenSpec,
      createdAt: now,
      updatedAt: now
    }
    createdRunId = run.runId
    engine.db.insertRun(run)
    for (const n of frozenSpec.nodes) {
      engine.db.upsertNode(createInitialNodeRecord(run.runId, n.nodeId), now)
    }
    if (frozenSpec.orchestrationMode === 'autonomous') {
      engine.db.upsertAutonomousState(autonomous.createInitialState(run.runId, now))
    }
    if (frozenSpec.mode === 'dag_workflow' && prevRuns.length > 0) {
      inheritedBoardCount = inheritBoardFromPreviousRoundInTx({
        db: engine.db,
        prevRun: prevRuns.at(-1)!,
        newRunId: run.runId,
        now
      })
    }
    events.push(engine.db.appendEvent(run.runId, 'run.lifecycle', { state: 'Created' }, now))
  })
  if (inheritedBoardCount > 0) {
    await syncBoardMarkdownFile(engine.db, engine.sandbox.getRunDataRoot(), createdRunId)
  }
  engine.broadcastEvents(events)
  return { ok: true, data: { snapshot: readSnapshot(createdRunId)! } }
}

export async function startWorkflowRun(
  engine: WorkflowEngine,
  autonomous: AutonomousCoordinator,
  params: { runId: string; idempotencyKey: string }
): Promise<WorkflowMutationResult<{ state: string }>> {
  const emitted: WorkflowEventRecord[] = []
  const err = await engine.withRunLock(params.runId, () => {
    const run = engine.db.getRun(params.runId)
    if (!run) {
      return failMutation('RUN_NOT_FOUND', `Run ${params.runId} not found`)
    }
    if (run.state !== 'Created' && run.state !== 'Blocked') {
      return failMutation('INVALID_STATE_TRANSITION', `Run in state ${run.state} cannot start`)
    }
    const now = new Date().toISOString()
    engine.db.transaction(() => {
      engine.db.updateRunState(run.runId, 'Running', now)
      emitted.push(engine.db.appendEvent(run.runId, 'run.lifecycle', { state: 'Running' }, now))
    })
    return null
  })
  if (err) {
    return err
  }
  engine.broadcastEvents(emitted)
  const latestRun = engine.db.getRun(params.runId)
  await (latestRun?.spec.orchestrationMode === 'autonomous'
    ? autonomous.startRun(params.runId)
    : engine.pumpScheduler(params.runId))
  return { ok: true, data: { state: 'Running' } }
}
