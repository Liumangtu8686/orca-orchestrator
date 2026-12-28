import { randomUUID } from 'node:crypto'
import { mkdir, open, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  ArtifactManifest,
  WorkflowApplyMode,
  WorkflowApplyResultData,
  WorkflowMutationResult,
  WorkflowRunRecord
} from '../../../../shared/workflow/workflow-types'
import type { WorkflowEngine } from './workflow-engine'
import { failMutation } from './workflow-interventions'

const PREVIEW_DIFF_MAX_BYTES = 65_536

export type ApplyResultParams = {
  runId: string
  nodeId: string
  idempotencyKey?: string
  mode: WorkflowApplyMode
  branchName?: string
  expectedManifestId?: string
}

async function readPreviewSlice(
  filePath: string
): Promise<{ content: string; truncated: boolean }> {
  const st = await stat(filePath)
  const toRead = Math.min(PREVIEW_DIFF_MAX_BYTES, st.size)
  const fh = await open(filePath, 'r')
  try {
    const buf = Buffer.allocUnsafe(toRead)
    const { bytesRead } = await fh.read(buf, 0, toRead, 0)
    return {
      content: buf.subarray(0, bytesRead).toString('utf8'),
      truncated: bytesRead < st.size
    }
  } finally {
    await fh.close()
  }
}

function validateApplyPreconditions(
  engine: WorkflowEngine,
  params: ApplyResultParams
):
  | { ok: true; run: WorkflowRunRecord; manifest: ArtifactManifest; repoPath: string }
  | { ok: false; error: WorkflowMutationResult<never> } {
  const run = engine.db.getRun(params.runId)
  if (!run) {
    return { ok: false, error: failMutation('RUN_NOT_FOUND', `Run ${params.runId} not found`) }
  }
  const node = engine.db.getNode(params.runId, params.nodeId)
  if (!node) {
    return {
      ok: false,
      error: failMutation('NODE_NOT_FOUND', `Node ${params.nodeId} not found`)
    }
  }
  if (!run.repoPath || !run.baseCommitSha) {
    return {
      ok: false,
      error: failMutation(
        'INVALID_STATE_TRANSITION',
        'applyResult requires a Git-backed run with repoPath and baseCommitSha',
        false,
        node
      )
    }
  }
  const canPreviewPending =
    params.mode === 'preview' &&
    node.status === 'WaitingApproval' &&
    node.approvalPhase === 'post_run'
  if (node.status !== 'Done' && !canPreviewPending) {
    return {
      ok: false,
      error: failMutation(
        'INVALID_STATE_TRANSITION',
        `Node must be Done before applyResult (${params.mode}); current status: ${node.status}`,
        false,
        node
      )
    }
  }
  const manifestId = node.pendingApprovalManifestId ?? node.currentManifestId
  if (!manifestId) {
    return {
      ok: false,
      error: failMutation(
        'INVALID_STATE_TRANSITION',
        `Node ${params.nodeId} has no artifact manifest to apply`,
        false,
        node
      )
    }
  }
  if (params.expectedManifestId && params.expectedManifestId !== manifestId) {
    return {
      ok: false,
      error: failMutation(
        'MANIFEST_SUPERSEDED',
        `Expected manifest ${params.expectedManifestId}, current is ${manifestId}`,
        false,
        node
      )
    }
  }
  const manifest = engine.db.getManifest(manifestId)
  if (!manifest || manifest.superseded) {
    return {
      ok: false,
      error: failMutation(
        'MANIFEST_SUPERSEDED',
        `Manifest ${manifestId} is superseded`,
        false,
        node
      )
    }
  }
  if (manifest.patchTruncated) {
    return {
      ok: false,
      error: failMutation(
        'PATCH_TRUNCATED_UNAPPLIABLE',
        'Manifest patch is truncated and cannot be safely applied',
        false,
        node
      )
    }
  }
  return { ok: true, run, manifest, repoPath: run.repoPath }
}

