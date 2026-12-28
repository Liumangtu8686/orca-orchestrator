import type {
  NodeRuntimeRecord,
  WorkflowErrorCode,
  WorkflowEventRecord,
  WorkflowMutationHeader,
  WorkflowMutationResult,
  WorkflowRunRecord
} from '../../../../shared/workflow/workflow-types'
import { generateLowercaseId } from '../../../../shared/workflow/workflow-validation'
import type { WorkflowEngine } from './workflow-engine'
import {
  findNodeSpec,
  getIncomingEdges,
  getOutgoingEdges,
  getTransitiveDescendants
} from './workflow-graph-helpers'

function workspaceKindForNode(
  run: WorkflowRunRecord,
  nodeId: string
): 'git_worktree' | 'ephemeral_dir' {
  return findNodeSpec(run, nodeId)?.workspacePolicy === 'ephemeral_dir'
    ? 'ephemeral_dir'
    : 'git_worktree'
}

export type WorkflowMutationFailure = {
  ok: false
  code: WorkflowErrorCode
  message: string
  retryable: boolean
  currentRevision?: number
  currentAttemptSeq?: number
}

export function failMutation(
  code: WorkflowErrorCode,
  message: string,
  retryable = false,
  node?: NodeRuntimeRecord
): WorkflowMutationFailure {
  return {
    ok: false,
    code,
    message,
    retryable,
    ...(node ? { currentRevision: node.revision, currentAttemptSeq: node.attemptSeq } : {})
  }
}

export function checkMutationHeaderGuards(
  header: WorkflowMutationHeader,
  node: NodeRuntimeRecord
): WorkflowMutationFailure | null {
  if (header.expectedRevision !== undefined && header.expectedRevision !== node.revision) {
    return failMutation(
      'REVISION_CONFLICT',
      `Expected revision ${header.expectedRevision}, actual ${node.revision}`,
      true,
      node
    )
  }
  if (header.expectedAttemptSeq !== undefined && header.expectedAttemptSeq !== node.attemptSeq) {
    return failMutation(
      'ATTEMPT_MISMATCH',
      `Expected attemptSeq ${header.expectedAttemptSeq}, actual ${node.attemptSeq}`,
      true,
      node
    )
  }
  return null
}

/**
 * Resets transitive descendants while keeping them sealed under `ownerOpId`.
 * Caller MUST call `engine.unsealNodes(run.runId, ownerOpId)` AFTER upstream invalidation commits (P1-5).
 */
export async function resetDownstreamSubgraphUnderSeal(
  engine: WorkflowEngine,
  run: WorkflowRunRecord,
  nodeId: string,
  resetDownstream: boolean,
  ownerOpId: string
): Promise<WorkflowMutationResult<never> | null> {
  const descendants = getTransitiveDescendants(run.spec.edges, nodeId)
  if (descendants.length === 0) {
    return null
  }
  const started = engine.db
    .listNodes(run.runId)
    .filter((n) => descendants.includes(n.nodeId) && n.status !== 'Idle')
  if (started.length === 0) {
    return null
  }
  if (!resetDownstream) {
    return failMutation(
      'DOWNSTREAM_ALREADY_STARTED',
      `Downstream nodes already started (${started.map((n) => n.nodeId).join(', ')}); pass resetDownstream=true`
    )
  }

  engine.sealNodes(run.runId, descendants, ownerOpId)
  for (const desc of started) {
    const active = engine.getActiveExecution(run.runId, desc.nodeId)
    if (active) {
      active.interruptMode = 'retry'
      const proof = await active.handle.terminate('retry')
      if (proof === 'unproven') {
        return failMutation(
          'PROCESS_TEARDOWN_TIMEOUT',
          `Could not prove exit for downstream ${desc.nodeId}`,
          true,
          desc
        )
      }
      await active.settled
    }
  }
  for (const desc of started) {
    if (desc.worktreePath) {
      await engine.sandbox.teardownWorktreeSafely({
        repoPath: run.repoPath,
        runId: run.runId,
        nodeId: desc.nodeId,
        attemptSeq: desc.attemptSeq,
        worktreePath: desc.worktreePath,
        worktreeBranch: desc.worktreeBranch,
        workspaceKind: workspaceKindForNode(run, desc.nodeId)
      })
    }
  }
  const emitted: WorkflowEventRecord[] = []
  await engine.withRunLock(run.runId, () => {
    const now = new Date().toISOString()
    engine.db.transaction(() => {
      for (const descId of descendants) {
        const dNode = engine.db.getNode(run.runId, descId)
        if (!dNode) {
          continue
        }
        if (dNode.currentManifestId) {
          engine.db.markManifestSuperseded(dNode.currentManifestId)
        }
        const prev = dNode.status
        dNode.status = 'Idle'
        dNode.approvalPhase = null
        dNode.activeExecutionId = null
        dNode.pendingRunIntent = 'none'
        dNode.worktreePath = null
        dNode.worktreeBranch = null
        dNode.currentManifestId = null
        dNode.pendingApprovalManifestId = null
        dNode.consumedInputs = []
        dNode.lastError = null
        dNode.finishedAt = null
        engine.recordStatusTransition(dNode, prev, `reset_by_upstream:${nodeId}`, now, emitted)
      }
    })
  })
  engine.broadcastEvents(emitted)
  return null
}

