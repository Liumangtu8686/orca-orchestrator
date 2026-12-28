import { join } from 'node:path'
import type {
  InjectionDeliveryMode,
  NodeRuntimeRecord,
  WorkflowEventRecord,
  WorkflowInjectionRecord,
  WorkflowMutationHeader,
  WorkflowMutationResult,
  WorkflowRunRecord
} from '../../../../shared/workflow/workflow-types'
import {
  generateLowercaseId,
  SYSTEM_OVERHEAD_BYTES
} from '../../../../shared/workflow/workflow-validation'
import {
  MAX_ATTACHMENT_COUNT,
  MAX_LOCAL_INJECTION_HISTORY_BYTES,
  MAX_SINGLE_CHAT_WINDOW_BYTES,
  MAX_TOTAL_ATTACHMENTS_BYTES,
  snapshotAttachmentsWithBudget
} from '../sandbox/sandbox-context-collector'
import type { WorkflowEngine } from './workflow-engine'
import { findNodeSpec } from './workflow-graph-helpers'
import { checkMutationHeaderGuards, failMutation } from './workflow-interventions'

const MAX_PENDING_INJECTIONS_DAG = 16
const MAX_PENDING_INJECTIONS_SINGLE_CHAT = 200

export type InjectPromptInput = WorkflowMutationHeader & {
  instruction: string
  attachments?: { sourcePath: string; displayName?: string }[]
  deliveryMode?: InjectionDeliveryMode
  autoResume?: boolean
  autoResumeOnInterrupted?: boolean
  acknowledgeUnverifiedWorkspace?: boolean
}