async function runPreview(
  engine: WorkflowEngine,
  repoPath: string,
  manifest: ArtifactManifest
): Promise<WorkflowMutationResult<WorkflowApplyResultData>> {
  let diffPreview = ''
  let diffPreviewTruncated = false
  let canApplyCleanly = true
  let conflictDetails: string | null = null

  const statusOut = (
    await engine.sandbox.runGitInRepo(repoPath, ['status', '--porcelain']).catch(() => '')
  ).trim()
  const workingTreeDirty = statusOut.length > 0

  if (manifest.patchFilePath && manifest.patchBytes > 0) {
    try {
      const slice = await readPreviewSlice(manifest.patchFilePath)
      diffPreview = slice.content
      diffPreviewTruncated = slice.truncated
    } catch {
      return failMutation(
        'SANDBOX_CORRUPTED',
        `Manifest patch file missing on disk: ${manifest.patchFilePath}`
      )
    }
    try {
      await engine.sandbox.runGitInRepo(repoPath, ['apply', '--check', manifest.patchFilePath])
    } catch (err) {
      canApplyCleanly = false
      conflictDetails = err instanceof Error ? err.message : String(err)
    }
  }

  return {
    ok: true,
    data: {
      mode: 'preview',
      manifestId: manifest.manifestId,
      baseCommitSha: manifest.baseCommitSha,
      summary: manifest.summary,
      changedFiles: manifest.changedFiles,
      patchBytes: manifest.patchBytes,
      diffPreview,
      diffPreviewTruncated,
      canApplyCleanly,
      conflictDetails,
      workingTreeDirty
    }
  }
}

async function runApplyToWorkingTree(
  engine: WorkflowEngine,
  repoPath: string,
  manifest: ArtifactManifest
): Promise<WorkflowMutationResult<WorkflowApplyResultData>> {
  if (!manifest.patchFilePath || manifest.patchBytes === 0) {
    return {
      ok: true,
      data: {
        mode: 'apply_to_working_tree',
        manifestId: manifest.manifestId,
        applied: true,
        changedFiles: manifest.changedFiles
      }
    }
  }

  return engine.sandbox.withRepoCommonDirLock(repoPath, async () => {
    try {
      await engine.sandbox.runGitInRepo(repoPath, ['apply', '--check', manifest.patchFilePath!])
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return failMutation(
        'PATCH_APPLY_CONFLICT',
        `Patch cannot be applied cleanly to working tree (main workspace left untouched): ${msg}`
      )
    }
    try {
      await engine.sandbox.runGitInRepo(repoPath, ['apply', manifest.patchFilePath!])
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return failMutation('PATCH_APPLY_CONFLICT', `git apply failed: ${msg}`)
    }
    return {
      ok: true,
      data: {
        mode: 'apply_to_working_tree',
        manifestId: manifest.manifestId,
        applied: true,
        changedFiles: manifest.changedFiles
      }
    }
  })
}

async function resolveGitCommitIdentityArgs(
  engine: WorkflowEngine,
  repoPath: string
): Promise<string[]> {
  const args: string[] = []
  const userName = (
    await engine.sandbox.runGitInRepo(repoPath, ['config', '--get', 'user.name']).catch(() => '')
  ).trim()
  const userEmail = (
    await engine.sandbox.runGitInRepo(repoPath, ['config', '--get', 'user.email']).catch(() => '')
  ).trim()
  if (!userName) {
    args.push('-c', 'user.name=Orca Orchestrator')
  }
  if (!userEmail) {
    args.push('-c', 'user.email=orchestrator@orca.local')
  }
  return args
}