export async function executeForceNode(
  engine: WorkflowEngine,
  params: WorkflowMutationHeader & {
    reason?: string
    ignoreUpstreamErrors?: boolean
    useAvailableUpstreamArtifacts?: boolean
    resetDownstream?: boolean
  }
): Promise<WorkflowMutationResult<{ forced: boolean }>> {
  const opId = generateLowercaseId('op')
  let snapRun!: WorkflowRunRecord
  let snapNode!: NodeRuntimeRecord
  const preErr = await engine.withRunLock(params.runId, () => {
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
    const allowed =
      node.status === 'Idle' ||
      (node.status === 'WaitingApproval' && node.approvalPhase === 'pre_run') ||
      node.status === 'Error' ||
      node.status === 'Skipped'
    if (!allowed) {
      return failMutation(
        'INVALID_STATE_TRANSITION',
        `forceExecute not allowed in ${node.status}`,
        false,
        node
      )
    }
    if (params.ignoreUpstreamErrors === false) {
      const upErrors = getIncomingEdges(run.spec.edges, node.nodeId).some(
        (e) => engine.db.getNode(run.runId, e.from)?.status === 'Error'
      )
      if (upErrors) {
        return failMutation(
          'INVALID_STATE_TRANSITION',
          'Upstream Error and ignoreUpstreamErrors=false',
          false,
          node
        )
      }
    }
    if (!engine.tryAcquireNodeOp(run.runId, node.nodeId, opId)) {
      return failMutation(
        'REVISION_CONFLICT',
        'Another control operation is already in flight on this node',
        true,
        node
      )
    }
    snapRun = run
    snapNode = { ...node }
    return null
  })
  if (preErr) {
    return preErr
  }

  try {
    if (snapNode.status === 'Skipped') {
      const downErr = await resetDownstreamSubgraphUnderSeal(
        engine,
        snapRun,
        snapNode.nodeId,
        params.resetDownstream === true,
        opId
      )
      if (downErr) {
        return downErr
      }
    }
    if (snapNode.worktreePath) {
      await engine.sandbox.teardownWorktreeSafely({
        repoPath: snapRun.repoPath,
        runId: snapRun.runId,
        nodeId: snapNode.nodeId,
        attemptSeq: snapNode.attemptSeq,
        worktreePath: snapNode.worktreePath,
        worktreeBranch: snapNode.worktreeBranch,
        workspaceKind: workspaceKindForNode(snapRun, snapNode.nodeId)
      })
    }

    const emitted: WorkflowEventRecord[] = []
    await engine.withRunLock(snapRun.runId, () => {
      const latest = engine.db.getNode(snapRun.runId, snapNode.nodeId)!
      const now = new Date().toISOString()
      engine.db.transaction(() => {
        if (snapRun.state === 'Blocked' || snapRun.state === 'Created') {
          engine.db.updateRunState(snapRun.runId, 'Running', now)
          emitted.push(
            engine.db.appendEvent(snapRun.runId, 'run.lifecycle', { state: 'Running' }, now)
          )
        }
        latest.forced = true
        latest.approvalPhase = null
        latest.worktreePath = null
        latest.worktreeBranch = null
        latest.pendingRunIntent = 'queued_start'
        latest.revision += 1
        engine.db.upsertNode(latest, now)
      })
    })
    engine.broadcastEvents(emitted)
  } finally {
    engine.unsealNodes(snapRun.runId, opId)
    engine.releaseNodeOp(snapRun.runId, snapNode.nodeId, opId)
  }
  await engine.pumpScheduler(snapRun.runId)
  return {
    ok: true,
    node: engine.db.getNode(snapRun.runId, snapNode.nodeId) ?? undefined,
    data: { forced: true }
  }
}

