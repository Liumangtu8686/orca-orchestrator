import { rm } from 'node:fs/promises'
import type {
  NodeRuntimeRecord,
  WorkflowEventRecord,
  WorkflowMutationHeader,
  WorkflowMutationResult,
  WorkflowRunRecord
} from '../../../../shared/workflow/workflow-types'
import type { WorkflowEngine } from './workflow-engine'
import { checkMutationHeaderGuards, failMutation } from './workflow-interventions'
import { getRunBoardPaths } from './workflow-run-board'

export async function executeCancelRun(
  engine: WorkflowEngine,
  params: { runId: string; idempotencyKey: string; reason?: string }
): Promise<WorkflowMutationResult<{ cancelledNodes: string[] }>> {
  const run = engine.db.getRun(params.runId)
  if (!run) {
    return failMutation('RUN_NOT_FOUND', `Run ${params.runId} not found`)
  }
  const cancelledNodes: string[] = []
  const emitted: WorkflowEventRecord[] = []
  await engine.withRunLock(params.runId, () => {
    const now = new Date().toISOString()
    engine.db.transaction(() => {
      engine.db.updateRunState(params.runId, 'Cancelled', now)
      emitted.push(
        engine.db.appendEvent(
          params.runId,
          'run.lifecycle',
          { state: 'Cancelled', reason: params.reason ?? 'cancelled' },
          now
        )
      )
      for (const node of engine.db.listNodes(params.runId)) {
        let changed = false
        if (node.pendingRunIntent !== 'none') {
          node.pendingRunIntent = 'none'
          changed = true
        }
        // P0-4: Abort pre-spawn Running nodes that have no OS handle yet.
        if (node.status === 'Running' && !engine.getActiveExecution(params.runId, node.nodeId)) {
          const prev = node.status
          node.activeExecutionId = null
          node.status = 'Error'
          node.lastError = {
            code: 'RUNTIME_RESTART_INTERRUPTED',
            message: 'Run cancelled before spawn',
            recoverable: true
          }
          node.finishedAt = now
          engine.recordStatusTransition(node, prev, 'run_cancelled_pre_spawn', now, emitted)
          changed = false
        }
        if (changed) {
          engine.db.upsertNode(node, now)
        }
      }
    })
  })
  engine.broadcastEvents(emitted)

  for (const node of engine.db.listNodes(params.runId)) {
    const active = engine.getActiveExecution(params.runId, node.nodeId)
    if (active) {
      active.interruptMode = 'cancel'
      cancelledNodes.push(node.nodeId)
      await active.handle.terminate('cancel')
      await active.settled
    }
  }
  if (run.spec.orchestrationMode === 'autonomous') {
    await engine.cancelAutonomousCoordinator(params.runId)
  }
  return { ok: true, data: { cancelledNodes } }
}

export async function executeApproveNode(
  engine: WorkflowEngine,
  params: WorkflowMutationHeader & { expectedManifestId?: string }
): Promise<WorkflowMutationResult<{ approvedPhase: string }>> {
  const emitted: WorkflowEventRecord[] = []
  let approvedPhase = ''
  let updatedNode: NodeRuntimeRecord | undefined
  const err = await engine.withRunLock(params.runId, () => {
    const run = engine.db.getRun(params.runId)
    const node = engine.db.getNode(params.runId, params.nodeId)
    if (!run) {
      return failMutation('RUN_NOT_FOUND', `Run ${params.runId} not found`)
    }
    if (!node) {
      return failMutation('NODE_NOT_FOUND', `Node ${params.nodeId} not found`)
    }
    const guard = checkMutationHeaderGuards(params, node)
    if (guard) {
      return guard
    }
    if (node.status !== 'WaitingApproval') {
      return failMutation(
        'INVALID_STATE_TRANSITION',
        `Node is ${node.status}, not WaitingApproval`,
        false,
        node
      )
    }
    const now = new Date().toISOString()
    if (node.approvalPhase === 'pre_run') {
      approvedPhase = 'pre_run'
      engine.db.transaction(() => {
        node.approvalPhase = null
        node.pendingRunIntent = 'queued_start'
        node.revision += 1
        engine.db.upsertNode(node, now)
      })
      updatedNode = { ...node }
      return null
    }
    if (node.approvalPhase === 'post_run') {
      if (
        !params.expectedManifestId ||
        params.expectedManifestId !== node.pendingApprovalManifestId
      ) {
        return failMutation(
          'MANIFEST_SUPERSEDED',
          'expectedManifestId missing or mismatched',
          false,
          node
        )
      }
      approvedPhase = 'post_run'
      engine.db.transaction(() => {
        const prev = node.status
        node.status = 'Done'
        node.approvalPhase = null
        node.pendingApprovalManifestId = null
        node.finishedAt = now
        engine.recordStatusTransition(node, prev, 'approved_post_run', now, emitted)
        engine.updateRunLifecycleInTx(run, now, emitted)
      })
      updatedNode = { ...node }
      return null
    }
    return failMutation('INVALID_STATE_TRANSITION', 'Unknown approvalPhase', false, node)
  })
  if (err) {
    return err
  }
  engine.broadcastEvents(emitted)
  await engine.pumpScheduler(params.runId)
  return {
    ok: true,
    node: engine.db.getNode(params.runId, params.nodeId) ?? updatedNode,
    data: { approvedPhase }
  }
}

