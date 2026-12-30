import { queueReadyNodes } from './workflow-admission'
import { recoverBlueprintRuns } from '../blueprint/blueprint-recovery'
import type {
  NodeHandoffMetadata,
  NodeRuntimeRecord,
  NodeStatus,
  PendingRunIntent,
  WorkflowEventRecord,
  WorkflowOperationRecord,
  WorkflowRunRecord
} from '../../../../shared/workflow/workflow-types'
import { generateLowercaseId } from '../../../../shared/workflow/workflow-validation'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { CliAdapterRegistry } from '../adapters/cli-adapter-registry'
import type { CliExecutionHandle } from '../adapters/cli-adapter-types'
import { WorkflowSkillsBridge } from '../adapters/workflow-skills-bridge'
import type { WorkflowDb } from '../db/workflow-db'
import type { NodeSandboxManager } from '../sandbox/node-sandbox-manager'
import { applySessionHold } from '#shared/workflow/session-model'
import { computeRunLifecycleState } from './workflow-graph-helpers'
import { recoverWorkflowOnStartup } from './workflow-recovery'
import { executeWorkflowLaunch } from './workflow-execution'
import { blueprintNodeAdmissible, prepareBlueprintStage } from '../blueprint/blueprint-scheduler'
import { promoteCompletedBlueprintOutputs } from '../sandbox/promotion-settle'

export type EventSubscriber = (event: WorkflowEventRecord) => void

export type ActiveExecutionEntry = {
  runId: string
  nodeId: string
  attemptSeq: number
  subTurnSeq: number
  executionId: string
  handle: CliExecutionHandle
  interruptMode: 'none' | 'pause' | 'skip' | 'retry' | 'cancel' | 'inject_interrupt'
  currentUserMessage?: string
  deliveredInjectionIds: string[]
  settled: Promise<void>
}

export class WorkflowEngine {
  private readonly launchTasks = new Map<string, Promise<void>>()

  async waitForNodeLaunches(runId: string, excludeNodeId?: string): Promise<void> {
    await Promise.all(
      [...this.launchTasks]
        .filter(([key]) => key.startsWith(`${runId}:`) && key !== `${runId}:${excludeNodeId}`)
        .map(([, task]) => task)
    )
  }
  private readonly runLocks = new Map<string, Promise<void>>()
  private readonly activeExecutions = new Map<string, ActiveExecutionEntry>()
  private readonly nodeOpOwners = new Map<string, string>() // `${runId}:${nodeId}` -> exclusive opId
  private readonly sealedByOwner = new Map<string, Map<string, Set<string>>>() // runId -> (ownerOpId -> nodeIds)
  private readonly subscribers = new Map<string, Set<EventSubscriber>>()
  private readonly logSubscribers = new Map<string, Set<EventSubscriber>>()
  private logSeqCounter = 0

  readonly host?: RuntimeHost
  readonly skillsBridge: WorkflowSkillsBridge
  autonomousSilentTimeoutMs = 120_000
  private onAutonomousNodeSettledCb?: (runId: string) => Promise<void>
  private onAutonomousCancelCb?: (runId: string) => Promise<void>
  private isAutonomousBusyCb?: (runId: string) => boolean

  constructor(
    readonly db: WorkflowDb,
    readonly sandbox: NodeSandboxManager,
    readonly adapters: CliAdapterRegistry,
    opts?: { host?: RuntimeHost; skillsBridge?: WorkflowSkillsBridge }
  ) {
    this.host = opts?.host
    this.skillsBridge = opts?.skillsBridge ?? new WorkflowSkillsBridge(opts?.host)
  }

  setAutonomousHooks(hooks: {
    onNodeSettled: (runId: string) => Promise<void>
    onCancelRun: (runId: string) => Promise<void>
    isBusy: (runId: string) => boolean
  }): void {
    this.onAutonomousNodeSettledCb = hooks.onNodeSettled
    this.onAutonomousCancelCb = hooks.onCancelRun
    this.isAutonomousBusyCb = hooks.isBusy
  }

  async notifyAutonomousNodeSettled(runId: string): Promise<void> {
    if (this.onAutonomousNodeSettledCb) {
      await this.onAutonomousNodeSettledCb(runId)
    }
  }

  async cancelAutonomousCoordinator(runId: string): Promise<void> {
    if (this.onAutonomousCancelCb) {
      await this.onAutonomousCancelCb(runId)
    }
  }

