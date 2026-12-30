import { join } from 'node:path'
import type {
  NodeHandoffMetadata,
  NodeRuntimeRecord,
  WorkflowInjectionRecord,
  WorkflowNodeSpec,
  WorkflowRunRecord
} from '../../../../shared/workflow/workflow-types'
import type { WorkflowSkillsBridge } from '../adapters/workflow-skills-bridge'
import { composeAiNodePromptPrefix } from '../adapters/workflow-skills-bridge'
import type { WorkflowDb } from '../db/workflow-db'
import { beginDirectWorkspace } from '../sandbox/direct-target-workspace'
import type { NodeSandboxManager } from '../sandbox/node-sandbox-manager'
import { rememberSandbox } from '../sandbox/sandbox-gc'
import { stagingDirForTarget } from '../sandbox/sandbox-placement'
import { sliceUtf8Safe } from '../sandbox/handoff-budget-renderer'
import {
  buildContextEnvelopeAndPrompt,
  buildSingleChatPromptAndEnvelope,
  writeJsonAtomically
} from '../sandbox/sandbox-context-collector'
import { assembleUpstreamInputs } from './workflow-graph-helpers'
import {
  getRunBoardPaths,
  renderBoundedBoardContext,
  writeRunHandoffArtifact
} from './workflow-run-board'

export type PreparedNodeLaunch = {
  worktreePath: string | null
  worktreeBranch: string | null
  execCwd: string
  consumed: NodeRuntimeRecord['consumedInputs']
  renderedPrompt: string
  deliveredInjectionIds: string[]
  currentUserMessage?: string
  extraEnv?: Record<string, string>
  handoff?: NodeHandoffMetadata | null
  injections: WorkflowInjectionRecord[]
}

async function resolveNodeWorkspace(args: {
  sandbox: NodeSandboxManager
  run: WorkflowRunRecord
  node: NodeRuntimeRecord
  spec: WorkflowNodeSpec
  isResumeSubTurn: boolean
  applyPatchPath: string | null
}): Promise<{
  worktreePath: string | null
  worktreeBranch: string | null
  metaDir: string
  execCwd: string
}> {
  const { sandbox, run, node, spec, isResumeSubTurn, applyPatchPath } = args
  let worktreePath = node.worktreePath
  let worktreeBranch = node.worktreeBranch
  let metaDir = sandbox.getNodeMetaDir(run.runId, node.nodeId, node.attemptSeq)

  if (spec.workspacePolicy === 'isolated_worktree') {
    if (!run.repoPath || !run.baseCommitSha) {
      const execCwd = await sandbox.createChatOnlyCwd(run.runId, node.nodeId, node.attemptSeq)
      return { worktreePath: null, worktreeBranch: null, metaDir, execCwd }
    }
    if (!isResumeSubTurn || !worktreePath) {
      const created = await sandbox.createIsolatedWorktree({
        repoPath: run.repoPath,
        baseCommitSha: run.baseCommitSha,
        runId: run.runId,
        nodeId: node.nodeId,
        attemptSeq: node.attemptSeq,
        applyPatchPath
      })
      worktreePath = created.worktreePath
      worktreeBranch = created.worktreeBranch
      metaDir = created.metaDir
    }
    return { worktreePath, worktreeBranch, metaDir, execCwd: worktreePath }
  }

  if (spec.workspacePolicy === 'readonly_base') {
    if (!run.repoPath) {
      const execCwd = await sandbox.createChatOnlyCwd(run.runId, node.nodeId, node.attemptSeq)
      return { worktreePath: null, worktreeBranch: null, metaDir, execCwd }
    }
    return { worktreePath: null, worktreeBranch: null, metaDir, execCwd: run.repoPath }
  }

  if (spec.workspacePolicy === 'ephemeral_dir') {
    const direct = run.blueprintState?.workspaceTrack === 'direct' && Boolean(run.repoPath)
    if (!isResumeSubTurn || !worktreePath) {
      if (direct && run.repoPath) {
        const created = await beginDirectWorkspace({ targetDir: run.repoPath, metaDir })
        worktreePath = created.worktreePath
      } else {
        const staging = stagingDirForTarget({
          targetDir: run.repoPath,
          fallbackRoot: sandbox.getWorktreeRoot(),
          configuredRoot: process.env.ORCA_WORKFLOW_SANDBOX_ROOT,
          runId: run.runId,
          nodeId: node.nodeId,
          attemptSeq: node.attemptSeq
        })
        const created = await sandbox.createEphemeralWorkspace({
          sourceDir: run.repoPath,
          runId: run.runId,
          nodeId: node.nodeId,
          attemptSeq: node.attemptSeq,
          ephemeralDir: staging
        })
        worktreePath = created.ephemeralDir
        metaDir = created.metaDir
        await rememberSandbox(sandbox.getRunDataRoot(), {
          path: created.ephemeralDir,
          runId: run.runId,
          createdAt: new Date().toISOString()
        })
      }
    }
    return { worktreePath, worktreeBranch: null, metaDir, execCwd: worktreePath ?? metaDir }
  }

  const execCwd = await sandbox.createChatOnlyCwd(run.runId, node.nodeId, node.attemptSeq)
  return { worktreePath: null, worktreeBranch: null, metaDir, execCwd }
}