export async function executePauseNode(
  engine: WorkflowEngine,
  params: WorkflowMutationHeader & { reason?: string }
): Promise<WorkflowMutationResult<{ paused: boolean }>> {
  const opId = `op_pause_${params.idempotencyKey}`
  const acquired = await engine.withRunLock(params.runId, () => {
    const node = engine.db.getNode(params.runId, params.nodeId)
    if (!node) {
      return failMutation('NODE_NOT_FOUND', `Node ${params.nodeId} not found`)
    }
    const guard = checkMutationHeaderGuards(params, node)
    if (guard) {
      return guard
    }
    if (node.status !== 'Running') {
      return failMutation(
        'INVALID_STATE_TRANSITION',
        `Cannot pause node in state ${node.status}`,
        false,
        node
      )
    }
    if (!engine.tryAcquireNodeOp(params.runId, params.nodeId, opId)) {
      return failMutation(
        'REVISION_CONFLICT',
        'Another control operation is already in flight on this node',
        true,
        node
      )
    }
    return null
  })
  if (acquired) {
    return acquired
  }
  try {
    const active = engine.getActiveExecution(params.runId, params.nodeId)
    if (!active) {
      return failMutation('INVALID_STATE_TRANSITION', 'No active execution handle found', true)
    }
    active.interruptMode = 'pause'
    const proof = await active.handle.terminate('pause')
    if (proof === 'unproven') {
      return failMutation(
        'PROCESS_TEARDOWN_TIMEOUT',
        'Failed to prove process tree exited during pause',
        true
      )
    }
    await active.settled
    const refreshed = engine.db.getNode(params.runId, params.nodeId)!
    return { ok: true, node: refreshed, data: { paused: refreshed.status === 'Paused' } }
  } finally {
    engine.releaseNodeOp(params.runId, params.nodeId, opId)
  }
}

export async function executeResumeNode(
  engine: WorkflowEngine,
  params: WorkflowMutationHeader & { acknowledgeUnverifiedWorkspace?: boolean }
): Promise<WorkflowMutationResult<{ queued: boolean }>> {
  const err = await engine.withRunLock(params.runId, () => {
    const node = engine.db.getNode(params.runId, params.nodeId)
    if (!node) {
      return failMutation('NODE_NOT_FOUND', `Node ${params.nodeId} not found`)
    }
    const guard = checkMutationHeaderGuards(params, node)
    if (guard) {
      return guard
    }
    if (engine.hasActiveNodeOp(params.runId, params.nodeId)) {
      return failMutation(
        'REVISION_CONFLICT',
        'Another control operation is currently mutating this node',
        true,
        node
      )
    }
    if (node.status !== 'Paused') {
      return failMutation(
        'INVALID_STATE_TRANSITION',
        `Cannot resume node in state ${node.status}`,
        false,
        node
      )
    }
    if (
      node.workspaceIntegrity === 'unverified_interrupted' &&
      !params.acknowledgeUnverifiedWorkspace
    ) {
      return failMutation(
        'WORKSPACE_UNVERIFIED',
        'Pass acknowledgeUnverifiedWorkspace=true or run retry',
        true,
        node
      )
    }
    const now = new Date().toISOString()
    engine.db.transaction(() => {
      node.pendingRunIntent = 'queued_resume'
      node.revision += 1
      engine.db.upsertNode(node, now)
    })
    return null
  })
  if (err) {
    return err
  }
  await engine.pumpScheduler(params.runId)
  return {
    ok: true,
    node: engine.db.getNode(params.runId, params.nodeId) ?? undefined,
    data: { queued: true }
  }
}