async function runCreateBranch(
  engine: WorkflowEngine,
  run: WorkflowRunRecord,
  repoPath: string,
  manifest: ArtifactManifest,
  requestedBranchName?: string
): Promise<WorkflowMutationResult<WorkflowApplyResultData>> {
  const defaultBranch = `orca-result/${run.runId.replace(/^run_/, '')}-${manifest.nodeId}-a${manifest.attemptSeq}`
  const branchName = requestedBranchName?.trim() || defaultBranch

  try {
    await engine.sandbox.runGitInRepo(repoPath, ['check-ref-format', '--branch', branchName])
  } catch {
    return failMutation('SCHEMA_VALIDATION_FAILED', `Invalid Git branch name: "${branchName}"`)
  }

  let tempWorktree: string | null = null
  let keepBranch = false
  try {
    return await engine.sandbox.withRepoCommonDirLock(repoPath, async () => {
      const existing = (
        await engine.sandbox
          .runGitInRepo(repoPath, ['branch', '--list', branchName])
          .catch(() => '')
      ).trim()
      if (existing) {
        return failMutation(
          'PATCH_APPLY_CONFLICT',
          `Target branch "${branchName}" already exists; choose a different branchName`
        )
      }

      const wtPath = join(
        dirname(engine.sandbox.getNodeMetaDir(run.runId, manifest.nodeId, manifest.attemptSeq)),
        `apply-wt-${randomUUID().slice(0, 8)}`
      )
      await mkdir(dirname(wtPath), { recursive: true })
      try {
        await engine.sandbox.runGitInRepo(repoPath, [
          'worktree',
          'add',
          '-b',
          branchName,
          wtPath,
          run.baseCommitSha!
        ])
        tempWorktree = wtPath
        if (manifest.patchFilePath && manifest.patchBytes > 0) {
          try {
            await engine.sandbox.runGitInRepo(wtPath, ['apply', '--check', manifest.patchFilePath])
            await engine.sandbox.runGitInRepo(wtPath, ['apply', manifest.patchFilePath])
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            return failMutation('PATCH_APPLY_CONFLICT', `Patch conflict on baseCommitSha: ${msg}`)
          }
          await engine.sandbox.runGitInRepo(wtPath, ['add', '-A'])
          const identityArgs = await resolveGitCommitIdentityArgs(engine, repoPath)
          await engine.sandbox.runGitInRepo(wtPath, [
            ...identityArgs,
            'commit',
            '--allow-empty',
            '-m',
            `Apply workflow result: ${manifest.nodeId} (${manifest.manifestId})`
          ])
        }
        const commitSha = (await engine.sandbox.runGitInRepo(wtPath, ['rev-parse', 'HEAD'])).trim()
        keepBranch = true
        return {
          ok: true,
          data: {
            mode: 'create_branch',
            manifestId: manifest.manifestId,
            branchName,
            commitSha,
            changedFiles: manifest.changedFiles
          }
        }
      } catch (err) {
        return failMutation(
          'INTERNAL_ERROR',
          `Failed to create branch "${branchName}": ${err instanceof Error ? err.message : String(err)}`
        )
      }
    })
  } finally {
    // Run persistent 6-step teardown OUTSIDE common-dir lock (preserves branch on success, cleans failed branch + handles on failure).
    if (tempWorktree) {
      await engine.sandbox
        .teardownWorktreeSafely({
          repoPath,
          runId: run.runId,
          nodeId: manifest.nodeId,
          attemptSeq: manifest.attemptSeq,
          worktreePath: tempWorktree,
          worktreeBranch: keepBranch ? null : branchName,
          workspaceKind: 'git_worktree'
        })
        .catch(() => {})
    }
  }
}

export async function executeApplyResult(
  engine: WorkflowEngine,
  params: ApplyResultParams
): Promise<WorkflowMutationResult<WorkflowApplyResultData>> {
  const pre = validateApplyPreconditions(engine, params)
  if (!pre.ok) {
    return pre.error
  }
  if (params.mode === 'preview') {
    return runPreview(engine, pre.repoPath, pre.manifest)
  }
  if (params.mode === 'apply_to_working_tree') {
    return runApplyToWorkingTree(engine, pre.repoPath, pre.manifest)
  }
  return runCreateBranch(engine, pre.run, pre.repoPath, pre.manifest, params.branchName)
}