export async function executeSkipNode(
  engine: WorkflowEngine,
  params: WorkflowMutationHeader & {
    reason?: string
    cancelIfRunning?: boolean
    propagateToExclusiveDownstream?: boolean
    cleanupSandbox?: boolean
  }
): Promise<WorkflowMutationResult<{ skippedNodes: string[] }>> {
  const opId = generateLowercaseId('op')
  let snapRun!: WorkflowRunRecord
  let snapNode!: NodeRuntimeRecord
  const preErr = await engine.withRunLock(params.runId, () => {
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
    if (node.status === 'Done' || node.status === 'Skipped') {
      return failMutation(
        'INVALID_STATE_TRANSITION',
        `Cannot skip terminal node (${node.status})`,
        false,
        node
      )
    }
    if (node.status === 'Running' && !params.cancelIfRunning) {
      return failMutation(
        'INVALID_STATE_TRANSITION',
        'Node is Running; pass cancelIfRunning=true',
        false,
        node
      )
    }
    if (!engine.tryAcquireNodeOp(run.runId, node.nodeId, opId)) {
      return failMutation(
        'REVISION_CONFLICT',
        'Another control operation is already in flight on this node',
        true,
        node
      )
    }
    // P1-7: Seal descendants BEFORE stopping Running node so skip propagation cannot be bypassed by early scheduling.
    if (params.propagateToExclusiveDownstream) {
      engine.sealNodes(run.runId, getTransitiveDescendants(run.spec.edges, node.nodeId), opId)
    }
    snapRun = run
    snapNode = { ...node }
    return null
  })
  if (preErr) {
    return preErr
  }

  const skippedNodes: string[] = [snapNode.nodeId]
  try {
    if (snapNode.status === 'Running') {
      const active = engine.getActiveExecution(snapRun.runId, snapNode.nodeId)
      if (active) {
        active.interruptMode = 'skip'
        const proof = await active.handle.terminate('skip')
        if (proof === 'unproven') {
          return failMutation(
            'PROCESS_TEARDOWN_TIMEOUT',
            'Exit unproven before skip',
            true,
            snapNode
          )
        }
        await active.settled
      }
    }
    const afterStop = engine.db.getNode(snapRun.runId, snapNode.nodeId)
    if (params.cleanupSandbox !== false && afterStop?.worktreePath) {
      await engine.sandbox.teardownWorktreeSafely({
        repoPath: snapRun.repoPath,
        runId: snapRun.runId,
        nodeId: snapNode.nodeId,
        attemptSeq: afterStop.attemptSeq,
        worktreePath: afterStop.worktreePath,
        worktreeBranch: afterStop.worktreeBranch,
        workspaceKind: workspaceKindForNode(snapRun, snapNode.nodeId)
      })
    }

    const emitted: WorkflowEventRecord[] = []
    await engine.withRunLock(snapRun.runId, () => {
      const now = new Date().toISOString()
      engine.db.transaction(() => {
        const latest = engine.db.getNode(snapRun.runId, snapNode.nodeId)!
        if (latest.status !== 'Skipped') {
          const prev = latest.status
          latest.status = 'Skipped'
          latest.approvalPhase = null
          latest.pendingApprovalManifestId = null
          latest.pendingRunIntent = 'none'
          latest.worktreePath = null
          latest.worktreeBranch = null
          latest.finishedAt = now
          engine.recordStatusTransition(latest, prev, params.reason ?? 'user_skip', now, emitted)
        }
        if (params.propagateToExclusiveDownstream) {
          const queue = getOutgoingEdges(snapRun.spec.edges, snapNode.nodeId).map((e) => e.to)
          while (queue.length > 0) {
            const candId = queue.shift()!
            const cand = engine.db.getNode(snapRun.runId, candId)
            if (!cand || cand.status !== 'Idle') {
              continue
            }
            const allInSkipped = getIncomingEdges(snapRun.spec.edges, candId).every(
              (e) => engine.db.getNode(snapRun.runId, e.from)?.status === 'Skipped'
            )
            if (allInSkipped) {
              cand.status = 'Skipped'
              cand.finishedAt = now
              engine.recordStatusTransition(
                cand,
                'Idle',
                `upstream_skip_propagate:${snapNode.nodeId}`,
                now,
                emitted
              )
              skippedNodes.push(candId)
              queue.push(...getOutgoingEdges(snapRun.spec.edges, candId).map((e) => e.to))
            }
          }
        }
        engine.updateRunLifecycleInTx(snapRun, now, emitted)
      })
    })
    engine.broadcastEvents(emitted)
  } finally {
    engine.unsealNodes(snapRun.runId, opId)
    engine.releaseNodeOp(snapRun.runId, snapNode.nodeId, opId)
  }
  await engine.pumpScheduler(snapRun.runId)
  return {
    ok: true,
    node: engine.db.getNode(snapRun.runId, snapNode.nodeId) ?? undefined,
    data: { skippedNodes }
  }
}