/** Prepares isolated workspace, rules/skills directives, and budgeted prompt for a node launch. */
export async function prepareNodeWorkspaceAndPrompt(args: {
  db: WorkflowDb
  sandbox: NodeSandboxManager
  skillsBridge: WorkflowSkillsBridge
  run: WorkflowRunRecord
  node: NodeRuntimeRecord
  spec: WorkflowNodeSpec
  supportsNativeSession: boolean
  isResumeSubTurn: boolean
}): Promise<PreparedNodeLaunch> {
  const { db, sandbox, skillsBridge, run, node, spec, supportsNativeSession, isResumeSubTurn } =
    args
  const nodeMap = new Map(db.listNodes(run.runId).map((n) => [n.nodeId, n]))
  const { envelopes, consumed, applyPatchPath } = await assembleUpstreamInputs({
    db,
    run,
    nodeId: node.nodeId,
    nodeMap,
    onlyAvailable: node.forced
  })

  const { worktreePath, worktreeBranch, metaDir, execCwd } = await resolveNodeWorkspace({
    sandbox,
    run,
    node,
    spec,
    isResumeSubTurn,
    applyPatchPath
  })

  const { boardPath, artifactsDir } = getRunBoardPaths(sandbox.getRunDataRoot(), run.runId)
  const injections = db.listInjections(run.runId, node.nodeId, node.attemptSeq)
  if (spec.cliId === 'shell') {
    const upstreamMetaPath = join(metaDir, 'upstream_meta.json')
    await writeJsonAtomically(upstreamMetaPath, {
      runId: run.runId,
      nodeId: node.nodeId,
      attemptSeq: node.attemptSeq,
      upstreamInputs: envelopes.map((up) => ({
        fromNodeId: up.fromNodeId,
        status: up.status,
        summary: up.summary,
        changedFiles: up.gitDiff?.changedFiles ?? [],
        patchFilePath: up.gitDiff?.patchFilePath ?? null
      }))
    })
    return {
      worktreePath,
      worktreeBranch,
      execCwd,
      consumed,
      renderedPrompt: node.promptOverride ?? spec.prompt,
      deliveredInjectionIds: [],
      extraEnv: {
        ORCA_WF_RUN_ID: run.runId,
        ORCA_WF_NODE_ID: node.nodeId,
        ORCA_WF_ATTEMPT_SEQ: String(node.attemptSeq),
        ORCA_WF_META_DIR: metaDir,
        ORCA_WF_UPSTREAM_COUNT: String(envelopes.length),
        ORCA_WF_UPSTREAM_META: upstreamMetaPath,
        ORCA_RUN_BOARD_PATH: boardPath,
        ORCA_RUN_ARTIFACTS_DIR: artifactsDir
      },
      handoff: null,
      injections
    }
  }

  const workspaceDelta =
    isResumeSubTurn && worktreePath
      ? await sandbox.readWorkspaceDeltaSummary(
          worktreePath,
          spec.workspacePolicy === 'ephemeral_dir' ? 'ephemeral_dir' : 'git_worktree'
        )
      : null

  const rawPrefix = await composeAiNodePromptPrefix({
    cliId: spec.cliId,
    repoPath: run.repoPath,
    pinnedSkills: spec.pinnedSkills,
    skillsBridge
  })
  const baseTaskPrompt = node.promptOverride ?? spec.prompt
  const constraintsBytes = Buffer.byteLength(run.spec.globalConstraints.join('\n'), 'utf8')
  const baseBytes = Buffer.byteLength(baseTaskPrompt, 'utf8')
  // Keep rules/skills prefix strictly inside the node's contextBudgetBytes headroom.
  const maxPrefixBytes = Math.max(0, spec.contextBudgetBytes - baseBytes - constraintsBytes - 2048)
  const boundedPrefix =
    rawPrefix && maxPrefixBytes > 64
      ? Buffer.byteLength(rawPrefix, 'utf8') <= maxPrefixBytes
        ? rawPrefix
        : sliceUtf8Safe(rawPrefix, maxPrefixBytes - 16).trimEnd()
      : ''
  const taskPrompt = boundedPrefix ? `${boundedPrefix}\n\n${baseTaskPrompt}` : baseTaskPrompt

  if (run.mode === 'single_chat') {
    const pendingInjections = injections.filter(
      (i) => i.status === 'queued' || i.status === 'dispatched'
    )
    const useNativeSession = Boolean(
      isResumeSubTurn && node.nativeSessionId && supportsNativeSession
    )
    const built = await buildSingleChatPromptAndEnvelope({
      runId: run.runId,
      node: spec,
      attemptSeq: node.attemptSeq,
      subTurnSeq: node.subTurnSeq,
      taskPrompt,
      globalConstraints: run.spec.globalConstraints,
      chatTurns: db.listChatTurns(run.runId, node.nodeId),
      pendingInjections,
      workspaceDeltaSummary: workspaceDelta,
      useNativeSession,
      metaDir
    })
    return {
      worktreePath,
      worktreeBranch,
      execCwd,
      consumed,
      renderedPrompt: built.renderedPrompt,
      deliveredInjectionIds: built.deliveredInjectionIds,
      currentUserMessage: built.currentUserMessage,
      injections
    }
  }

  const rawBoardContext = renderBoundedBoardContext(db, sandbox.getRunDataRoot(), run.runId, 2048)
  const boardBytes = rawBoardContext ? Buffer.byteLength(rawBoardContext, 'utf8') : 0
  const remainingForBoard =
    spec.contextBudgetBytes - Buffer.byteLength(taskPrompt, 'utf8') - constraintsBytes - 2048
  const boardContext = rawBoardContext && boardBytes <= remainingForBoard ? rawBoardContext : null

  const built = await buildContextEnvelopeAndPrompt({
    runId: run.runId,
    node: spec,
    attemptSeq: node.attemptSeq,
    subTurnSeq: node.subTurnSeq,
    taskPrompt,
    globalConstraints: run.spec.globalConstraints,
    upstreamInputs: envelopes,
    localInjections: injections.filter((i) => i.status !== 'cancelled'),
    workspaceDeltaSummary: workspaceDelta,
    boardContext,
    saveHandoffFile: async ({ fromNodeId, filename, content, description }) => {
      const fromSpec = run.spec.nodes.find((n) => n.nodeId === fromNodeId)
      const saved = await writeRunHandoffArtifact({
        db,
        runDataRoot: sandbox.getRunDataRoot(),
        runId: run.runId,
        nodeId: fromNodeId,
        authorLabel: fromSpec?.title ?? fromNodeId,
        filename,
        content,
        description
      })
      return saved.filePath
    },
    metaDir
  })
  return {
    worktreePath,
    worktreeBranch,
    execCwd,
    consumed,
    renderedPrompt: built.renderedPrompt,
    deliveredInjectionIds: built.deliveredInjectionIds,
    handoff: built.handoff,
    injections
  }
}