  isAutonomousBusy(runId: string): boolean {
    return this.isAutonomousBusyCb ? this.isAutonomousBusyCb(runId) : false
  }

  /** Short-lock serializer per run: strictly NO external I/O awaited inside callback. */
  async withRunLock<T>(runId: string, fn: () => T | Promise<T>): Promise<T> {
    const prev = this.runLocks.get(runId) ?? Promise.resolve()
    let release!: () => void
    const next = new Promise<void>((r) => {
      release = r
    })
    const chained = prev.then(() => next)
    this.runLocks.set(runId, chained)
    await prev
    try {
      return await fn()
    } finally {
      release()
      if (this.runLocks.get(runId) === chained) {
        this.runLocks.delete(runId)
      }
    }
  }

  registerActiveExecution(entry: ActiveExecutionEntry): void {
    this.activeExecutions.set(`${entry.runId}:${entry.nodeId}`, entry)
  }

  getActiveExecution(runId: string, nodeId: string): ActiveExecutionEntry | undefined {
    return this.activeExecutions.get(`${runId}:${nodeId}`)
  }

  clearActiveExecution(runId: string, nodeId: string, executionId: string): void {
    const key = `${runId}:${nodeId}`
    if (this.activeExecutions.get(key)?.executionId === executionId) {
      this.activeExecutions.delete(key)
    }
  }

  tryAcquireNodeOp(runId: string, nodeId: string, opId: string): boolean {
    const key = `${runId}:${nodeId}`
    const current = this.nodeOpOwners.get(key)
    if (current && current !== opId) {
      return false
    }
    this.nodeOpOwners.set(key, opId)
    return true
  }

  releaseNodeOp(runId: string, nodeId: string, opId: string): void {
    const key = `${runId}:${nodeId}`
    if (this.nodeOpOwners.get(key) === opId) {
      this.nodeOpOwners.delete(key)
    }
  }

  hasActiveNodeOp(runId: string, nodeId: string): boolean {
    return this.nodeOpOwners.has(`${runId}:${nodeId}`)
  }

  sealNodes(runId: string, nodeIds: string[], ownerOpId: string): void {
    let byOwner = this.sealedByOwner.get(runId)
    if (!byOwner) {
      byOwner = new Map()
      this.sealedByOwner.set(runId, byOwner)
    }
    let set = byOwner.get(ownerOpId)
    if (!set) {
      set = new Set()
      byOwner.set(ownerOpId, set)
    }
    for (const id of nodeIds) {
      set.add(id)
    }
  }

  unsealNodes(runId: string, ownerOpId: string): void {
    const byOwner = this.sealedByOwner.get(runId)
    if (!byOwner) {
      return
    }
    byOwner.delete(ownerOpId)
    if (byOwner.size === 0) {
      this.sealedByOwner.delete(runId)
    }
  }

  isNodeSealed(runId: string, nodeId: string): boolean {
    const byOwner = this.sealedByOwner.get(runId)
    if (!byOwner) {
      return false
    }
    for (const set of byOwner.values()) {
      if (set.has(nodeId)) {
        return true
      }
    }
    return false
  }

  addSubscriber(runId: string, includeLogs: boolean, cb: EventSubscriber): () => void {
    let set = this.subscribers.get(runId)
    if (!set) {
      set = new Set()
      this.subscribers.set(runId, set)
    }
    set.add(cb)
    if (includeLogs) {
      let lset = this.logSubscribers.get(runId)
      if (!lset) {
        lset = new Set()
        this.logSubscribers.set(runId, lset)
      }
      lset.add(cb)
    }
    return () => {
      this.subscribers.get(runId)?.delete(cb)
      this.logSubscribers.get(runId)?.delete(cb)
    }
  }

  broadcastEvents(events: WorkflowEventRecord[]): void {
    for (const evt of events) {
      const subs = this.subscribers.get(evt.runId)
      if (!subs) {
        continue
      }
      for (const cb of subs) {
        try {
          cb(evt)
        } catch {
          // Subscriber errors never break scheduler
        }
      }
    }
  }

  emitEphemeralLog(runId: string, payload: Record<string, unknown>): void {
    const subs = this.logSubscribers.get(runId)
    if (!subs || subs.size === 0) {
      return
    }
    this.logSeqCounter += 1
    const evt: WorkflowEventRecord = {
      seq: -this.logSeqCounter,
      runId,
      type: 'node.log_chunk',
      payload,
      createdAt: new Date().toISOString()
    }
    for (const cb of subs) {
      try {
        cb(evt)
      } catch {
        // Ignore
      }
    }
  }

