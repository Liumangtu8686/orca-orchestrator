import type { WorkspacePolicy } from '../../../../../shared/workflow/workflow-types'

export type ResolvedWorkspaceBinding = {
  workspacePolicy: WorkspacePolicy
  workspaceLabel: string
  repoPath: string
  baseRef: string
}

export type RecentProjectOption = {
  id: string
  displayName: string
  path: string
  kind: 'git' | 'folder'
  baseRef: string
}

function basenameOfPath(rawPath: string): string {
  const cleaned = rawPath.replace(/[\\/]+$/, '')
  const parts = cleaned.split(/[\\/]/)
  return parts.at(-1) || cleaned
}

/** Auto-detects Git vs ordinary directory using Orca's native `window.api.projects.probeMemberPath`. */
export async function probeDirectoryBinding(
  dirPath: string,
  fallbackBaseRef = 'HEAD'
): Promise<ResolvedWorkspaceBinding> {
  const trimmed = dirPath.trim()
  if (!trimmed) {
    return { workspacePolicy: 'none', workspaceLabel: '', repoPath: '', baseRef: 'HEAD' }
  }
  const probe = window.api?.projects?.probeMemberPath
  if (typeof probe === 'function') {
    try {
      const probed = await probe({ path: trimmed })
      const isGit = probed.kind === 'git'
      return {
        workspacePolicy: isGit ? 'isolated_worktree' : 'ephemeral_dir',
        workspaceLabel: probed.displayName || basenameOfPath(probed.path),
        repoPath: probed.path,
        baseRef: isGit ? fallbackBaseRef : ''
      }
    } catch {
      // Fall through to safe non-Git folder binding when probe fails
    }
  }
  return {
    workspacePolicy: 'ephemeral_dir',
    workspaceLabel: basenameOfPath(trimmed),
    repoPath: trimmed,
    baseRef: ''
  }
}

/** Opens Orca's native OS directory dialog and auto-classifies Git vs ordinary directory. */
export async function pickLocalWorkspaceDirectory(): Promise<ResolvedWorkspaceBinding | null> {
  const pickDir = window.api?.repos?.pickDirectory ?? window.api?.repos?.pickFolder
  if (typeof pickDir !== 'function') {
    return null
  }
  const selected = await pickDir()
  if (!selected) {
    return null
  }
  return await probeDirectoryBinding(selected)
}

/** Loads Orca's native recent repos/folders list via `window.api.repos.list`. */
export async function listOrcaRecentProjects(): Promise<RecentProjectOption[]> {
  const listFn = window.api?.repos?.list
  if (typeof listFn !== 'function') {
    return []
  }
  try {
    const repos = await listFn()
    return repos
      .filter((r) => !r.hiddenAt && Boolean(r.path))
      .map((r) => ({
        id: r.id,
        displayName: r.displayName || basenameOfPath(r.path),
        path: r.path,
        kind: r.kind === 'folder' ? 'folder' : 'git',
        baseRef: r.worktreeBaseRef?.trim() || 'HEAD'
      }))
  } catch {
    return []
  }
}

export function formatWorkspaceChipText(
  policy: WorkspacePolicy,
  label: string,
  repoPath: string
): string {
  if (policy === 'none' || !repoPath.trim()) {
    return '无项目'
  }
  const name = label.trim() || basenameOfPath(repoPath)
  return policy === 'isolated_worktree' || policy === 'readonly_base'
    ? `${name} · Git`
    : `${name} · 目录`
}

const LAST_WORKSPACE_STORAGE_KEY = 'orca.workflow.lastWorkspaceBinding.v1'
const BLUEPRINT_WORKSPACE_STORAGE_KEY = 'orca.workflow.blueprintWorkspaceBinding.v1'

function loadWorkspaceBindingByKey(storageKey: string): ResolvedWorkspaceBinding | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null
    }
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) {
      return null
    }
    const parsed = JSON.parse(raw) as Partial<ResolvedWorkspaceBinding>
    const repoPath = typeof parsed.repoPath === 'string' ? parsed.repoPath.trim() : ''
    const policy = parsed.workspacePolicy
    if (!repoPath || (policy !== 'isolated_worktree' && policy !== 'ephemeral_dir')) {
      return null
    }
    return {
      workspacePolicy: policy,
      workspaceLabel:
        typeof parsed.workspaceLabel === 'string' && parsed.workspaceLabel.trim()
          ? parsed.workspaceLabel.trim()
          : basenameOfPath(repoPath),
      repoPath,
      baseRef:
        typeof parsed.baseRef === 'string'
          ? parsed.baseRef
          : policy === 'isolated_worktree'
            ? 'HEAD'
            : ''
    }
  } catch {
    return null
  }
}

function saveWorkspaceBindingByKey(storageKey: string, binding: ResolvedWorkspaceBinding): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return
    }
    const repoPath = binding.repoPath.trim()
    if (
      !repoPath ||
      (binding.workspacePolicy !== 'isolated_worktree' &&
        binding.workspacePolicy !== 'ephemeral_dir')
    ) {
      return
    }
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({
        workspacePolicy: binding.workspacePolicy,
        workspaceLabel: binding.workspaceLabel.trim() || basenameOfPath(repoPath),
        repoPath,
        baseRef: binding.baseRef
      })
    )
  } catch {
    // Ignore storage quota or restricted-context failures
  }
}

function clearWorkspaceBindingByKey(storageKey: string): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(storageKey)
    }
  } catch {
    // Ignore storage failures
  }
}

export function loadLastWorkspaceBinding(): ResolvedWorkspaceBinding | null {
  return loadWorkspaceBindingByKey(LAST_WORKSPACE_STORAGE_KEY)
}

export function saveLastWorkspaceBinding(binding: ResolvedWorkspaceBinding): void {
  saveWorkspaceBindingByKey(LAST_WORKSPACE_STORAGE_KEY, binding)
}

export function clearLastWorkspaceBinding(): void {
  clearWorkspaceBindingByKey(LAST_WORKSPACE_STORAGE_KEY)
}

export function loadBlueprintWorkspaceBinding(): ResolvedWorkspaceBinding | null {
  return loadWorkspaceBindingByKey(BLUEPRINT_WORKSPACE_STORAGE_KEY)
}

export function saveBlueprintWorkspaceBinding(binding: ResolvedWorkspaceBinding): void {
  if (binding.workspacePolicy === 'none' || !binding.repoPath.trim()) {
    clearWorkspaceBindingByKey(BLUEPRINT_WORKSPACE_STORAGE_KEY)
    return
  }
  saveWorkspaceBindingByKey(BLUEPRINT_WORKSPACE_STORAGE_KEY, binding)
}

export function clearBlueprintWorkspaceBinding(): void {
  clearWorkspaceBindingByKey(BLUEPRINT_WORKSPACE_STORAGE_KEY)
}
