import type {
  NodeRuntimeRecord,
  WorkflowNodeSpec,
  WorkflowOperationRecord,
  WorkflowRunRecord
} from '#shared/workflow/workflow-types'
import type { CliExecutionHandle } from '../adapters/cli-adapter-types'
import { prepareNodeMcpLaunch, type NodeMcpLaunchContext } from '../adapters/workflow-mcp-bridge'
import type { ActiveExecutionEntry, WorkflowEngine } from './workflow-engine'
import { findNodeSpec } from './workflow-graph-helpers'
import { prepareNodeWorkspaceAndPrompt, type PreparedNodeLaunch } from './workflow-launch-prep'
import { settleExecutionExit, settleLaunchFailure } from './workflow-settlement'

type LaunchContext = {
  engine: WorkflowEngine
  run: WorkflowRunRecord
  node: NodeRuntimeRecord
  spec: WorkflowNodeSpec
  op: WorkflowOperationRecord
  executionId: string
  isResumeSubTurn: boolean
}

export async function executeWorkflowLaunch(
  engine: WorkflowEngine,
  run: WorkflowRunRecord,
  node: NodeRuntimeRecord,
  op: WorkflowOperationRecord,
  isResumeSubTurn: boolean
): Promise<void> {
  const spec = findNodeSpec(run, node.nodeId)
  if (!spec || !node.activeExecutionId) {
    return
  }
  const context: LaunchContext = {
    engine,
    run,
    node,
    spec,
    op,
    isResumeSubTurn,
    executionId: node.activeExecutionId
  }
  let mcp: NodeMcpLaunchContext | null = null
  try {
    const adapter = engine.adapters.resolve(spec.cliId, spec.customCommandRef)
    if (!adapter) {
      throw new Error(`CLI_UNAVAILABLE: No adapter registered for ${spec.cliId}`)
    }
    const blueprintReadonly = run.blueprintState?.blueprint.stages
      .flatMap((stage) => stage.nodes)
      .some(
        (candidate) =>
          candidate.nodeId === node.nodeId && candidate.nodeKind === 'ai' && candidate.readonly
      )
    if (
      (spec.workspacePolicy === 'readonly_base' || blueprintReadonly) &&
      !adapter.supportsReadonly
    ) {
      throw new Error(`READONLY_UNSUPPORTED: Adapter ${spec.cliId} cannot enforce readonly_base`)
    }
    const prep = await prepareNodeWorkspaceAndPrompt({
      db: engine.db,
      sandbox: engine.sandbox,
      skillsBridge: engine.skillsBridge,
      run,
      node,
      spec,
      supportsNativeSession: Boolean(adapter.supportsNativeSession),
      isResumeSubTurn
    })
    const hardDeadlineMs =
      run.mode === 'single_chat'
        ? Date.now() + spec.hardTimeoutMs
        : (node.attemptStartedAt ? Date.parse(node.attemptStartedAt) : Date.now()) +
          spec.hardTimeoutMs
    if (Date.now() >= hardDeadlineMs) {
      throw new Error('PROCESS_TEARDOWN_TIMEOUT: Node hardTimeoutMs already exhausted')
    }
    const committed = await engine.commitPreSpawnMetadata(
      run.runId,
      node.nodeId,
      context.executionId,
      op,
      prep.worktreePath,
      prep.worktreeBranch,
      prep.consumed,
      prep.handoff ?? null
    )
    if (!committed) {
      await cleanupUnstartedWorkspace(context, prep)
      return
    }
    mcp = await prepareNodeMcpLaunch({
      executionId: context.executionId,
      cliId: spec.cliId,
      cwd: prep.execCwd,
      repoPath: run.repoPath,
      mcpPolicy:
        spec.mcpPolicy ?? (spec.workspacePolicy === 'readonly_base' ? 'disabled' : 'inherit'),
      host: engine.host
    })
    const valid = await engine.withRunLock(run.runId, () => executionStillOwned(context))
    if (!valid) {
      await cleanupUnstartedWorkspace(context, prep)
      return
    }
    const handle = await spawnPreparedExecution(context, prep, mcp, hardDeadlineMs)
    if (!executionStillOwned(context)) {
      await terminateRevokedExecution(context, handle)
      return
    }
    await awaitExecutionSettlement(context, prep, handle)
  } catch (error) {
    await settleLaunchFailure(engine, run.runId, node.nodeId, context.executionId, op, error)
  } finally {
    await mcp?.release().catch(() => {})
  }
}

function executionStillOwned({ engine, run, node, executionId }: LaunchContext): boolean {
  if (!engine.db.isOpen()) {
    return false
  }
  const latestRun = engine.db.getRun(run.runId)
  const latest = engine.db.getNode(run.runId, node.nodeId)
  return Boolean(
    latestRun &&
    latestRun.state !== 'Cancelled' &&
    latest?.activeExecutionId === executionId &&
    latest.status === 'Running' &&
    !engine.isNodeSealed(run.runId, node.nodeId)
  )
}