  recordStatusTransition(
    node: NodeRuntimeRecord,
    prevStatus: NodeStatus,
    reason: string,
    now: string,
    eventsOut: WorkflowEventRecord[]
  ): void {
    node.revision += 1
    this.db.upsertNode(node, now)
    this.db.touchRunUpdatedAt(node.runId, now)
    eventsOut.push(
      this.db.appendEvent(
        node.runId,
        'node.status_changed',
        {
          nodeId: node.nodeId,
          prevStatus,
          status: node.status,
          approvalPhase: node.approvalPhase,
          revision: node.revision,
          attemptSeq: node.attemptSeq,
          subTurnSeq: node.subTurnSeq,
          workspaceIntegrity: node.workspaceIntegrity,
          reason
        },
        now
      )
    )
  }

  updateRunLifecycleInTx(
    run: WorkflowRunRecord,
    now: string,
    eventsOut: WorkflowEventRecord[]
  ): void {
    if (run.spec.orchestrationMode === 'autonomous') {
      return
    }
    const nodes = this.db.listNodes(run.runId)
    const hasInFlight = [...this.activeExecutions.values()].some((e) => e.runId === run.runId)
    const nextState = applySessionHold(
      run.blueprintState,
      computeRunLifecycleState(run.state, nodes, run.spec.edges, hasInFlight)
    )
    if (nextState !== run.state) {
      this.db.updateRunState(run.runId, nextState, now)
      eventsOut.push(this.db.appendEvent(run.runId, 'run.lifecycle', { state: nextState }, now))
    }
  }

  private countOccupiedSlots(runId: string, nodes: NodeRuntimeRecord[]): number {
    const occupied = new Set<string>()
    for (const n of nodes) {
      if (n.status === 'Running') {
        occupied.add(n.nodeId)
      }
    }
    for (const entry of this.activeExecutions.values()) {
      if (entry.runId === runId) {
        occupied.add(entry.nodeId)
      }
    }
    return occupied.size
  }

  /** Unified admission pump: promotes pre_run approvals (0 slots), then admits queued intents up to concurrencyLimit. */
  async pumpScheduler(runId: string): Promise<void> {
    const launchPlans: {
      run: WorkflowRunRecord
      node: NodeRuntimeRecord
      op: WorkflowOperationRecord
      isResumeSubTurn: boolean
    }[] = []
    const emitted: WorkflowEventRecord[] = []

    await this.withRunLock(runId, () => {
      const run = this.db.getRun(runId)
      if (!run || run.state === 'Created' || run.state === 'Cancelled') {
        return
      }
      const now = new Date().toISOString()
      this.db.transaction(() => {
        const nodes = this.db.listNodes(runId)
        if (!prepareBlueprintStage(this, run, nodes, now, emitted)) {
          return
        }
        const nodeMap = new Map(nodes.map((n) => [n.nodeId, n]))
        let occupied = this.countOccupiedSlots(runId, nodes)

        queueReadyNodes(this, run, nodes, nodeMap, now, emitted)

        const candidates = nodes.filter(
          (n) =>
            n.pendingRunIntent !== 'none' &&
            blueprintNodeAdmissible(run, n.nodeId) &&
            !this.isNodeSealed(runId, n.nodeId) &&
            !this.hasActiveNodeOp(runId, n.nodeId) &&
            !this.activeExecutions.has(`${runId}:${n.nodeId}`)
        )
        for (const node of candidates) {
          if (occupied >= run.concurrencyLimit) {
            break
          }
          const intent: PendingRunIntent = node.pendingRunIntent
          const isResumeSubTurn =
            (intent === 'queued_resume' || intent === 'queued_inject') && node.attemptSeq > 0
          const prevStatus = node.status
          if (!isResumeSubTurn) {
            node.attemptSeq += 1
            node.attemptId = generateLowercaseId('att')
            node.subTurnSeq = 1
            node.attemptStartedAt = now
            node.workspaceIntegrity = 'clean'
            node.currentManifestId = null
            node.pendingApprovalManifestId = null
            node.nativeSessionId = null
            node.handoff = null
            node.usage = {
              inputTokens: null,
              outputTokens: null,
              cachedInputTokens: null,
              contextUsedTokens: null,
              contextWindowTokens: null,
              durationMs: 0,
              retryCount: Math.max(0, node.attemptSeq - 1)
            }
          } else {
            node.subTurnSeq += 1
          }
          const executionId = generateLowercaseId('exec')
          node.activeExecutionId = executionId
          node.pendingRunIntent = 'none'
          node.approvalPhase = null
          node.lastError = null
          node.finishedAt = null
          node.status = 'Running'
          this.recordStatusTransition(node, prevStatus, `admitted_${intent}`, now, emitted)

          const op: WorkflowOperationRecord = {
            opId: generateLowercaseId('op'),
            runId,
            nodeId: node.nodeId,
            kind: 'launch',
            targetAttemptId: node.attemptId,
            targetExecutionId: executionId,
            phase: 'intent_logged',
            ownedWorktreePath: node.worktreePath,
            ownedTrashPath: null,
            detail: intent,
            createdAt: now,
            updatedAt: now
          }
          this.db.upsertOperation(op)
          occupied += 1
          launchPlans.push({ run, node: { ...node }, op, isResumeSubTurn })
        }
        this.updateRunLifecycleInTx(run, now, emitted)
      })
    })

    this.broadcastEvents(emitted)
    for (const plan of launchPlans) {
      const key = `${runId}:${plan.node.nodeId}`
      const task = this.executeLaunchOutsideLock(plan.run, plan.node, plan.op, plan.isResumeSubTurn)
      this.launchTasks.set(key, task)
      void task.finally(() => {
        if (this.launchTasks.get(key) === task) {
          this.launchTasks.delete(key)
        }
      })
    }
    await promoteCompletedBlueprintOutputs(this, runId).catch(() => {})
  }

