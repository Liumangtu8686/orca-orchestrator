import { existsSync } from 'node:fs'
import { windowsComSpec } from '@orca/process-host/windows-system-binary'
import { promptGuardShellEnv } from '../../../git/command-runner/git-environment/git-process-env'
import { decodeWindowsShellOutput } from '../../../windows/windows-shell-output-decoding'
import { resolveHookCommand } from '../../../workspace-hooks/windows-hook-command'
import type { CliAdapter, CliAdapterRunRequest, CliCommandSpec } from './cli-adapter-types'

function buildGuardedShellEnv(extraEnv?: Record<string, string>): Record<string, string> {
  const guarded = promptGuardShellEnv(process.env)
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(guarded)) {
    if (v !== undefined) {
      out[k] = v
    }
  }
  if (extraEnv) {
    for (const [k, v] of Object.entries(extraEnv)) {
      out[k] = v
    }
  }
  return out
}

function buildShellSpec(
  commandString: string,
  req: CliAdapterRunRequest,
  cleanup?: () => Promise<void>,
  isWindowsCmdFile = false
): CliCommandSpec {
  const env = buildGuardedShellEnv(req.extraEnv)
  if (process.platform === 'win32') {
    if (isWindowsCmdFile) {
      // Pass the .cmd file directly to @orca/process-host, which uses buildWindowsCmdShimCommandLine +
      // windowsVerbatimArguments:true so temp paths containing spaces execute safely.
      return {
        command: commandString,
        args: [],
        env,
        cleanup,
        decodeChunk: decodeWindowsShellOutput,
        zeroTokenUsage: true
      }
    }
    return {
      command: windowsComSpec(),
      args: ['/d', '/s', '/c', commandString],
      env,
      cleanup,
      decodeChunk: decodeWindowsShellOutput,
      zeroTokenUsage: true
    }
  }
  const bashBin = existsSync('/bin/bash') ? '/bin/bash' : 'bash'
  return {
    command: bashBin,
    args: ['-c', commandString],
    env,
    cleanup,
    zeroTokenUsage: true
  }
}

/**
 * Built-in 0-Token deterministic shell tool adapter.
 * Reuses Orca's native `resolveHookCommand` (Windows multi-line `.cmd` + failFast),
 * `promptGuardShellEnv`, and `decodeWindowsShellOutput` (OEM codepage safety).
 */
export function createShellAdapter(): CliAdapter {
  return {
    id: 'shell',
    supportsReadonly: false,
    supportsStructuredStream: false,
    supportsNativeSession: false,
    async prepareCommand(req: CliAdapterRunRequest): Promise<CliCommandSpec> {
      // On Windows, always materialize via Orca's runner.cmd so quotes, pipes, &&, batch shims (pnpm),
      // and non-ASCII text execute cleanly without libuv cmd.exe argument escaping corruption.
      const script =
        process.platform === 'win32' && !/[\r\n]/.test(req.promptText)
          ? `${req.promptText}\n`
          : req.promptText
      const resolved = await resolveHookCommand(script, { failFast: true })
      const isWinCmd = process.platform === 'win32'
      const cmdTarget = isWinCmd ? resolved.command.replace(/^"|"$/g, '') : resolved.command
      return buildShellSpec(cmdTarget, req, resolved.cleanup, isWinCmd)
    },
    buildCommand(req: CliAdapterRunRequest): CliCommandSpec {
      return buildShellSpec(req.promptText, req, undefined, false)
    }
  }
}