type RunDiskCleanup = {
  runId: string
  repoPath: string | null
  runDir: string
  nodes: {
    nodeId: string
    attemptSeq: number
    worktreePath: string
    worktreeBranch: string | null
    workspaceKind: 'git_worktree' | 'ephemeral_dir'
  }[]
}

/** Worktree teardown and artifact removal touch the disk. The delete RPC returns after SQLite commit. */
function scheduleRunDiskCleanup(engine: WorkflowEngine, jobs: readonly RunDiskCleanup[]): void {
  if (jobs.length === 0) {
    return
  }
  void Promise.all(
    jobs.map(async (job) => {
      await Promise.all(
        job.nodes.map((node) =>
          engine.sandbox
            .teardownWorktreeSafely({
              repoPath: job.repoPath,
              runId: job.runId,
              nodeId: node.nodeId,
              attemptSeq: node.attemptSeq,
              worktreePath: node.worktreePath,
              worktreeBranch: node.worktreeBranch,
              workspaceKind: node.workspaceKind
            })
            .catch(() => {})
        )
      )
      await rm(job.runDir, { recursive: true, force: true }).catch(() => {})
    })
  ).catch(() => {})
}

function hasActiveRunNode(engine: WorkflowEngine, run: WorkflowRunRecord): boolean {
  if (engine.isAutonomousBusy(run.runId)) {
    return true
  }
  const nodes = engine.db.listNodes(run.runId)
  return nodes.some(
    (n) =>
      n.status === 'Running' ||
      n.pendingRunIntent !== 'none' ||
      Boolean(engine.getActiveExecution(run.runId, n.nodeId)) ||
      engine.hasActiveNodeOp(run.runId, n.nodeId)
  )
}

/** Safely deletes a non-running run (or all rounds in its thread) and associated SQLite/disk data. */
export async function executeDeleteRun(
  engine: WorkflowEngine,
  params: { runId: string; includeThread?: boolean }
): Promise<WorkflowMutationResult<{ deletedRunIds: string[] }>> {
  const root = engine.db.getRun(params.runId)
  if (!root) {
    return { ok: true, data: { deletedRunIds: [] } }
  }
  const targets = params.includeThread
    ? engine.db.listRunsByThread(root.threadId || root.runId)
    : [root]
  const orderedTargets = targets.length > 0 ? targets : [root]

  // Pass 1: validate none of the targeted runs are actively executing.
  for (const run of orderedTargets) {
    const busy = await engine.withRunLock(run.runId, () => hasActiveRunNode(engine, run))
    if (busy) {
      return failMutation(
        'INVALID_STATE_TRANSITION',
        '该会话正在运行中，请先暂停或停止后再删除。',
        true
      )
    }
  }

  // Pass 2: drop SQLite rows first. Disk teardown is scheduled after the response.
  const deletedRunIds: string[] = []
  const cleanups: RunDiskCleanup[] = []
  for (const run of orderedTargets) {
    const nodesToClean = engine.db
      .listNodes(run.runId)
      .filter((node) => Boolean(node.worktreePath))
      .map((node) => {
        const spec = run.spec.nodes.find((item) => item.nodeId === node.nodeId)
        return {
          nodeId: node.nodeId,
          attemptSeq: node.attemptSeq,
          worktreePath: node.worktreePath!,
          worktreeBranch: node.worktreeBranch,
          workspaceKind:
            spec?.workspacePolicy === 'ephemeral_dir'
              ? ('ephemeral_dir' as const)
              : ('git_worktree' as const)
        }
      })
    const { runDir } = getRunBoardPaths(engine.sandbox.getRunDataRoot(), run.runId)
    const deleteErr = await engine.withRunLock(run.runId, () => {
      if (hasActiveRunNode(engine, run)) {
        return failMutation(
          'INVALID_STATE_TRANSITION',
          '该会话正在运行中，请先暂停或停止后再删除。',
          true
        )
      }
      if (engine.db.deleteRunCascade(run.runId)) {
        deletedRunIds.push(run.runId)
      }
      return null
    })
    if (deleteErr) {
      scheduleRunDiskCleanup(engine, cleanups)
      return deleteErr
    }
    if (deletedRunIds.includes(run.runId)) {
      cleanups.push({ runId: run.runId, repoPath: run.repoPath, runDir, nodes: nodesToClean })
    }
  }
  scheduleRunDiskCleanup(engine, cleanups)
  return { ok: true, data: { deletedRunIds } }
}
