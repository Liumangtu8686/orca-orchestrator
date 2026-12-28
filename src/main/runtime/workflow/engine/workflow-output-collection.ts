import type {
  ArtifactManifest,
  WorkflowRunRecord,
  NodeRuntimeRecord,
  WorkflowNodeSpec
} from '#shared/workflow/workflow-types'
import type { CliExecutionExitResult } from '../adapters/cli-adapter-types'
import type { WorkflowEngine } from './workflow-engine'
import {
  collectChatOnlyOutputs,
  collectEphemeralDirOutputs
} from '../sandbox/ephemeral-output-collector'
import { collectWorktreeOutputs } from '../sandbox/sandbox-context-collector'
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

  return await collectWorktreeOutputs({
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
}
