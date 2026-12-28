import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { loadOrCreateHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import type { WorkflowOrchestratorDeps } from '../workflow-orchestrator-contract'
import type { WorkflowDb } from './workflow-db'

export const LEGACY_MERGE_META_KEY = 'legacy_merge_v1'

export type LegacyMergeReport = {
  skipped: boolean
  scannedDirs: number
  mergedRuns: number
  mergedNodes: number
}

export function sanitizeProfileKey(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '')
      .slice(0, 16) || 'default'
  )
}

/**
 * Resolves a deterministic, restart-stable profile key for workflow SQLite storage.
 * Priority: ownStoreInstallationId -> host.readStoreInstallationId() -> loadOrCreateHostInstallationId(userDataPath)
 * -> sha256(userDataPath).slice(0, 16) -> 'default'. NEVER falls back to random runtimeId.
 */
export async function resolveStableProfileKey(
  deps: WorkflowOrchestratorDeps,
  opts?: {
    readUserDataPath?: () => string
    loadOrCreateId?: (userDataPath: string) => Promise<string>
  }
): Promise<string> {
  const existing = deps.host.ownStoreInstallationId?.trim()
  if (existing) {
    return sanitizeProfileKey(existing)
  }

  try {
    const fromHost = (await deps.host.readStoreInstallationId())?.trim()
    if (fromHost) {
      return sanitizeProfileKey(fromHost)
    }
  } catch {
    // Fall through to profile userDataPath identity
  }

  const readUserDataPath = opts?.readUserDataPath ?? getProfileUserDataPath
  const loadOrCreateId = opts?.loadOrCreateId ?? loadOrCreateHostInstallationId

  let userDataPath: string | null = null
  try {
    const candidate = readUserDataPath()?.trim()
    if (candidate) {
      userDataPath = resolve(candidate)
    }
  } catch {
    userDataPath = null
  }

  if (userDataPath) {
    try {
      const id = (await loadOrCreateId(userDataPath))?.trim()
      if (id) {
        return sanitizeProfileKey(id)
      }
    } catch {
      // Fall through to deterministic path hash
    }
    const hashed = createHash('sha256')
      .update(userDataPath.toLowerCase())
      .digest('hex')
      .slice(0, 16)
    return sanitizeProfileKey(hashed)
  }

  return 'default'
}

export function defaultWorkflowRootDir(): string {
  return join(homedir(), '.orca-wf')
}

function listTableNames(sqlite: DatabaseSync): Set<string> {
  const rows = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
    name: string
  }[]
  return new Set(rows.map((r) => r.name))
}

function listColumnNames(sqlite: DatabaseSync, table: string): Set<string> {
  const rows = sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
  return new Set(rows.map((r) => r.name))
}