  private executeLaunchOutsideLock(
    run: WorkflowRunRecord,
    node: NodeRuntimeRecord,
    op: WorkflowOperationRecord,
    isResumeSubTurn: boolean
  ): Promise<void> {
    return executeWorkflowLaunch(this, run, node, op, isResumeSubTurn)
  }

  async commitPreSpawnMetadata(
    runId: string,
    nodeId: string,
    executionId: string,
    op: WorkflowOperationRecord,
    worktreePath: string | null,
    worktreeBranch: string | null,
    consumed: NodeRuntimeRecord['consumedInputs'],
    handoff: NodeHandoffMetadata | null
  ): Promise<boolean> {
    return this.withRunLock(runId, () => {
      const latestRun = this.db.getRun(runId)
      const latest = this.db.getNode(runId, nodeId)
      if (
        !latestRun ||
        latestRun.state === 'Cancelled' ||
        !latest ||
        latest.activeExecutionId !== executionId ||
        latest.status !== 'Running' ||
        this.isNodeSealed(runId, nodeId)
      ) {
        return false
      }
      const now = new Date().toISOString()
      latest.worktreePath = worktreePath
      latest.worktreeBranch = worktreeBranch
      latest.consumedInputs = consumed
      latest.handoff = handoff
      this.db.upsertNode(latest, now)
      op.phase = 'executing'
      op.ownedWorktreePath = worktreePath
      op.updatedAt = now
      this.db.upsertOperation(op)
      return true
    })
  }

  async acknowledgeDeliveredInjections(
    runId: string,
    node: NodeRuntimeRecord,
    executionId: string,
    injections: ReturnType<WorkflowDb['listInjections']>,
    deliveredIds: ReadonlySet<string>
  ): Promise<void> {
    const ackEvents: WorkflowEventRecord[] = []
    await this.withRunLock(runId, () => {
      const now = new Date().toISOString()
      this.db.transaction(() => {
        for (const inj of injections) {
          if (!deliveredIds.has(inj.injectionId)) {
            continue
          }
          if (inj.status === 'queued' || inj.status === 'dispatched') {
            inj.status = 'acknowledged'
            inj.updatedAt = now
            this.db.upsertInjection(inj)
            ackEvents.push(
              this.db.appendEvent(
                runId,
                'node.injection_applied',
                {
                  nodeId: node.nodeId,
                  attemptId: node.attemptId,
                  executionId,
                  injectionId: inj.injectionId,
                  mode: inj.deliveryMode,
                  mountedFiles: inj.mountedFiles
                },
                now
              )
            )
          }
        }
      })
    })
    this.broadcastEvents(ackEvents)
  }

  async recoverOnStartup(): Promise<{ recoveredNodes: number; drainedCleanups: number }> {
    const result = await recoverWorkflowOnStartup(this.db, this.sandbox, this)
    await recoverBlueprintRuns(this)
    return result
  }
}
