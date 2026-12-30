import { access, readFile } from 'node:fs/promises'
import { delimiter, join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import type {
  CliRadarEntry,
  CliRadarStatus,
  WorkflowCliId,
  WorkflowCliListResult
} from '../../../../shared/workflow/workflow-types'
import type { CliAdapterRegistry } from './cli-adapter-registry'
import { probeCliModelCatalog } from './cli-model-probe'

const RADAR_SCHEMA_VERSION = '1.1.0'
const CACHE_TTL_MS = 60_000
const PROBE_TIMEOUT_MS = 15_000
const SEMVER_RE = /\b(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/

type CliRadarSpec = {
  id: string
  name: string
  commands: string[]
  primary: boolean
  versionArgs: string[]
  authArgs?: string[]
  authEnvVars: string[]
  declaredCapabilities: {
    nonInteractive: boolean
    streamingJson: boolean
    readonlySupported: boolean
    interruptVerified: boolean
  }
}

type VerifiedProfile = {
  verified?: boolean
  nonInteractive?: boolean
  streamingJson?: boolean
  readonlySupported?: boolean
  interruptVerified?: boolean
  authBlocked?: boolean
}

const CLI_RADAR_SPECS: CliRadarSpec[] = [
  {
    id: 'agy',
    name: 'Antigravity CLI',
    commands: ['agy'],
    primary: true,
    versionArgs: ['--version'],
    authArgs: ['models'],
    authEnvVars: [],
    declaredCapabilities: {
      nonInteractive: true,
      streamingJson: true,
      readonlySupported: true,
      interruptVerified: false
    }
  },
  {
    id: 'codex',
    name: 'OpenAI Codex CLI',
    commands: ['codex'],
    primary: true,
    versionArgs: ['--version'],
    authArgs: ['login', 'status'],
    authEnvVars: ['OPENAI_API_KEY'],
    declaredCapabilities: {
      nonInteractive: true,
      streamingJson: true,
      readonlySupported: true,
      interruptVerified: false
    }
  },
  {
    id: 'gemini',
    name: 'Google Gemini CLI',
    commands: ['gemini'],
    primary: true,
    versionArgs: ['--version'],
    authEnvVars: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    declaredCapabilities: {
      nonInteractive: true,
      streamingJson: true,
      readonlySupported: false,
      interruptVerified: false
    }
  },
  {
    id: 'claude',
    name: 'Claude Code CLI',
    commands: ['claude'],
    primary: true,
    versionArgs: ['--version'],
    authArgs: ['auth', 'status'],
    authEnvVars: ['ANTHROPIC_API_KEY'],
    declaredCapabilities: {
      nonInteractive: true,
      streamingJson: true,
      readonlySupported: false,
      interruptVerified: false
    }
  },
  {
    id: 'kiro',
    name: 'Kiro CLI',
    commands: ['kiro-cli', 'kiro'],
    primary: false,
    versionArgs: ['--version'],
    authArgs: ['whoami'],
    authEnvVars: [],
    declaredCapabilities: {
      nonInteractive: true,
      streamingJson: false,
      readonlySupported: false,
      interruptVerified: false
    }
  },
  {
    id: 'opencode',
    name: 'OpenCode CLI',
    commands: ['opencode'],
    primary: false,
    versionArgs: ['--version'],
    authEnvVars: [],
    declaredCapabilities: {
      nonInteractive: true,
      streamingJson: true,
      readonlySupported: false,
      interruptVerified: false
    }
  },
  {
    id: 'grok',
    name: 'Grok Build CLI',
    commands: ['grok'],
    primary: true,
    versionArgs: ['--version'],
    authArgs: ['models'],
    authEnvVars: [],
    declaredCapabilities: {
      nonInteractive: true,
      streamingJson: true,
      readonlySupported: true,
      interruptVerified: false
    }
  },
  {
    id: 'cursor',
    name: 'Cursor Agent CLI',
    commands: ['cursor-agent'],
    primary: true,
    versionArgs: ['--version'],
    authArgs: ['status'],
    authEnvVars: [],
    declaredCapabilities: {
      nonInteractive: true,
      streamingJson: true,
      readonlySupported: true,
      interruptVerified: false
    }
  }
]

async function findExecutableOnPath(commands: string[]): Promise<{
  command: string
  executable: string
} | null> {
  const pathEnv = process.env.PATH ?? process.env.Path ?? ''
  const dirs = pathEnv.split(delimiter).filter(Boolean)
  const exts =
    process.platform === 'win32'
      ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM')
          .split(';')
          .filter(Boolean)
          .map((e) => e.toLowerCase())
      : ['']

  for (const cmd of commands) {
    for (const dir of dirs) {
      for (const ext of exts) {
        const candidate = join(dir, ext && !cmd.toLowerCase().endsWith(ext) ? `${cmd}${ext}` : cmd)
        const ok = await access(candidate).then(
          () => true,
          () => false
        )
        if (ok) {
          return { command: cmd, executable: candidate }
        }
      }
    }
  }
  return null
}

async function runProbeCommand(
  executable: string,
  args: string[]
): Promise<{ exitCode: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  const execOnce = async () => {
    try {
      const res = await runProcess({
        program: executable,
        args,
        timeoutMs: PROBE_TIMEOUT_MS,
        maxOutputBytes: 256 * 1024,
        env: { ...process.env, NO_COLOR: '1', CI: 'true' }
      })
      return {
        exitCode: res.code,
        stdout: res.stdout,
        stderr: res.stderr,
        timedOut: res.timedOut
      }
    } catch (err) {
      return {
        exitCode: null,
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
        timedOut: false
      }
    }
  }
  const first = await execOnce()
  if (
    first.exitCode !== 0 &&
    !first.timedOut &&
    /socket disconnected|ECONNRESET|TLS connection/i.test(`${first.stdout}\n${first.stderr}`)
  ) {
    return execOnce()
  }
  return first
}

async function loadVerifiedProfiles(): Promise<Record<string, VerifiedProfile>> {
  const candidates = [
    process.env.ORCA_CLI_PROFILES_PATH,
    resolve(process.cwd(), 'scripts', 'cli_capabilities_verified.json')
  ].filter((p): p is string => Boolean(p))
  for (const filePath of candidates) {
    try {
      const raw = await readFile(filePath, 'utf8')
      const parsed = JSON.parse(raw) as { profiles?: Record<string, VerifiedProfile> }
      if (parsed.profiles && typeof parsed.profiles === 'object') {
        return parsed.profiles
      }
    } catch {
      // Continue to next candidate
    }
  }
  return {}
}

function classifyAuthStatus(
  spec: CliRadarSpec,
  authProbe: { exitCode: number | null; stdout: string; stderr: string; timedOut: boolean } | null
): { status: CliRadarStatus; online: boolean; authDetail: string | null } {
  for (const envName of spec.authEnvVars) {
    if (process.env[envName]?.trim()) {
      return { status: 'online', online: true, authDetail: `Env ${envName} configured` }
    }
  }
  if (!authProbe) {
    return { status: 'installed_unverified', online: true, authDetail: null }
  }
  const combined = `${authProbe.stdout}\n${authProbe.stderr}`.trim()
  const lower = combined.toLowerCase()
  if (
    authProbe.timedOut ||
    lower.includes('not logged in') ||
    lower.includes('please sign in') ||
    lower.includes('authentication required') ||
    lower.includes('waiting for authentication') ||
    lower.includes('oauth2')
  ) {
    return {
      status: 'unauthenticated',
      online: false,
      authDetail: combined.split(/\r?\n/)[0]?.slice(0, 160) || 'Authentication required'
    }
  }
  if (authProbe.exitCode === 0) {
    return {
      status: 'online',
      online: true,
      authDetail: combined.split(/\r?\n/)[0]?.slice(0, 160) || 'Authenticated'
    }
  }
  return {
    status: 'installed_unverified',
    online: false,
    authDetail:
      combined.split(/\r?\n/)[0]?.slice(0, 160) || `Auth probe exited ${authProbe.exitCode}`
  }
}

async function probeSingleCli(
  spec: CliRadarSpec,
  verified: VerifiedProfile | undefined,
  adapters: CliAdapterRegistry
): Promise<CliRadarEntry> {
  const started = Date.now()
  const adapterRegistered = adapters.resolve(spec.id as WorkflowCliId, null) !== null
  const found = await findExecutableOnPath(spec.commands)
  const capabilitiesSource = verified?.verified ? 'live_verified' : 'declared_profile'
  const capabilities = verified?.verified
    ? {
        nonInteractive: Boolean(verified.nonInteractive),
        streamingJson: Boolean(verified.streamingJson),
        readonlySupported: Boolean(verified.readonlySupported),
        interruptVerified: Boolean(verified.interruptVerified)
      }
    : { ...spec.declaredCapabilities }

  if (!found) {
    const modelCatalog = await probeCliModelCatalog({
      cliId: spec.id,
      executable: null,
      online: false,
      authStdout: null
    })
    return {
      id: spec.id,
      name: spec.name,
      primary: spec.primary,
      installed: false,
      online: false,
      status: 'offline',
      command: null,
      executable: null,
      version: null,
      authDetail: null,
      capabilitiesSource,
      capabilities,
      adapterRegistered,
      latencyMs: Math.max(0, Date.now() - started),
      ...modelCatalog
    }
  }

  const verProbe = await runProbeCommand(found.executable, spec.versionArgs)
  const verMatch = SEMVER_RE.exec(`${verProbe.stdout}\n${verProbe.stderr}`)
  const version = verMatch ? verMatch[1] : null
  const authProbe = spec.authArgs ? await runProbeCommand(found.executable, spec.authArgs) : null
  const auth = classifyAuthStatus(spec, authProbe)
  const modelCatalog = await probeCliModelCatalog({
    cliId: spec.id,
    executable: found.executable,
    online: auth.online,
    authStdout: authProbe?.stdout ?? null
  })

  return {
    id: spec.id,
    name: spec.name,
    primary: spec.primary,
    installed: true,
    online: auth.online,
    status: auth.status,
    command: found.command,
    executable: found.executable,
    version,
    authDetail: auth.authDetail,
    capabilitiesSource,
    capabilities,
    adapterRegistered,
    latencyMs: Math.max(0, Date.now() - started),
    ...modelCatalog
  }
}

export class CliRadarService {
  private cachedResult: WorkflowCliListResult | null = null
  private cachedAtMs = 0
  private inFlight: Promise<WorkflowCliListResult> | null = null

  constructor(private readonly adapters: CliAdapterRegistry) {}

  getCachedClis(): CliRadarEntry[] {
    return this.cachedResult?.clis ?? []
  }

  async listClis(refresh = false): Promise<WorkflowCliListResult> {
    const now = Date.now()
    if (!refresh && this.cachedResult && now - this.cachedAtMs <= CACHE_TTL_MS) {
      return { ...this.cachedResult, cached: true }
    }
    if (this.inFlight && !refresh) {
      return this.inFlight
    }
    const runProbe = (async (): Promise<WorkflowCliListResult> => {
      const profiles = await loadVerifiedProfiles()
      const clis = await Promise.all(
        CLI_RADAR_SPECS.map((spec) => probeSingleCli(spec, profiles[spec.id], this.adapters))
      )
      const result: WorkflowCliListResult = {
        schemaVersion: RADAR_SCHEMA_VERSION,
        detectedAt: new Date().toISOString(),
        cached: false,
        platform: process.platform,
        clis
      }
      this.cachedResult = result
      this.cachedAtMs = Date.now()
      return result
    })()
    this.inFlight = runProbe
    try {
      return await runProbe
    } finally {
      if (this.inFlight === runProbe) {
        this.inFlight = null
      }
    }
  }
}
