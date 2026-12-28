import { resolve } from 'node:path'
import type { BotToolServer } from '../../../../shared/bot-tools'
import { MCP_TOKEN_ENV } from '../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { NodeMcpPolicy, WorkflowCliId } from '../../../../shared/workflow/workflow-types'
import { botToolRelay, type BotToolRelay } from '../../../bots/tool-relay/bot-tool-relay'
import { agentOwnMcpServerNames } from '../../../mcp-servers/agent-own-mcp-server-names'
import { deliverHostMcpServers } from '../../../mcp-servers/session-host-mcp-delivery'
import { sessionMcpLaunchTools } from '../../../mcp-servers/session-mcp-launch'
import { withSessionMcpToolsEnv } from '../../../mcp-servers/session-mcp-tools'
import {
  codexTerminalMcpArgs,
  RELAY_AUTHORIZATION
} from '../../../mcp-servers/terminal/codex-terminal-mcp-args'
import type { RuntimeHost } from '../../construction/runtime-host-contract'

export type NodeMcpLaunchContext = {
  codexExtraArgs: string[]
  extraEnv: Record<string, string>
  release: () => Promise<void>
}

const NOOP_MCP_CONTEXT: NodeMcpLaunchContext = {
  codexExtraArgs: [],
  extraEnv: {},
  release: async () => {}
}

type RelaySubset = Pick<BotToolRelay, 'grant' | 'revoke'> &
  Partial<Pick<BotToolRelay, 'hostRevocationGeneration'>>

function normalizePathForMatch(target: string): string {
  const abs = resolve(target)
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

/** Maps a workflow's bound repoPath to Orca's native workspaceId so repo/folder MCP switches apply. */
export function resolveOrcaWorkspaceIdForPath(
  repoPath: string | null | undefined,
  host?: RuntimeHost
): string {
  const trimmed = repoPath?.trim()
  if (!trimmed || !host?.store) {
    return 'floating'
  }
  const targetNorm = normalizePathForMatch(trimmed)
  try {
    const repos = host.store.getRepos?.() ?? []
    const matchedRepo = repos.find((r) => normalizePathForMatch(r.path) === targetNorm)
    if (matchedRepo) {
      return `${matchedRepo.id}::main`
    }
    const folders = host.store.getFolderWorkspaces?.() ?? []
    const matchedFolder = folders.find((f) => normalizePathForMatch(f.folderPath) === targetNorm)
    if (matchedFolder) {
      return `folder:${matchedFolder.id}`
    }
  } catch {
    // Fall back to floating (global host MCP defaults) if store lookup fails
  }
  return 'floating'
}

/** Converts literal bearer headers from sessionMcpLaunchTools into `${ORCA_MCP_TOKEN}` for Codex CLI args. */
function adaptServersForCodexTerminalArgs(servers: readonly BotToolServer[]): BotToolServer[] {
  return servers.map((server) => {
    if ('url' in server && server.headers?.authorization) {
      return {
        ...server,
        headers: {
          ...server.headers,
          authorization: RELAY_AUTHORIZATION
        }
      }
    }
    return server
  })
}

function readExistingProxyEnv(): Record<string, string> {
  const out: Record<string, string> = {}
  if (process.env.NO_PROXY !== undefined) {
    out.NO_PROXY = process.env.NO_PROXY
  }
  if (process.env.no_proxy !== undefined) {
    out.no_proxy = process.env.no_proxy
  }
  return out
}

export async function prepareNodeMcpLaunch(args: {
  executionId: string
  cliId: WorkflowCliId
  cwd: string
  repoPath: string | null
  mcpPolicy: NodeMcpPolicy
  host?: RuntimeHost
  relay?: RelaySubset
  hostFolder?: string
  ownNamesReader?: (cwd: string) => Promise<readonly string[]>
}): Promise<NodeMcpLaunchContext> {
  if (args.cliId === 'shell' || args.cliId === 'custom') {
    return NOOP_MCP_CONTEXT
  }

  if (args.mcpPolicy === 'disabled') {
    return NOOP_MCP_CONTEXT
  }

  // Only Codex supports per-launch CLI injection of Orca host MCP servers; agy/kiro keep native bridges/local config.
  if (args.cliId !== 'codex') {
    return NOOP_MCP_CONTEXT
  }

  const baseRelay: RelaySubset = args.relay ?? botToolRelay
  const executionOwner = `wf_exec_${args.executionId}`
  let grantedOwner: string | null = null
  let grantedToken: string | null = null
  let released = false

  const release = async (): Promise<void> => {
    if (released) {
      return
    }
    released = true
    if (grantedOwner) {
      const ownerToRevoke = grantedOwner
      grantedOwner = null
      await baseRelay.revoke(ownerToRevoke).catch(() => {})
    }
  }

  const scopedRelay: Pick<BotToolRelay, 'grant'> &
    Partial<Pick<BotToolRelay, 'hostRevocationGeneration'>> = {
    grant: async (_owner, folders, options) => {
      const answer = await baseRelay.grant(executionOwner, folders, options)
      grantedOwner = executionOwner
      grantedToken = answer.token
      return answer
    },
    ...(baseRelay.hostRevocationGeneration
      ? { hostRevocationGeneration: () => baseRelay.hostRevocationGeneration!(executionOwner) }
      : {})
  }

  try {
    const workspaceId = resolveOrcaWorkspaceIdForPath(args.repoPath, args.host)
    const { tools } = await sessionMcpLaunchTools(
      null,
      {
        sessionId: args.executionId,
        provider: 'codex',
        location: { workspaceId }
      },
      args.cwd,
      {
        relay: scopedRelay,
        ...(args.hostFolder ? { hostFolder: args.hostFolder } : {})
      }
    )

    if (tools.servers.length === 0) {
      await release()
      return NOOP_MCP_CONTEXT
    }

    const readOwn =
      args.ownNamesReader ?? ((cwd: string) => agentOwnMcpServerNames('codex', process.env, cwd))
    const delivered = await deliverHostMcpServers(args.executionId, 'codex', tools, () =>
      readOwn(args.cwd).catch(() => [])
    )

    if (delivered.servers.length === 0) {
      await release()
      return NOOP_MCP_CONTEXT
    }

    const adaptedServers = adaptServersForCodexTerminalArgs(delivered.servers)
    const shellKind = process.platform === 'win32' ? 'cmd' : 'posix'
    const { args: codexExtraArgs } = codexTerminalMcpArgs(adaptedServers, shellKind)
    if (codexExtraArgs.length === 0) {
      await release()
      return NOOP_MCP_CONTEXT
    }

    const envWithProxy = withSessionMcpToolsEnv(readExistingProxyEnv(), delivered)
    const extraEnv: Record<string, string> = { ...envWithProxy }
    if (delivered.relayed && grantedToken) {
      extraEnv[MCP_TOKEN_ENV] = grantedToken
    } else if (!delivered.relayed) {
      // No relayed server survived deduplication; release unused relay grant immediately.
      await release()
      return { codexExtraArgs, extraEnv, release: async () => {} }
    }

    return { codexExtraArgs, extraEnv, release }
  } catch (err) {
    await release()
    console.warn('[workflow-mcp] failed to prepare Orca host MCP servers; continuing without:', err)
    return NOOP_MCP_CONTEXT
  }
}
