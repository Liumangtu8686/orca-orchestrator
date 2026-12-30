import { lstat } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { BlueprintOutputPromotion } from '../../../../shared/workflow/workflow-phase6a-types'
import type {
  ArtifactManifest,
  ArtifactSnapshotEntry,
  WorkflowEventRecord
} from '../../../../shared/workflow/workflow-types'
import { saveBlueprintState } from '../blueprint/blueprint-scheduler'
import type { WorkflowEngine } from '../engine/workflow-engine'
import { readTargetBaseIndex } from './directory-snapshot'
import { retargetNamedPath, retargetRelativePath } from './promotion-plan'
import { discardSandboxTree, markSandboxRetained, reclaimWorkflowSandboxes } from './sandbox-gc'
import { promoteRunSandboxes, readEphemeralBaseline } from './sandbox-output-promoter'

const MAX_STORED_PATHS = 50

export async function promoteCompletedBlueprintOutputs(
  engine: WorkflowEngine,
  runId: string
): Promise<void> {
  const preview = engine.db.getRun(runId)
  if (!preview?.blueprintState || preview.state !== 'Completed') {
    return
  }
  const targetDir = preview.repoPath?.trim()
  if (!targetDir) {
    await reclaimRunSandboxes(engine)
    return
  }
  if (preview.blueprintState.outputPromotion) {
    await reclaimRunSandboxes(engine)
    return
  }
  const problem = await targetDirProblem(targetDir)
  if (problem) {
    await saveReceipt(engine, runId, {
      targetDir,
      copied: [],
      copiedCount: 0,
      conflicts: [problem]
    })
    await reclaimRunSandboxes(engine)
    return
  }
  const runtimeNodes = new Map(engine.db.listNodes(runId).map((node) => [node.nodeId, node]))
  const selected = []
  for (const spec of preview.spec.nodes) {
    if (spec.workspacePolicy !== 'ephemeral_dir' && spec.workspacePolicy !== 'isolated_worktree') {
      continue
    }
    const node = runtimeNodes.get(spec.nodeId)
    if (!node?.worktreePath) {
      continue
    }
    const metaDir = engine.sandbox.getNodeMetaDir(runId, node.nodeId, node.attemptSeq)
    selected.push({
      nodeId: node.nodeId,
      policy: spec.workspacePolicy,
      sandboxDir: node.worktreePath,
      baseline:
        spec.workspacePolicy === 'ephemeral_dir' ? await readEphemeralBaseline(metaDir) : {},
      targetBase: spec.workspacePolicy === 'ephemeral_dir' ? await readTargetBaseIndex(metaDir) : {}
    })
  }
  const promoted = await promoteRunSandboxes({
    nodes: selected,
    targetDir,
    runGit: (sandboxDir, gitArgs) => engine.sandbox.runGitInRepo(sandboxDir, gitArgs)
  })
  for (const part of promoted.parts) {
    if (part.retainSandbox) {
      await markSandboxRetained(engine.sandbox.getRunDataRoot(), part.sandboxDir)
    }
  }
  const retainedSandboxes = promoted.parts
    .filter((part) => part.retainSandbox)
    .map((part) => part.sandboxDir)
  const saved = await saveReceipt(
    engine,
    runId,
    {
      targetDir,
      copied: promoted.copied.slice(0, MAX_STORED_PATHS),
      copiedCount: promoted.copied.length,
      conflicts: promoted.conflicts.slice(0, MAX_STORED_PATHS),
      ...(retainedSandboxes.length > 0 ? { retainedSandboxes } : {})
    },
    promoted.parts
  )
  if (!saved) {
    await reclaimRunSandboxes(engine)
    return
  }
  for (const part of promoted.parts) {
    if (part.retainSandbox || resolve(part.sandboxDir) === resolve(targetDir)) {
      continue
    }
    const node = runtimeNodes.get(part.nodeId)
    if (part.policy === 'isolated_worktree') {
      await engine.sandbox
        .teardownWorktreeSafely({
          repoPath: preview.repoPath,
          runId,
          nodeId: part.nodeId,
          attemptSeq: node?.attemptSeq ?? 1,
          worktreePath: part.sandboxDir,
          worktreeBranch: node?.worktreeBranch ?? null,
          workspaceKind: 'git_worktree'
        })
        .catch(() => {})
      continue
    }
    await discardSandboxTree(part.sandboxDir).catch(() => {})
  }
  await reclaimRunSandboxes(engine)
}

async function saveReceipt(
  engine: WorkflowEngine,
  runId: string,
  receipt: BlueprintOutputPromotion,
  parts: readonly { nodeId: string; renames: { from: string; to: string }[] }[] = []
): Promise<boolean> {
  const events: WorkflowEventRecord[] = []
  const saved = await engine.withRunLock(runId, () => {
    let wrote = false
    engine.db.transaction(() => {
      const fresh = engine.db.getRun(runId)
      if (
        !fresh?.blueprintState ||
        fresh.state !== 'Completed' ||
        fresh.blueprintState.outputPromotion
      ) {
        return
      }
      applyRenames(engine, runId, fresh.blueprintState.attempts, parts)
      saveBlueprintState(
        engine,
        runId,
        { ...fresh.blueprintState, outputPromotion: receipt },
        new Date().toISOString(),
        events
      )
      wrote = true
    })
    return wrote
  })
  if (saved) {
    engine.broadcastEvents(events)
  }
  return saved
}

function applyRenames(
  engine: WorkflowEngine,
  runId: string,
  attempts: { nodeId: string; manifestId: string | null; artifacts: ArtifactSnapshotEntry[] }[],
  parts: readonly { nodeId: string; renames: { from: string; to: string }[] }[]
): void {
  const seen = new Set<string>()
  const renameFor = (nodeId: string): { from: string; to: string }[] =>
    parts.find((part) => part.nodeId === nodeId)?.renames ?? []
  const saveManifest = (nodeId: string, manifestId: string | null): void => {
    const renames = renameFor(nodeId)
    if (!manifestId || renames.length === 0 || seen.has(manifestId)) {
      return
    }
    seen.add(manifestId)
    const manifest = engine.db.getManifest(manifestId)
    if (manifest && retargetManifest(manifest, renames)) {
      engine.db.saveManifest(manifest)
    }
  }
  for (const attempt of attempts) {
    const renames = renameFor(attempt.nodeId)
    if (renames.length === 0) {
      continue
    }
    for (const artifact of attempt.artifacts) {
      retargetNamedPath(artifact, renames)
    }
    saveManifest(attempt.nodeId, attempt.manifestId)
  }
  for (const node of engine.db.listNodes(runId)) {
    saveManifest(node.nodeId, node.currentManifestId)
  }
}

function retargetManifest(
  manifest: ArtifactManifest,
  renames: readonly { from: string; to: string }[]
): boolean {
  let changed = false
  for (const file of manifest.changedFiles) {
    const next = retargetRelativePath(file.path, renames)
    if (next !== file.path) {
      file.path = next
      changed = true
    }
  }
  for (const artifact of manifest.artifacts) {
    if (retargetNamedPath(artifact, renames)) {
      changed = true
    }
  }
  return changed
}

async function targetDirProblem(targetDir: string): Promise<string | null> {
  try {
    const st = await lstat(targetDir)
    return st.isDirectory() ? null : '回写失败：选中的路径不是文件夹'
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return `回写失败：${message.slice(0, 300)}`
  }
}

async function reclaimRunSandboxes(engine: WorkflowEngine): Promise<void> {
  await reclaimWorkflowSandboxes({
    runDataRoot: engine.sandbox.getRunDataRoot(),
    runs: engine.db.listRuns()
  })
}
