import { randomUUID } from 'node:crypto'
import { access, lstat, readdir, readFile, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export function normalizeCommonDirKey(commonDir: string): string {
  const resolved = resolve(commonDir)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export async function readLinkedWorktreeAdminDir(worktreePath: string): Promise<string | null> {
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

export async function findAdminDirByWorktreePath(
  commonDir: string,
  worktreePath: string
): Promise<string | null> {
  const worktreesDir = join(commonDir, 'worktrees')
  try {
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
    return null
  }
  return null
}

/** Verifies the admin entry, stages it out of the git dir, then deletes it. */
export async function stageAndDisposeAdminDir(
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
    await rename(stagedDir, adminDir).catch(() => {})
    throw err
  }
}