function mergeSingleLegacyDb(
  targetDb: WorkflowDb,
  legacyDbPath: string
): { ok: boolean; mergedRuns: number; mergedNodes: number } {
  let legacy: DatabaseSync
  try {
    legacy = new DatabaseSync(legacyDbPath, { readOnly: true })
  } catch {
    return { ok: false, mergedRuns: 0, mergedNodes: 0 }
  }

  try {
    const tables = listTableNames(legacy)
    if (!tables.has('workflow_runs')) {
      return { ok: true, mergedRuns: 0, mergedNodes: 0 }
    }
    const target = targetDb.rawDb()
    const runCols = listColumnNames(legacy, 'workflow_runs')
    const hasThreadId = runCols.has('thread_id')
    const hasRoundIndex = runCols.has('round_index')
    const legacyRuns = legacy.prepare('SELECT * FROM workflow_runs').all() as Record<
      string,
      unknown
    >[]

    let mergedRuns = 0
    let mergedNodes = 0
    const newlyImportedRunIds = new Set<string>()

    targetDb.transaction(() => {
      const insertRunStmt = target.prepare(
        `INSERT OR IGNORE INTO workflow_runs
         (run_id, session_id, thread_id, round_index, title, mode, repo_path, base_ref, base_commit_sha, concurrency_limit, state, spec_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      for (const r of legacyRuns) {
        const runId = String(r.run_id ?? '')
        if (!runId) {
          continue
        }
        const threadId = hasThreadId && r.thread_id ? String(r.thread_id) : runId
        const roundIndexRaw = hasRoundIndex ? Number(r.round_index ?? 1) : 1
        const roundIndex = Number.isInteger(roundIndexRaw) && roundIndexRaw >= 1 ? roundIndexRaw : 1
        const res = insertRunStmt.run(
          runId,
          String(r.session_id ?? ''),
          threadId,
          roundIndex,
          String(r.title ?? ''),
          String(r.mode ?? 'single_chat'),
          String(r.repo_path ?? ''),
          String(r.base_ref ?? ''),
          String(r.base_commit_sha ?? ''),
          Number(r.concurrency_limit ?? 1),
          String(r.state ?? 'Completed'),
          String(r.spec_json ?? '{}'),
          String(r.created_at ?? ''),
          String(r.updated_at ?? '')
        )
        if (Number(res.changes ?? 0) > 0) {
          mergedRuns += 1
          newlyImportedRunIds.add(runId)
        }
      }

      if (tables.has('workflow_nodes')) {
        const nodeCols = listColumnNames(legacy, 'workflow_nodes')
        const legacyNodes = legacy.prepare('SELECT * FROM workflow_nodes').all() as Record<
          string,
          unknown
        >[]
        const insertNodeStmt = target.prepare(
          `INSERT OR IGNORE INTO workflow_nodes
           (run_id, node_id, record_json, input_tokens, output_tokens, duration_ms, retry_count, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        for (const n of legacyNodes) {
          const runId = String(n.run_id ?? '')
          const nodeId = String(n.node_id ?? '')
          if (!runId || !nodeId) {
            continue
          }
          const res = insertNodeStmt.run(
            runId,
            nodeId,
            String(n.record_json ?? '{}'),
            nodeCols.has('input_tokens') && n.input_tokens !== undefined
              ? (n.input_tokens as number | null)
              : null,
            nodeCols.has('output_tokens') && n.output_tokens !== undefined
              ? (n.output_tokens as number | null)
              : null,
            nodeCols.has('duration_ms') ? Number(n.duration_ms ?? 0) : 0,
            nodeCols.has('retry_count') ? Number(n.retry_count ?? 0) : 0,
            String(n.updated_at ?? '')
          )
          if (Number(res.changes ?? 0) > 0) {
            mergedNodes += 1
          }
        }
      }

      if (tables.has('workflow_manifests')) {
        const rows = legacy.prepare('SELECT * FROM workflow_manifests').all() as Record<
          string,
          unknown
        >[]
        const stmt = target.prepare(
          `INSERT OR IGNORE INTO workflow_manifests
           (manifest_id, run_id, node_id, attempt_seq, superseded, manifest_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        for (const m of rows) {
          stmt.run(
            String(m.manifest_id ?? ''),
            String(m.run_id ?? ''),
            String(m.node_id ?? ''),
            Number(m.attempt_seq ?? 1),
            Number(m.superseded ?? 0),
            String(m.manifest_json ?? '{}'),
            String(m.created_at ?? '')
          )
        }
      }

      if (tables.has('workflow_injections')) {
        const rows = legacy.prepare('SELECT * FROM workflow_injections').all() as Record<
          string,
          unknown
        >[]
        const stmt = target.prepare(
          `INSERT OR IGNORE INTO workflow_injections
           (injection_id, run_id, node_id, attempt_seq, status, record_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        for (const i of rows) {
          stmt.run(
            String(i.injection_id ?? ''),
            String(i.run_id ?? ''),
            String(i.node_id ?? ''),
            Number(i.attempt_seq ?? 1),
            String(i.status ?? 'acknowledged'),
            String(i.record_json ?? '{}'),
            String(i.created_at ?? ''),
            String(i.updated_at ?? '')
          )
        }
      }

      if (tables.has('workflow_chat_turns') && newlyImportedRunIds.size > 0) {
        const rows = legacy
          .prepare('SELECT * FROM workflow_chat_turns ORDER BY id ASC')
          .all() as Record<string, unknown>[]
        const stmt = target.prepare(
          `INSERT INTO workflow_chat_turns
           (run_id, node_id, attempt_seq, sub_turn_seq, user_message, assistant_summary, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        for (const t of rows) {
          const runId = String(t.run_id ?? '')
          if (!newlyImportedRunIds.has(runId)) {
            continue
          }
          stmt.run(
            runId,
            String(t.node_id ?? ''),
            Number(t.attempt_seq ?? 1),
            Number(t.sub_turn_seq ?? 1),
            String(t.user_message ?? ''),
            String(t.assistant_summary ?? ''),
            String(t.created_at ?? '')
          )
        }
      }

      if (tables.has('workflow_node_logs') && newlyImportedRunIds.size > 0) {
        const rows = legacy
          .prepare('SELECT * FROM workflow_node_logs ORDER BY id ASC')
          .all() as Record<string, unknown>[]
        const stmt = target.prepare(
          `INSERT INTO workflow_node_logs
           (run_id, node_id, attempt_seq, sub_turn_seq, stream, chunk, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        for (const l of rows) {
          const runId = String(l.run_id ?? '')
          if (!newlyImportedRunIds.has(runId)) {
            continue
          }
          stmt.run(
            runId,
            String(l.node_id ?? ''),
            Number(l.attempt_seq ?? 1),
            Number(l.sub_turn_seq ?? 1),
            String(l.stream ?? 'stdout'),
            String(l.chunk ?? ''),
            String(l.created_at ?? '')
          )
        }
      }
    })

    return { ok: true, mergedRuns, mergedNodes }
  } catch {
    return { ok: false, mergedRuns: 0, mergedNodes: 0 }
  } finally {
    try {
      legacy.close()
    } catch {
      // Ignore close failure
    }
  }
}

type LegacyMergeMetaState = {
  allCompleted?: boolean
  completedDirs?: string[]
}

function parseLegacyMergeMeta(raw: string | null): LegacyMergeMetaState | null {
  if (!raw) {
    return null
  }
  try {
    const parsed = JSON.parse(raw) as LegacyMergeMetaState
    // Backward compatibility: older marker without `allCompleted` treated as completed.
    if (typeof parsed.allCompleted === 'boolean') {
      return parsed
    }
    return { allCompleted: true, completedDirs: parsed.completedDirs ?? [] }
  } catch {
    return { allCompleted: true, completedDirs: [] }
  }
}

/**
 * One-time, idempotent, read-only merge of sibling `~/.orca-wf/<legacy>/workflow.sqlite` databases.
 * Retries locked/unreadable legacy DBs on subsequent startups while recording succeeded sources.
 * Never deletes or modifies legacy directories (kept as read-only backups).
 */
export function mergeLegacyWorkflowDatabases(
  targetDb: WorkflowDb,
  options: {
    wfRootDir: string
    currentDirName: string
    respectEnvOverride?: boolean
  }
): LegacyMergeReport {
  if (options.respectEnvOverride !== false && process.env.ORCA_WORKFLOW_DATA_DIR?.trim()) {
    return { skipped: true, scannedDirs: 0, mergedRuns: 0, mergedNodes: 0 }
  }
  const prevState = parseLegacyMergeMeta(targetDb.getMeta(LEGACY_MERGE_META_KEY))
  if (prevState?.allCompleted) {
    return { skipped: true, scannedDirs: 0, mergedRuns: 0, mergedNodes: 0 }
  }
  if (!existsSync(options.wfRootDir)) {
    targetDb.setMeta(
      LEGACY_MERGE_META_KEY,
      JSON.stringify({
        allCompleted: true,
        completedDirs: [],
        mergedAt: new Date().toISOString(),
        scannedDirs: 0,
        mergedRuns: 0
      })
    )
    return { skipped: false, scannedDirs: 0, mergedRuns: 0, mergedNodes: 0 }
  }

  const completedSet = new Set((prevState?.completedDirs ?? []).map((d) => d.toLowerCase()))
  let scannedDirs = 0
  let mergedRuns = 0
  let mergedNodes = 0
  let failedDirs = 0
  const currentNorm = options.currentDirName.toLowerCase()

  const entries = readdirSync(options.wfRootDir, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue
    }
    const normName = entry.name.toLowerCase()
    if (normName === currentNorm || completedSet.has(normName)) {
      continue
    }
    const candidateDb = join(options.wfRootDir, entry.name, 'workflow.sqlite')
    if (!existsSync(candidateDb)) {
      continue
    }
    scannedDirs += 1
    const res = mergeSingleLegacyDb(targetDb, candidateDb)
    if (res.ok) {
      completedSet.add(normName)
      mergedRuns += res.mergedRuns
      mergedNodes += res.mergedNodes
    } else {
      failedDirs += 1
    }
  }

  targetDb.setMeta(
    LEGACY_MERGE_META_KEY,
    JSON.stringify({
      allCompleted: failedDirs === 0,
      completedDirs: [...completedSet],
      failedDirs,
      mergedAt: new Date().toISOString(),
      scannedDirs,
      mergedRuns,
      mergedNodes
    })
  )
  return { skipped: false, scannedDirs, mergedRuns, mergedNodes }
}
