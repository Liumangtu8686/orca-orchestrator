import { join } from 'node:path'
import type {
  ArtifactManifest,
  WorkflowRunRecord,
  NodeRuntimeRecord,
  WorkflowNodeSpec
} from '#shared/workflow/workflow-types'
import type { CliExecutionExitResult } from '../adapters/cli-adapter-types'
import type { WorkflowEngine } from './workflow-engine'
import { collectDirectTargetOutputs } from '../sandbox/direct-target-workspace'
import {
  collectChatOnlyOutputs,
  collectEphemeralDirOutputs
} from '../sandbox/ephemeral-output-collector'
import { snapshotDiscoveredMediaArtifacts } from '../sandbox/discovered-media-artifacts'
import {
  collectWorktreeOutputs,
  MAX_SINGLE_ATTACHMENT_BYTES,
  snapshotFileSafely,
  writeJsonAtomically
} from '../sandbox/sandbox-context-collector'
import { writeRunHandoffArtifact } from './workflow-run-board'

export async function collectSuccessfulOutputs(
  engine: WorkflowEngine,
  run: WorkflowRunRecord,
  nodeId: string,
  preNode: NodeRuntimeRecord,
  spec: WorkflowNodeSpec,
  exit: CliExecutionExitResult
): Promise<{ manifest: ArtifactManifest; manifestPath: string }> {
  const metaDir = engine.sandbox.getNodeMetaDir(run.runId, nodeId, preNode.attemptSeq)
  const saveFullSummaryFile = async (filename: string, content: string): Promise<string> => {
    const saved = await writeRunHandoffArtifact({
      db: engine.db,
      runDataRoot: engine.sandbox.getRunDataRoot(),
      runId: run.runId,
      nodeId,
      authorLabel: spec.title || nodeId,
      filename,
      content,
      mime: 'text/markdown',
      description: `${spec.title || nodeId} 完整输出原文`
    })
    return saved.filePath
  }
  const fullSummaryText = exit.fullAssistantText ?? exit.assistantSummary
  if (spec.workspacePolicy === 'none') {
    return await collectChatOnlyOutputs({
      runId: run.runId,
      nodeId,
      attemptSeq: preNode.attemptSeq,
      metaDir,
      summaryText: exit.assistantSummary,
      fullSummaryText,
      saveFullSummaryFile
    })
  }
  if (spec.workspacePolicy === 'ephemeral_dir' && preNode.worktreePath) {
    const direct = await collectDirectTargetOutputs({
      runId: run.runId,
      nodeId,
      attemptSeq: preNode.attemptSeq,
      targetDir: preNode.worktreePath,
      metaDir,
      summaryText: exit.assistantSummary,
      fullSummaryText,
      saveFullSummaryFile
    })
    if (direct) {
      return direct
    }
    return await collectEphemeralDirOutputs({
      runId: run.runId,
      nodeId,
      attemptSeq: preNode.attemptSeq,
      ephemeralDir: preNode.worktreePath,
      metaDir,
      summaryText: exit.assistantSummary,
      fullSummaryText,
      saveFullSummaryFile,
      expectedArtifacts: spec.expectedArtifacts
    })
  }

  const collected = await collectWorktreeOutputs({
    runId: run.runId,
    nodeId,
    attemptSeq: preNode.attemptSeq,
    baseCommitSha: run.baseCommitSha,
    worktreePath: preNode.worktreePath,
    metaDir,
    summaryText: exit.assistantSummary,
    fullSummaryText,
    saveFullSummaryFile,
    expectedArtifacts: spec.expectedArtifacts
  })
  const rootDir = preNode.worktreePath
  if (!rootDir) {
    return collected
  }
  const discovered = await snapshotDiscoveredMediaArtifacts({
    rootDir,
    snapshotDir: join(metaDir, 'snapshots'),
    maxBytes: MAX_SINGLE_ATTACHMENT_BYTES,
    snapshot: snapshotFileSafely,
    changedFiles: collected.manifest.changedFiles,
    already: collected.manifest.artifacts
  })
  if (discovered.length === 0) {
    return collected
  }
  collected.manifest.artifacts.push(...discovered)
  await writeJsonAtomically(collected.manifestPath, collected.manifest)
  return collected
}
