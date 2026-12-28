import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { access, lstat, mkdir, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { PendingSandboxCleanupRecord } from '../../../../shared/workflow/workflow-types'
import { generateLowercaseId } from '../../../../shared/workflow/workflow-validation'
import type { WorkflowDb } from '../db/workflow-db'
import { seedAndSnapshotEphemeralDir } from './ephemeral-output-collector'

const execFileAsync = promisify(execFile)

const WINDOWS_PATH_BUDGET = 220
const RENAME_BACKOFF_MS = [100, 250, 500, 1000, 2000]
const GIT_LOCK_BACKOFF_MS = [80, 200, 500, 1000]

export type WatcherDrainHooks = {
  blockAndDrain?(worktreePath: string, budgetMs: number): Promise<void>
}

export type NodeSandboxManagerOptions = {
  worktreeRoot: string
  runDataRoot: string
  db: WorkflowDb
  watcherHooks?: WatcherDrainHooks
  watcherDrainBudgetMs?: number
}

export type CreatedSandbox = {
  worktreePath: string
  worktreeBranch: string
  metaDir: string
}

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function shortHash(value: string, length = 8): string {
  return createHash('sha256').update(value.toLowerCase()).digest('hex').slice(0, length)
}

function normalizeCommonDirKey(commonDir: string): string {
  const resolved = resolve(commonDir)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export class NodeSandboxManager {
  private readonly commonDirLocks = new Map<string, Promise<void>>()
  private readonly watcherDrainBudgetMs: number

  constructor(private readonly options: NodeSandboxManagerOptions) {
    this.watcherDrainBudgetMs = options.watcherDrainBudgetMs ?? 5000
  }

  getRunDataRoot(): string {
    return this.options.runDataRoot
  }

  getRunDir(runId: string): string {
    return join(this.options.runDataRoot, runId.toLowerCase())
  }

  getRunBoardPath(runId: string): string {
    return join(this.getRunDir(runId), 'board.md')
  }

  getRunArtifactsDir(runId: string): string {
    return join(this.getRunDir(runId), 'artifacts')
  }

  getNodeMetaDir(runId: string, nodeId: string, attemptSeq: number): string {
    return join(
      this.options.runDataRoot,
      runId.toLowerCase(),
      'nodes',
      nodeId.toLowerCase(),
      `a${attemptSeq}`
    )
  }

  buildWorktreePath(repoPath: string, runId: string, nodeId: string, attemptSeq: number): string {
    const repoTag = shortHash(repoPath, 8)
    const runTag = shortHash(runId, 12)
    return join(
      this.options.worktreeRoot,
      repoTag,
      runTag,
      `${nodeId.toLowerCase()}-a${attemptSeq}`
    )
  }

  buildBranchName(runId: string, nodeId: string, attemptSeq: number): string {
    return `orca-wf/${runId.toLowerCase()}/${nodeId.toLowerCase()}-a${attemptSeq}`
  }

  async resolveCommitSha(repoPath: string, ref: string): Promise<string> {
    const out = await this.execGit(repoPath, ['rev-parse', '--verify', `${ref}^{commit}`])
    return out.trim()
  }

  async resolveGitCommonDir(repoPath: string): Promise<string> {
    const out = await this.execGit(repoPath, ['rev-parse', '--git-common-dir'])
    return resolve(repoPath, out.trim())
  }

  buildEphemeralDirPath(runId: string, nodeId: string, attemptSeq: number): string {
    const runTag = shortHash(runId, 12)
    return join(
      this.options.worktreeRoot,
      'ephem',
      runTag,
      `${nodeId.toLowerCase()}-a${attemptSeq}`
    )
  }

  async createChatOnlyCwd(runId: string, nodeId: string, attemptSeq: number): Promise<string> {
    const dir = join(this.getNodeMetaDir(runId, nodeId, attemptSeq), 'chat_cwd')
    await mkdir(dir, { recursive: true })
    return dir
  }

  async createEphemeralWorkspace(args: {
    sourceDir: string | null
    runId: string
    nodeId: string
    attemptSeq: number
  }): Promise<{ ephemeralDir: string; metaDir: string }> {
    const ephemeralDir = this.buildEphemeralDirPath(args.runId, args.nodeId, args.attemptSeq)
    const metaDir = this.getNodeMetaDir(args.runId, args.nodeId, args.attemptSeq)
    if (process.platform === 'win32' && ephemeralDir.length > WINDOWS_PATH_BUDGET) {
      throw new Error(
        `SCHEMA_VALIDATION_FAILED: Ephemeral path exceeds Windows budget (${ephemeralDir.length} > ${WINDOWS_PATH_BUDGET}): ${ephemeralDir}`
      )
    }
    const alreadyExists = await access(ephemeralDir).then(
      () => true,
      () => false
    )
    if (alreadyExists) {
      throw new Error(
        `SANDBOX_CORRUPTED: Refusing to reuse existing ephemeral directory: ${ephemeralDir}`
      )
    }
    if (args.sourceDir) {
      const st = await lstat(args.sourceDir).catch(() => null)
      if (!st || !st.isDirectory()) {
        throw new Error(
          `SCHEMA_VALIDATION_FAILED: sourceDir is not a valid directory: ${args.sourceDir}`
        )
      }
    }
    await seedAndSnapshotEphemeralDir({
      sourceDir: args.sourceDir,
      ephemeralDir,
      metaDir
    })
    return { ephemeralDir, metaDir }
  }

  async withRepoCommonDirLock<T>(repoPath: string, fn: () => Promise<T>): Promise<T> {
    const commonDir = await this.resolveGitCommonDir(repoPath)
    return this.withCommonDirLock(commonDir, fn)
  }

  async runGitInRepo(repoPath: string, args: string[]): Promise<string> {
    return this.execGit(repoPath, args)
  }

  async readWorkspaceDeltaSummary(
    worktreePath: string,
    workspaceKind: 'git_worktree' | 'ephemeral_dir' = 'git_worktree'
  ): Promise<string> {
    if (workspaceKind === 'ephemeral_dir') {
      return '(ephemeral non-git workspace active)'
    }
    const status = (await this.execGit(worktreePath, ['status', '--short'])).trim()
    return status || '(clean working tree)'
  }

  /** Creates a strictly isolated worktree (explicitly NO symlinkPaths or sharedDirectories). */
  async createIsolatedWorktree(args: {
    repoPath: string
    baseCommitSha: string
    runId: string
    nodeId: string
    attemptSeq: number
    applyPatchPath?: string | null
  }): Promise<CreatedSandbox> {
    const worktreePath = this.buildWorktreePath(
      args.repoPath,
      args.runId,
      args.nodeId,
      args.attemptSeq
    )
    const worktreeBranch = this.buildBranchName(args.runId, args.nodeId, args.attemptSeq)
    const metaDir = this.getNodeMetaDir(args.runId, args.nodeId, args.attemptSeq)

    if (process.platform === 'win32' && worktreePath.length > WINDOWS_PATH_BUDGET) {
      throw new Error(
        `SCHEMA_VALIDATION_FAILED: Worktree path exceeds Windows budget (${worktreePath.length} > ${WINDOWS_PATH_BUDGET}): ${worktreePath}`
      )
    }

    await mkdir(dirname(worktreePath), { recursive: true })
    await mkdir(metaDir, { recursive: true })

    const commonDir = await this.resolveGitCommonDir(args.repoPath)
    await this.withCommonDirLock(commonDir, async () => {
      await this.execGitWithLockRetry(args.repoPath, [
        'worktree',
        'add',
        '-b',
        worktreeBranch,
        worktreePath,
        args.baseCommitSha
      ])
    })

    if (args.applyPatchPath) {
      try {
        await this.applyPatchStrictly(worktreePath, args.applyPatchPath)
      } catch (err) {
        // Clean up newly created worktree/branch immediately so patch failure leaves zero orphans (P1-12).
        await this.teardownWorktreeSafely({
          repoPath: args.repoPath,
          runId: args.runId,
          nodeId: args.nodeId,
          attemptSeq: args.attemptSeq,
          worktreePath,
          worktreeBranch
        }).catch(() => {})
        throw err
      }
    }

    return { worktreePath, worktreeBranch, metaDir }
  }

  private async applyPatchStrictly(worktreePath: string, patchPath: string): Promise<void> {
    try {
      await this.execGit(worktreePath, ['apply', '--3way', '--check', patchPath])
      await this.execGit(worktreePath, ['apply', '--3way', patchPath])
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      throw new Error(`PATCH_APPLY_CONFLICT: Failed to apply upstream patch cleanly: ${msg}`)
    }
  }

  /**
   * 6-step Windows-hardened safe teardown (aligned with Orca worktree-trash-rename + single-entry admin staging).
   * Non-blocking for retry: if rename/delete hits EBUSY/EPERM, records persistent cleanup entry so new attempt proceeds on a new path.
   */
  async teardownWorktreeSafely(args: {
    repoPath: string | null
    runId: string
    nodeId: string
    attemptSeq: number
    worktreePath: string
    worktreeBranch: string | null
    workspaceKind?: 'git_worktree' | 'ephemeral_dir'
  }): Promise<{ cleaned: boolean; queuedCleanupId: string | null; error?: string }> {
    const now = new Date().toISOString()
    const workspaceKind = args.workspaceKind ?? (args.repoPath ? 'git_worktree' : 'ephemeral_dir')
    const cleanupRecord: PendingSandboxCleanupRecord = {
      cleanupId: generateLowercaseId('cln'),
      runId: args.runId,
      nodeId: args.nodeId,
      attemptSeq: args.attemptSeq,
      repoPath: args.repoPath,
      worktreePath: args.worktreePath,
      trashPath: null,
      branchName: args.worktreeBranch,
      workspaceKind,
      stage: 'pending_rename',
      lastError: null,
      retryCount: 0,
      createdAt: now,
      updatedAt: now
    }

    // Step 2: Block & drain watchers bound to this path.
    if (this.options.watcherHooks?.blockAndDrain) {
      await this.options.watcherHooks
        .blockAndDrain(args.worktreePath, this.watcherDrainBudgetMs)
        .catch(() => {})
    }

    // Step 3: Probe gitdir identity marker before touching filesystem (git_worktree only).
    const adminDir =
      workspaceKind === 'git_worktree'
        ? await this.readLinkedWorktreeAdminDir(args.worktreePath)
        : null

    // Persist cleanup record BEFORE rename so crashes mid-teardown are always recoverable (P1-12).
    this.options.db.upsertSandboxCleanup(cleanupRecord)

    // Step 4: Exponential backoff atomic trash rename on same volume.
    const trashResult = await this.renameToTrashWithBackoff(args.worktreePath)
    if (!trashResult.ok) {
      cleanupRecord.lastError = trashResult.error
      cleanupRecord.updatedAt = new Date().toISOString()
      this.options.db.upsertSandboxCleanup(cleanupRecord)
      return { cleaned: false, queuedCleanupId: cleanupRecord.cleanupId, error: trashResult.error }
    }
    cleanupRecord.trashPath = trashResult.trashPath
    cleanupRecord.stage =
      workspaceKind === 'git_worktree' && args.repoPath
        ? 'pending_admin_remove'
        : 'pending_trash_delete'
    cleanupRecord.updatedAt = new Date().toISOString()
    this.options.db.upsertSandboxCleanup(cleanupRecord)

    // Step 5: Single-entry verified admin staging removal + temp branch deletion under common-dir lock.
    if (workspaceKind === 'git_worktree' && args.repoPath) {
      try {
        const commonDir = await this.resolveGitCommonDir(args.repoPath)
        await this.withCommonDirLock(commonDir, async () => {
          if (adminDir) {
            await this.stageAndDisposeAdminDir(commonDir, adminDir, args.worktreePath)
          }
          if (args.worktreeBranch) {
            await this.deleteBranchIfPresent(args.repoPath!, args.worktreeBranch)
          }
        })
      } catch (err) {
        cleanupRecord.lastError = err instanceof Error ? err.message : String(err)
        cleanupRecord.updatedAt = new Date().toISOString()
        this.options.db.upsertSandboxCleanup(cleanupRecord)
        return {
          cleaned: false,
          queuedCleanupId: cleanupRecord.cleanupId,
          error: cleanupRecord.lastError
        }
      }
    }

    // Step 6: Remove trash directory (on failure, persist for background/startup compensation).
    cleanupRecord.stage = 'pending_trash_delete'
    cleanupRecord.updatedAt = new Date().toISOString()
    this.options.db.upsertSandboxCleanup(cleanupRecord)
    if (trashResult.trashPath) {
      try {
        await rm(trashResult.trashPath, {
          recursive: true,
          force: true,
          maxRetries: 3,
          retryDelay: 150
        })
      } catch (err) {
        cleanupRecord.lastError = err instanceof Error ? err.message : String(err)
        cleanupRecord.updatedAt = new Date().toISOString()
        this.options.db.upsertSandboxCleanup(cleanupRecord)
        return {
          cleaned: false,
          queuedCleanupId: cleanupRecord.cleanupId,
          error: cleanupRecord.lastError
        }
      }
    }

    cleanupRecord.stage = 'done'
    cleanupRecord.lastError = null
    cleanupRecord.updatedAt = new Date().toISOString()
    this.options.db.upsertSandboxCleanup(cleanupRecord)
    return { cleaned: true, queuedCleanupId: null }
  }

  /** Replays persisted sandbox cleanup records (called on startup recovery and periodic sweep). */
  async drainPendingCleanups(): Promise<number> {
    const records = this.options.db.listPendingSandboxCleanups()
    let resolvedCount = 0
    for (const rec of records) {
      try {
        if (rec.stage === 'pending_rename' && rec.worktreePath) {
          const renamed = await this.renameToTrashWithBackoff(rec.worktreePath)
          if (!renamed.ok) {
            rec.retryCount += 1
            rec.lastError = renamed.error
            rec.updatedAt = new Date().toISOString()
            this.options.db.upsertSandboxCleanup(rec)
            continue
          }
          rec.trashPath = renamed.trashPath
          rec.stage =
            rec.workspaceKind === 'ephemeral_dir' || !rec.repoPath
              ? 'pending_trash_delete'
              : 'pending_admin_remove'
        }
        if (rec.stage === 'pending_admin_remove' && rec.repoPath) {
          const commonDir = await this.resolveGitCommonDir(rec.repoPath)
          await this.withCommonDirLock(commonDir, async () => {
            if (rec.worktreePath) {
              const adminDir = await this.findAdminDirByWorktreePath(commonDir, rec.worktreePath)
              if (adminDir) {
                await this.stageAndDisposeAdminDir(commonDir, adminDir, rec.worktreePath)
              }
            }
            if (rec.branchName) {
              await this.deleteBranchIfPresent(rec.repoPath!, rec.branchName)
            }
          })
          rec.stage = 'pending_trash_delete'
        } else if (rec.stage === 'pending_admin_remove') {
          rec.stage = 'pending_trash_delete'
        }
        if (rec.stage === 'pending_trash_delete' && rec.trashPath) {
          await rm(rec.trashPath, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 })
        }
        rec.stage = 'done'
        rec.lastError = null
        rec.updatedAt = new Date().toISOString()
        this.options.db.upsertSandboxCleanup(rec)
        resolvedCount += 1
      } catch (err) {
        rec.retryCount += 1
        rec.lastError = err instanceof Error ? err.message : String(err)
        rec.updatedAt = new Date().toISOString()
        this.options.db.upsertSandboxCleanup(rec)
      }
    }
    return resolvedCount
  }

  private async readLinkedWorktreeAdminDir(worktreePath: string): Promise<string | null> {
    try {
      const dotGitPath = join(worktreePath, '.git')
      const st = await lstat(dotGitPath)
      if (!st.isFile()) {
        return null
      }
      const raw = (await readFile(dotGitPath, 'utf8')).trim()
      const match = /^gitdir:\s*(.+)$/i.exec(raw)
      return match ? resolve(worktreePath, match[1].trim()) : null
    } catch {
      return null
    }
  }

  private async findAdminDirByWorktreePath(
    commonDir: string,
    worktreePath: string
  ): Promise<string | null> {
    const worktreesDir = join(commonDir, 'worktrees')
    try {
      const { readdir } = await import('node:fs/promises')
      const entries = await readdir(worktreesDir)
      const targetDotGit = normalizeCommonDirKey(join(worktreePath, '.git'))
      for (const name of entries) {
        const candidate = join(worktreesDir, name)
        const gitdirText = await readFile(join(candidate, 'gitdir'), 'utf8').catch(() => '')
        if (
          gitdirText.trim() &&
          normalizeCommonDirKey(resolve(candidate, gitdirText.trim())) === targetDotGit
        ) {
          return candidate
        }
      }
    } catch {
      // No worktrees dir
    }
    return null
  }

  /** Mirrors Orca missing-worktree-registration-removal.ts: verify target admin entry, stage out, dispose or rollback. */
  private async stageAndDisposeAdminDir(
    commonDir: string,
    adminDir: string,
    worktreePath: string
  ): Promise<void> {
    const worktreesRoot = join(commonDir, 'worktrees')
    const normAdmin = normalizeCommonDirKey(adminDir)
    const normRoot = normalizeCommonDirKey(worktreesRoot)
    if (!normAdmin.startsWith(`${normRoot}\\`) && !normAdmin.startsWith(`${normRoot}/`)) {
      throw new Error(`WORKTREE_LOCKED: Admin dir outside repo worktrees root: ${adminDir}`)
    }
    const gitdirPtr = (await readFile(join(adminDir, 'gitdir'), 'utf8').catch(() => '')).trim()
    if (
      !gitdirPtr ||
      normalizeCommonDirKey(resolve(adminDir, gitdirPtr)) !==
        normalizeCommonDirKey(join(worktreePath, '.git'))
    ) {
      throw new Error(`WORKTREE_LOCKED: Admin dir gitdir marker mismatch for ${worktreePath}`)
    }
    const hasLock = await access(join(adminDir, 'locked')).then(
      () => true,
      () => false
    )
    if (hasLock) {
      throw new Error(`WORKTREE_LOCKED: Worktree admin entry is locked: ${adminDir}`)
    }
    const stagedDir = join(commonDir, `.orca-pruning-worktree-${randomUUID().slice(0, 12)}`)
    await rename(adminDir, stagedDir)
    try {
      await rm(stagedDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    } catch (err) {
      // Best-effort rollback only if original location still free
      await rename(stagedDir, adminDir).catch(() => {})
      throw err
    }
  }

  private async renameToTrashWithBackoff(
    worktreePath: string
  ): Promise<{ ok: true; trashPath: string | null } | { ok: false; error: string }> {
    const parent = dirname(resolve(worktreePath))
    const trashPath = join(parent, `.orca-trash-${randomUUID()}`)
    for (let i = 0; i <= RENAME_BACKOFF_MS.length; i += 1) {
      try {
        await rename(worktreePath, trashPath)
        return { ok: true, trashPath }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          return { ok: true, trashPath: null }
        }
        const retryable = code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
        if (!retryable || i === RENAME_BACKOFF_MS.length) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) }
        }
        await delay(RENAME_BACKOFF_MS[i])
      }
    }
    return { ok: false, error: 'Rename retry budget exhausted' }
  }

  private async withCommonDirLock<T>(commonDir: string, fn: () => Promise<T>): Promise<T> {
    const key = normalizeCommonDirKey(commonDir)
    const prev = this.commonDirLocks.get(key) ?? Promise.resolve()
    let release!: () => void
    const next = new Promise<void>((r) => {
      release = r
    })
    const chained = prev.then(() => next)
    this.commonDirLocks.set(key, chained)
    await prev
    try {
      return await fn()
    } finally {
      release()
      if (this.commonDirLocks.get(key) === chained) {
        this.commonDirLocks.delete(key)
      }
    }
  }

  private async execGit(cwd: string, args: string[]): Promise<string> {
    const fullArgs = process.platform === 'win32' ? ['-c', 'core.longpaths=true', ...args] : args
    const { stdout } = await execFileAsync('git', fullArgs, {
      cwd,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      encoding: 'utf8'
    })
    return stdout
  }

  private async deleteBranchIfPresent(repoPath: string, branchName: string): Promise<void> {
    const listed = (await this.execGit(repoPath, ['branch', '--list', branchName])).trim()
    if (!listed) {
      return
    }
    await this.execGitWithLockRetry(repoPath, ['branch', '-D', branchName])
  }

  private async execGitWithLockRetry(cwd: string, args: string[]): Promise<string> {
    for (let i = 0; i <= GIT_LOCK_BACKOFF_MS.length; i += 1) {
      try {
        return await this.execGit(cwd, args)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const isLock =
          msg.includes('.lock') || msg.includes('Unable to create') || msg.includes('index.lock')
        if (!isLock || i === GIT_LOCK_BACKOFF_MS.length) {
          throw err
        }
        await delay(GIT_LOCK_BACKOFF_MS[i])
      }
    }
    throw new Error('Git lock retry exhausted')
  }
}