async function cleanupUnstartedWorkspace(
  { engine, run, node, spec, isResumeSubTurn }: LaunchContext,
  prep: PreparedNodeLaunch
): Promise<void> {
  if (isResumeSubTurn || !prep.worktreePath) {
    return
  }
  await engine.sandbox.teardownWorktreeSafely({
    repoPath: run.repoPath,
    runId: run.runId,
    nodeId: node.nodeId,
    attemptSeq: node.attemptSeq,
    worktreePath: prep.worktreePath,
    worktreeBranch: prep.worktreeBranch,
    workspaceKind: spec.workspacePolicy === 'ephemeral_dir' ? 'ephemeral_dir' : 'git_worktree'
  })
}

async function spawnPreparedExecution(
  context: LaunchContext,
  prep: PreparedNodeLaunch,
  mcp: NodeMcpLaunchContext,
  hardDeadlineMs: number
): Promise<CliExecutionHandle> {
  const { engine, run, node, spec, executionId, isResumeSubTurn } = context
  const readonlyDirs: string[] = []
  const grantExtraDirs = spec.cliId !== 'grok' && Boolean(run.repoPath)
  if (grantExtraDirs && run.mode === 'dag_workflow') {
    const runDir = engine.sandbox.getRunDir(run.runId)
    if (runDir) {
      readonlyDirs.push(runDir)
    }
  }
  if (grantExtraDirs && run.repoPath && run.repoPath !== prep.execCwd) {
    readonlyDirs.push(run.repoPath)
  }
  const extraEnv = {
    ...prep.extraEnv,
    ...mcp.extraEnv,
    ...(run.blueprintState
      ? {
          ORCA_BLUEPRINT_INPUTS_JSON: JSON.stringify(run.blueprintState.inputs),
          ORCA_BLUEPRINT_REJECT_REASON: run.blueprintState.rejectReasons[node.nodeId] ?? ''
        }
      : {})
  }
  return engine.adapters.spawnExecutionAsync({
    executionId,
    mode: run.mode,
    cliId: spec.cliId,
    customCommandRef: spec.customCommandRef,
    model: spec.model,
    effort: spec.effort,
    workspacePolicy: spec.workspacePolicy,
    mcpPolicy:
      spec.mcpPolicy ?? (spec.workspacePolicy === 'readonly_base' ? 'disabled' : 'inherit'),
    codexMcpArgs: mcp.codexExtraArgs,
    cwd: prep.execCwd,
    ...(readonlyDirs.length ? { readonlyDirs } : {}),
    promptText: prep.renderedPrompt,
    nativeSessionId: node.nativeSessionId,
    isFollowUpTurn: isResumeSubTurn,
    extraEnv,
    onCleanup: mcp.release,
    turnTimeoutMs: spec.turnTimeoutMs,
    armTurnTimeout: false,
    ...(run.spec.orchestrationMode === 'autonomous' && engine.autonomousSilentTimeoutMs > 0
      ? { silentTimeoutMs: engine.autonomousSilentTimeoutMs }
      : {}),
    hardDeadlineMs,
    onLogChunk: (stream, chunk) => {
      try {
        engine.db.appendNodeLog({
          runId: run.runId,
          nodeId: node.nodeId,
          attemptSeq: node.attemptSeq,
          subTurnSeq: node.subTurnSeq,
          stream,
          chunk,
          createdAt: new Date().toISOString()
        })
      } catch {
        /* Runtime may already be shutting down. */
      }
      engine.emitEphemeralLog(run.runId, {
        nodeId: node.nodeId,
        attemptId: node.attemptId,
        attemptSeq: node.attemptSeq,
        executionId,
        stream,
        chunk
      })
    }
  })
}

async function terminateRevokedExecution(
  { engine, run, node }: LaunchContext,
  handle: CliExecutionHandle
): Promise<void> {
  const proof = await handle.terminate('cancel')
  await handle.done
  if (proof !== 'unproven' || !engine.db.isOpen()) {
    return
  }
  const state = engine.db.getRun(run.runId)?.blueprintState
  if (!state) {
    return
  }
  state.circuitBreaker = {
    nodeId: node.nodeId,
    reason: 'Process teardown could not be verified; cancel this run.',
    createdAt: new Date().toISOString()
  }
  engine.db.blueprints.saveState(run.runId, state)
}

async function awaitExecutionSettlement(
  context: LaunchContext,
  prep: PreparedNodeLaunch,
  handle: CliExecutionHandle
): Promise<void> {
  const { engine, run, node, executionId, op } = context
  let markSettled!: () => void
  const settled = new Promise<void>((resolve) => {
    markSettled = resolve
  })
  const entry: ActiveExecutionEntry = {
    runId: run.runId,
    nodeId: node.nodeId,
    attemptSeq: node.attemptSeq,
    subTurnSeq: node.subTurnSeq,
    executionId,
    handle,
    interruptMode: 'none',
    currentUserMessage: prep.currentUserMessage,
    deliveredInjectionIds: prep.deliveredInjectionIds,
    settled
  }
  engine.registerActiveExecution(entry)
  try {
    if ((await handle.spawned) && prep.deliveredInjectionIds.length > 0) {
      await engine.acknowledgeDeliveredInjections(
        run.runId,
        node,
        executionId,
        prep.injections,
        new Set(prep.deliveredInjectionIds)
      )
    }
    const exit = await handle.done
    await settleExecutionExit(engine, run, node.nodeId, executionId, op, entry, exit)
  } finally {
    markSettled()
  }
}
