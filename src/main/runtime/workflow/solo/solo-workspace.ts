import { mkdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { structuredAgentRuntimeMetadata } from '../../agent-session/installation/structured-agent-runtime-metadata'
import type { WorkflowCliId } from '../../../../shared/workflow/workflow-types'

const SOLO_SCRATCH_DIRNAME = 'solo-scratch'

/** Workflow CLI id to a structured agent that can actually be launched. */
export function mapWorkflowCliToStructuredAgent(cliId: WorkflowCliId): string | null {
  switch (cliId) {
    case 'agy':
      return 'antigravity'
    case 'grok':
      return 'grok'
    case 'cursor':
      return 'cursor'
    case 'gemini':
      return 'gemini'
    case 'kiro':
      return 'kiro'
    case 'codex':
      return 'codex'
    case 'claude':
      return 'claude'
    default:
      return null
  }
}

export function structuredAgentForWorkflowCli(cliId: WorkflowCliId): string | null {
  const agent = mapWorkflowCliToStructuredAgent(cliId)
  return agent && structuredAgentRuntimeMetadata(agent) ? agent : null
}

/** Selected repo, or the orchestrator scratch dir when no project is open. */
/** Selected project uses the worktree path. No project floats on the scratch directory. */
export function selectOrchestratorLaunch(
  workspaceDir: string | null | undefined,
  cwd: string
): { worktree: string; launchDirectory: string | null } {
  if (!workspaceDir?.trim()) {
    return { worktree: `id:${FLOATING_TERMINAL_WORKTREE_ID}`, launchDirectory: cwd }
  }
  return { worktree: `path:${cwd}`, launchDirectory: null }
}

export async function resolveSoloSafeCwd(
  runDataRoot: string,
  workspaceDir: string | null | undefined,
  cliId: WorkflowCliId
): Promise<string> {
  const raw = workspaceDir?.trim()
  const targetDir = raw || join(runDataRoot, SOLO_SCRATCH_DIRNAME, 'default')
  if (!raw) {
    await mkdir(targetDir, { recursive: true })
  }
  if (cliId === 'grok') {
    try {
      return await realpath(targetDir)
    } catch {
      return targetDir
    }
  }
  return targetDir
}