export async function executeInjectPrompt(
  engine: WorkflowEngine,
  params: InjectPromptInput
): Promise<WorkflowMutationResult<{ injection: WorkflowInjectionRecord }>> {
  const instrBytes = Buffer.byteLength(params.instruction, 'utf8')
  if (instrBytes > MAX_SINGLE_CHAT_WINDOW_BYTES) {
    return failMutation(
      'CONTEXT_BUDGET_EXCEEDED',
      `Instruction UTF-8 bytes (${instrBytes}) exceed 64 KiB hard limit`
    )
  }

  const opId = generateLowercaseId('op')
  const deliveryMode: InjectionDeliveryMode = params.deliveryMode ?? 'graceful_turn_boundary'
  const autoResume = params.autoResume !== false
  const autoResumeOnInterrupted = params.autoResumeOnInterrupted === true
  let snapRun!: WorkflowRunRecord
  let snapNode!: NodeRuntimeRecord
  let existingCount = 0
  let existingTotalBytes = 0

  const preErr = await engine.withRunLock(params.runId, () => {
    const run = engine.db.getRun(params.runId)
    const node = engine.db.getNode(params.runId, params.nodeId)
    if (!run) {
      return failMutation('RUN_NOT_FOUND', `Run ${params.runId} not found`)
    }
    if (!node) {
      return failMutation('NODE_NOT_FOUND', `Node ${params.nodeId} not found`)
    }
    const spec = findNodeSpec(run, node.nodeId)
    if (!spec) {
      return failMutation('NODE_NOT_FOUND', `Spec missing for ${node.nodeId}`)
    }
    const isSingleChat = run.mode === 'single_chat'
    if (!isSingleChat && instrBytes > MAX_LOCAL_INJECTION_HISTORY_BYTES) {
      return failMutation(
        'CONTEXT_BUDGET_EXCEEDED',
        `Instruction UTF-8 bytes (${instrBytes}) exceed 16 KiB DAG limit`,
        false,
        node
      )
    }
    const guard = checkMutationHeaderGuards(params, node)
    if (guard) {
      return guard
    }
    const allowed =
      node.status === 'Paused' ||
      node.status === 'Running' ||
      (node.status === 'WaitingApproval' && node.approvalPhase === 'post_run') ||
      (isSingleChat && node.status === 'Done')
    if (!allowed) {
      return failMutation(
        'INVALID_STATE_TRANSITION',
        `injectPrompt not allowed in state ${node.status}`,
        false,
        node
      )
    }
    if (
      node.status === 'Paused' &&
      autoResume &&
      node.workspaceIntegrity === 'unverified_interrupted' &&
      !params.acknowledgeUnverifiedWorkspace
    ) {
      return failMutation(
        'WORKSPACE_UNVERIFIED',
        'Workspace is unverified_interrupted; pass acknowledgeUnverifiedWorkspace=true or autoResume=false',
        true,
        node
      )
    }
    const existing = engine.db.listInjections(run.runId, node.nodeId, node.attemptSeq)
    const maxPending = isSingleChat
      ? MAX_PENDING_INJECTIONS_SINGLE_CHAT
      : MAX_PENDING_INJECTIONS_DAG
    if (existing.filter((i) => i.status === 'queued').length >= maxPending) {
      return failMutation('CONTEXT_BUDGET_EXCEEDED', `Queue full (max ${maxPending})`, false, node)
    }
    if (!isSingleChat) {
      const basePromptBytes =
        Buffer.byteLength(node.promptOverride ?? spec.prompt, 'utf8') +
        Buffer.byteLength(run.spec.globalConstraints.join('\n'), 'utf8') +
        SYSTEM_OVERHEAD_BYTES
      if (basePromptBytes + instrBytes > spec.contextBudgetBytes) {
        return failMutation(
          'CONTEXT_BUDGET_EXCEEDED',
          'Instruction + base prompt exceed node contextBudgetBytes',
          false,
          node
        )
      }
    }
    const prevFiles = existing.flatMap((i) => i.mountedFiles)
    existingCount = prevFiles.length
    existingTotalBytes = prevFiles.reduce((acc, f) => acc + f.sizeBytes, 0)
    const maxAttachCount = isSingleChat ? MAX_ATTACHMENT_COUNT * 4 : MAX_ATTACHMENT_COUNT
    const maxAttachBytes = isSingleChat
      ? MAX_TOTAL_ATTACHMENTS_BYTES * 4
      : MAX_TOTAL_ATTACHMENTS_BYTES
    if (
      existingCount + (params.attachments?.length ?? 0) > maxAttachCount ||
      existingTotalBytes > maxAttachBytes
    ) {
      return failMutation(
        'ATTACHMENT_INVALID',
        'Attachment count or cumulative size budget exceeded',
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

  let injection!: WorkflowInjectionRecord
  let shouldInterruptActive = false
  let shouldPump = false

  try {
    let mountedFiles: WorkflowInjectionRecord['mountedFiles'] = []
    if (params.attachments && params.attachments.length > 0) {
      const attachmentsDir = join(
        engine.sandbox.getNodeMetaDir(snapRun.runId, snapNode.nodeId, snapNode.attemptSeq),
        'attachments'
      )
      try {
        const isSingleChat = snapRun.mode === 'single_chat'
        mountedFiles = await snapshotAttachmentsWithBudget({
          attachments: params.attachments,
          existingCount,
          existingTotalBytes,
          attachmentsDir,
          maxCount: isSingleChat ? MAX_ATTACHMENT_COUNT * 4 : MAX_ATTACHMENT_COUNT,
          maxTotalBytes: isSingleChat
            ? MAX_TOTAL_ATTACHMENTS_BYTES * 4
            : MAX_TOTAL_ATTACHMENTS_BYTES
        })
      } catch (err) {
        return failMutation(
          'ATTACHMENT_INVALID',
          err instanceof Error ? err.message : String(err),
          false,
          snapNode
        )
      }
    }

    const emitted: WorkflowEventRecord[] = []
    const commitErr = await engine.withRunLock(snapRun.runId, () => {
      const latestRun = engine.db.getRun(snapRun.runId)
      const latest = engine.db.getNode(snapRun.runId, snapNode.nodeId)!
      const isSingleChat = snapRun.mode === 'single_chat'
      const allowed =
        latest.status === 'Paused' ||
        latest.status === 'Running' ||
        (latest.status === 'WaitingApproval' && latest.approvalPhase === 'post_run') ||
        (isSingleChat && latest.status === 'Done')
      if (!latestRun || !allowed || latest.attemptSeq !== snapNode.attemptSeq) {
        return failMutation(
          'INVALID_STATE_TRANSITION',
          `Node transitioned to ${latest.status} before injection committed`,
          true,
          latest
        )
      }
      const now = new Date().toISOString()
      injection = {
        injectionId: generateLowercaseId('inj'),
        runId: snapRun.runId,
        nodeId: latest.nodeId,
        attemptSeq: latest.attemptSeq,
        instruction: params.instruction,
        mountedFiles,
        deliveryMode,
        autoResume,
        autoResumeOnInterrupted,
        status: 'queued',
        createdAt: now,
        updatedAt: now
      }
      engine.db.transaction(() => {
        engine.db.upsertInjection(injection)
        if (latest.status === 'Done' && isSingleChat) {
          if (latestRun.state === 'Completed' || latestRun.state === 'Blocked') {
            engine.db.updateRunState(snapRun.runId, 'Running', now)
            emitted.push(
              engine.db.appendEvent(snapRun.runId, 'run.lifecycle', { state: 'Running' }, now)
            )
          }
          if (autoResume) {
            latest.pendingRunIntent = 'queued_inject'
            shouldPump = true
          }
          latest.finishedAt = null
          latest.revision += 1
          engine.db.upsertNode(latest, now)
          engine.db.touchRunUpdatedAt(snapRun.runId, now)
        } else if (latest.status === 'WaitingApproval' && latest.approvalPhase === 'post_run') {
          if (latest.pendingApprovalManifestId) {
            engine.db.markManifestSuperseded(latest.pendingApprovalManifestId)
          }
          latest.pendingApprovalManifestId = null
          latest.approvalPhase = null
          latest.pendingRunIntent = 'queued_inject'
          latest.revision += 1
          engine.db.upsertNode(latest, now)
          shouldPump = true
        } else if (latest.status === 'Paused') {
          if (autoResume) {
            latest.pendingRunIntent = 'queued_inject'
            shouldPump = true
          }
          latest.revision += 1
          engine.db.upsertNode(latest, now)
        } else if (latest.status === 'Running' && deliveryMode === 'interrupt_and_resume') {
          shouldInterruptActive = true
        }
      })
      return null
    })
    engine.broadcastEvents(emitted)
    if (commitErr) {
      return commitErr
    }

    if (shouldInterruptActive) {
      const active = engine.getActiveExecution(snapRun.runId, snapNode.nodeId)
      if (active) {
        active.interruptMode = 'inject_interrupt'
        const proof = await active.handle.terminate('inject_interrupt')
        if (proof === 'unproven') {
          return failMutation(
            'PROCESS_TEARDOWN_TIMEOUT',
            'Exit unproven for interrupt_and_resume',
            true,
            snapNode
          )
        }
        await active.settled
      }
    }
  } finally {
    engine.releaseNodeOp(snapRun.runId, snapNode.nodeId, opId)
  }

  const latestAfterUnlock = engine.db.getNode(snapRun.runId, snapNode.nodeId)
  if (shouldPump || (shouldInterruptActive && latestAfterUnlock?.pendingRunIntent !== 'none')) {
    await engine.pumpScheduler(snapRun.runId)
  }
  return {
    ok: true,
    node: engine.db.getNode(snapRun.runId, snapNode.nodeId) ?? undefined,
    data: { injection }
  }
}
