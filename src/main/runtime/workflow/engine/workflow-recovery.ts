import { access } from 'node:fs/promises'
import type { WorkflowEventRecord } from '../../../../shared/workflow/workflow-types'
import { generateLowercaseId } from '../../../../shared/workflow/workflow-validation'
import type { WorkflowDb } from '../db/workflow-db'
import type { NodeSandboxManager } from '../sandbox/node-sandbox-manager'
import { reclaimWorkflowSandboxes } from '../sandbox/sandbox-gc'
import type { WorkflowEngine } from './workflow-engine'

/** 5-category crash cold recovery executed on runtime startup. */
export async function recoverWorkflowOnStartup(
  db: WorkflowDb,
  sandbox: NodeSandboxManager,
  engine: WorkflowEngine
): Promise<{ recoveredNodes: number; drainedCleanups: number; recoveredReceipts: number }> {
  let recoveredNodes = 0
  const now = new Date().toISOString()

  // 0. Resolve any in-flight mutation receipts stranded by a crash.
  const recoveredReceipts = db.recoverPendingReceiptsOnStartup()

  // 1. Reconcile unfinished internal operations and enqueue any orphaned worktree paths for cleanup.
  for (const op of db.listOpenOperations()) {
    const run = db.getRun(op.runId)
    const node = db.getNode(op.runId, op.nodeId)
    if (run && op.ownedWorktreePath && node?.worktreePath !== op.ownedWorktreePath) {
      const spec = run.spec.nodes.find((n) => n.nodeId === op.nodeId)
      const workspaceKind =
        spec?.workspacePolicy === 'ephemeral_dir' ? 'ephemeral_dir' : 'git_worktree'
      db.upsertSandboxCleanup({
        cleanupId: generateLowercaseId('cln'),
        runId: op.runId,
        nodeId: op.nodeId,
        attemptSeq: node?.attemptSeq ?? 0,
        repoPath: run.repoPath,
        worktreePath: op.ownedWorktreePath,
        trashPath: op.ownedTrashPath,
        branchName: null,
        workspaceKind,
        stage: op.ownedTrashPath ? 'pending_trash_delete' : 'pending_rename',
        lastError: 'Recovered from interrupted operation',
        retryCount: 0,
        createdAt: now,
        updatedAt: now
      })
    }
    op.phase = 'compensated'
    op.detail = 'Recovered after runtime restart'
    op.updatedAt = now
    db.upsertOperation(op)
  }

  // 2-4. Reconcile Running, Paused, WaitingApproval nodes and dispatched injections.
  for (const run of db.listRuns()) {
    for (const node of db.listNodes(run.runId)) {
      const emitted: WorkflowEventRecord[] = []
      if (node.status === 'Running') {
        db.transaction(() => {
          const prev = node.status
          node.activeExecutionId = null
          node.pendingRunIntent = 'none'
          node.status = 'Error'
          node.workspaceIntegrity = 'unverified_interrupted'
          node.lastError = {
            code: 'RUNTIME_RESTART_INTERRUPTED',
            message: 'Runtime restarted while node was running',
            recoverable: true
          }
          node.finishedAt = now
          engine.recordStatusTransition(node, prev, 'crash_recovered', now, emitted)
        })
        recoveredNodes += 1
      } else if (
        (node.status === 'Paused' || node.status === 'WaitingApproval') &&
        node.worktreePath
      ) {
        const exists = await access(node.worktreePath).then(
          () => true,
          () => false
        )
        if (!exists) {
          db.transaction(() => {
            const prev = node.status
            node.status = 'Error'
            node.approvalPhase = null
            node.pendingApprovalManifestId = null
            node.lastError = {
              code: 'SANDBOX_CORRUPTED',
              message: `Worktree missing on startup: ${node.worktreePath}`,
              recoverable: true
            }
            engine.recordStatusTransition(node, prev, 'startup_sandbox_missing', now, emitted)
          })
          recoveredNodes += 1
        }
      }

      for (const inj of db.listInjections(run.runId, node.nodeId)) {
        if (inj.status === 'dispatched') {
          inj.status = 'interrupted_unconfirmed'
          inj.updatedAt = now
          db.upsertInjection(inj)
        }
      }
    }

    if (run.spec.orchestrationMode === 'autonomous') {
      const autoState = db.getAutonomousState(run.runId)
      if (autoState?.status === 'paused') {
        if (run.state !== 'Paused') {
          db.updateRunState(run.runId, 'Paused', now)
        }
      } else if (
        autoState &&
        (autoState.status === 'deciding' || autoState.status === 'executing_step')
      ) {
        db.transaction(() => {
          autoState.status = 'failed'
          autoState.failureReason = '客户端重启导致全自动推进中断，可点击重试继续。'
          autoState.updatedAt = now
          db.upsertAutonomousState(autoState)
          db.updateRunState(run.runId, 'Failed', now)
        })
      }
    }
  }

  // 5. Drain persisted sandbox cleanup records.
  const drainedCleanups = await sandbox.drainPendingCleanups()
  await reclaimWorkflowSandboxes({
    runDataRoot: sandbox.getRunDataRoot(),
    runs: db.listRuns()
  })
  return { recoveredNodes, drainedCleanups, recoveredReceipts }
}