export async function executeRetryNode(
  engine: WorkflowEngine,
  params: WorkflowMutationHeader & {
    abortIfRunning?: boolean
    overridePrompt?: string
    resetDownstream?: boolean
  }
): Promise<WorkflowMutationResult<{ cleanedOldSandbox: boolean; queuedCleanupId: string | null }>> {
  const opId = generateLowercaseId('op')
  let snapRun!: WorkflowRunRecord
  let snapNode!: NodeRuntimeRecord
  const preErr = await engine.withRunLock(params.runId, () => {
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
    if (node.status === 'Idle') {
      return failMutation('INVALID_STATE_TRANSITION', 'Node is already Idle', false, node)
    }
    if (node.status === 'Running' && !params.abortIfRunning) {
      return failMutation(
        'INVALID_STATE_TRANSITION',
        'Node is Running; pass abortIfRunning=true',
        false,
        node
      )
    }
    if (!engine.tryAcquireNodeOp(run.runId, node.nodeId, opId)) {
      return failMutation(
        'REVISION_CONFLICT',
        'Another control operation is already in flight on this node',
        true,
        node
      )
    }
    snapRun = run
    snapNode = { ...node }
    return null
  })
  if (preErr) {
    return preErr
  }

  let cleanedOldSandbox = true
  let queuedCleanupId: string | null = null
  try {
    if (snapNode.status === 'Running') {
      const active = engine.getActiveExecution(snapRun.runId, snapNode.nodeId)
      if (active) {
        active.interruptMode = 'retry'
        const proof = await active.handle.terminate('retry')
        if (proof === 'unproven') {
          return failMutation(
            'PROCESS_TEARDOWN_TIMEOUT',
            'Exit unproven before retry',
            true,
            snapNode
          )
        }
        await active.settled
      }
    }
    if (snapNode.status === 'Done' || snapNode.status === 'Skipped') {
      const downErr = await resetDownstreamSubgraphUnderSeal(
        engine,
        snapRun,
        snapNode.nodeId,
        params.resetDownstream === true,
        opId
      )
      if (downErr) {
        return downErr
      }
    }

    const latestBeforeTeardown = engine.db.getNode(snapRun.runId, snapNode.nodeId)
    if (latestBeforeTeardown?.worktreePath) {
      const res = await engine.sandbox.teardownWorktreeSafely({
        repoPath: snapRun.repoPath,
        runId: snapRun.runId,
        nodeId: snapNode.nodeId,
        attemptSeq: latestBeforeTeardown.attemptSeq,
        worktreePath: latestBeforeTeardown.worktreePath,
        worktreeBranch: latestBeforeTeardown.worktreeBranch,
        workspaceKind: workspaceKindForNode(snapRun, snapNode.nodeId)
      })
      cleanedOldSandbox = res.cleaned
      queuedCleanupId = res.queuedCleanupId
    }

    const emitted: WorkflowEventRecord[] = []
    await engine.withRunLock(snapRun.runId, () => {
      const latest = engine.db.getNode(snapRun.runId, snapNode.nodeId)!
      const now = new Date().toISOString()
      engine.db.transaction(() => {
        if (latest.currentManifestId) {
          engine.db.markManifestSuperseded(latest.currentManifestId)
        }
        const prev = latest.status
        latest.status = 'Idle'
        latest.approvalPhase = null
        latest.pendingApprovalManifestId = null
        latest.currentManifestId = null
        latest.activeExecutionId = null
        latest.worktreePath = null
        latest.worktreeBranch = null
        latest.workspaceIntegrity = 'clean'
        latest.lastError = null
        latest.finishedAt = null
        if (params.overridePrompt !== undefined) {
          latest.promptOverride = params.overridePrompt
        }
        latest.pendingRunIntent = 'queued_start'
        if (
          snapRun.state === 'Blocked' ||
          snapRun.state === 'Failed' ||
          snapRun.state === 'Completed'
        ) {
          engine.db.updateRunState(snapRun.runId, 'Running', now)
          emitted.push(
            engine.db.appendEvent(snapRun.runId, 'run.lifecycle', { state: 'Running' }, now)
          )
        }
        engine.recordStatusTransition(latest, prev, 'retry_clean_sandbox', now, emitted)
      })
    })
    engine.broadcastEvents(emitted)
  } finally {
    // P1-5: Unseal descendants ONLY AFTER upstream invalidation & Idle reset committed!
    engine.unsealNodes(snapRun.runId, opId)
    engine.releaseNodeOp(snapRun.runId, snapNode.nodeId, opId)
  }
  await engine.pumpScheduler(snapRun.runId)
  return {
    ok: true,
    node: engine.db.getNode(snapRun.runId, snapNode.nodeId) ?? undefined,
    data: { cleanedOldSandbox, queuedCleanupId }
  }
}
