import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJsonAtomically } from './sandbox-context-collector'

export const SANDBOX_LEDGER_FILE = 'sandbox-ledger.json'
export const FAILED_SANDBOX_KEEP = 5
export const FAILED_SANDBOX_TTL_MS = 7 * 24 * 60 * 60 * 1000

export type SandboxLedgerEntry = {
  path: string
  runId: string
  createdAt: string
  retained?: boolean
}

export type ReclaimDisposition = 'active' | 'retained' | 'failed' | 'finished'

const LIVE_RUN_STATES = new Set(['Running', 'Paused'])
const GATE_RUN_STATES = new Set(['WaitingApproval', 'Blocked'])

export function sandboxDisposition(args: {
  entry: SandboxLedgerEntry
  runState: string | null
  promoted: boolean
  nowMs?: number
  ttlMs?: number
}): ReclaimDisposition {
  if (args.entry.retained) {
    return 'retained'
  }
  if (args.runState && LIVE_RUN_STATES.has(args.runState)) {
    return 'active'
  }
  if (args.runState && GATE_RUN_STATES.has(args.runState)) {
    const ttlMs = args.ttlMs ?? FAILED_SANDBOX_TTL_MS
    const age = (args.nowMs ?? Date.now()) - Date.parse(args.entry.createdAt)
    return age > ttlMs ? 'failed' : 'active'
  }
  if (args.runState === 'Completed' && args.promoted) {
    return 'finished'
  }
  if (args.runState === 'Completed' && !args.promoted) {
    return 'active'
  }
  return 'failed'
}

export function pathsToReclaim(args: {
  items: readonly { path: string; createdAt: string; disposition: ReclaimDisposition }[]
  nowMs: number
  keepRecent?: number
  ttlMs?: number
}): string[] {
  const keepRecent = args.keepRecent ?? FAILED_SANDBOX_KEEP
  const ttlMs = args.ttlMs ?? FAILED_SANDBOX_TTL_MS
  const drop = new Set(
    args.items.filter((item) => item.disposition === 'finished').map((item) => item.path)
  )
  const failed = args.items
    .filter((item) => item.disposition === 'failed')
    .slice()
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  failed.forEach((item, index) => {
    const age = args.nowMs - Date.parse(item.createdAt)
    if (index >= keepRecent || age > ttlMs) {
      drop.add(item.path)
    }
  })
  return [...drop]
}

export function ledgerPath(runDataRoot: string): string {
  return join(runDataRoot, SANDBOX_LEDGER_FILE)
}

export async function readSandboxLedger(runDataRoot: string): Promise<SandboxLedgerEntry[]> {
  try {
    const parsed = JSON.parse(await readFile(ledgerPath(runDataRoot), 'utf8')) as unknown
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.filter(
      (item): item is SandboxLedgerEntry =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as SandboxLedgerEntry).path === 'string' &&
        typeof (item as SandboxLedgerEntry).runId === 'string'
    )
  } catch {
    return []
  }
}

export async function writeSandboxLedger(
  runDataRoot: string,
  entries: readonly SandboxLedgerEntry[]
): Promise<void> {
  await mkdir(runDataRoot, { recursive: true })
  await writeJsonAtomically(ledgerPath(runDataRoot), entries)
}

export async function rememberSandbox(
  runDataRoot: string,
  entry: SandboxLedgerEntry
): Promise<void> {
  const entries = await readSandboxLedger(runDataRoot)
  const next = entries.filter((item) => item.path !== entry.path)
  next.push(entry)
  await writeSandboxLedger(runDataRoot, next)
}

export async function markSandboxRetained(runDataRoot: string, sandboxPath: string): Promise<void> {
  const entries = await readSandboxLedger(runDataRoot)
  let changed = false
  for (const entry of entries) {
    if (entry.path === sandboxPath) {
      entry.retained = true
      changed = true
    }
  }
  if (changed) {
    await writeSandboxLedger(runDataRoot, entries)
  }
}

export async function discardSandboxTree(sandboxPath: string): Promise<void> {
  await rm(sandboxPath, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 })
}

export async function reclaimLedgerSandboxes(args: {
  runDataRoot: string
  runStateById: ReadonlyMap<string, { state: string; promoted: boolean }>
  nowMs?: number
  protectPaths?: ReadonlySet<string>
}): Promise<string[]> {
  const nowMs = args.nowMs ?? Date.now()
  const entries = await readSandboxLedger(args.runDataRoot)
  const items = entries.map((entry) => {
    const run = args.runStateById.get(entry.runId)
    return {
      path: entry.path,
      createdAt: entry.createdAt,
      disposition: sandboxDisposition({
        entry,
        runState: run?.state ?? null,
        promoted: run?.promoted ?? false,
        nowMs
      })
    }
  })
  const doomed = pathsToReclaim({ items, nowMs }).filter((path) => !args.protectPaths?.has(path))
  const doomedSet = new Set(doomed)
  for (const path of doomed) {
    await discardSandboxTree(path).catch(() => {})
  }
  if (doomedSet.size > 0) {
    await writeSandboxLedger(
      args.runDataRoot,
      entries.filter((entry) => !doomedSet.has(entry.path))
    )
  }
  return doomed
}

export async function reclaimWorkflowSandboxes(args: {
  runDataRoot: string
  runs: readonly {
    runId: string
    state: string
    blueprintState?: { outputPromotion?: unknown } | null
  }[]
  nowMs?: number
  protectPaths?: ReadonlySet<string>
}): Promise<string[]> {
  return reclaimLedgerSandboxes({
    runDataRoot: args.runDataRoot,
    nowMs: args.nowMs,
    protectPaths: args.protectPaths,
    runStateById: new Map(
      args.runs.map((run) => [
        run.runId,
        { state: run.state, promoted: Boolean(run.blueprintState?.outputPromotion) }
      ])
    )
  })
}
