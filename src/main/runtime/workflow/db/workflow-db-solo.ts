import type { DatabaseSync } from 'node:sqlite'
import type {
  SoloThreadError,
  SoloThreadHeaderRecord,
  SoloThreadKind,
  SoloThreadPersistentStatus,
  SoloThreadSegmentRecord
} from '../../../../shared/workflow/workflow-phase6d-types'
import type { WorkflowCliId, WorkflowEffort } from '../../../../shared/workflow/workflow-types'

export const WORKFLOW_SOLO_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS workflow_solo_threads (
  thread_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'native_acp',
  active_native_session_id TEXT,
  run_id TEXT,
  superseded_run_id TEXT,
  title TEXT NOT NULL,
  cli_id TEXT NOT NULL,
  model TEXT,
  effort TEXT,
  workspace_dir TEXT,
  last_status TEXT NOT NULL DEFAULT 'idle',
  last_error_json TEXT,
  active_turn_id TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wf_solo_threads_updated ON workflow_solo_threads(pinned DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS workflow_solo_segments (
  thread_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  native_session_id TEXT NOT NULL,
  cli_id TEXT NOT NULL,
  model TEXT,
  effort TEXT,
  workspace_dir TEXT,
  journal_rel_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (thread_id, seq),
  FOREIGN KEY (thread_id) REFERENCES workflow_solo_threads(thread_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_wf_solo_segments_thread ON workflow_solo_segments(thread_id, seq ASC);
`

export function migrateSoloSchema(db: DatabaseSync): void {
  db.exec(WORKFLOW_SOLO_SCHEMA_SQL)
}

function hydrateThreadRow(row: Record<string, unknown>): SoloThreadHeaderRecord {
  let lastError: SoloThreadError | null = null
  if (row.last_error_json) {
    try {
      lastError = JSON.parse(String(row.last_error_json)) as SoloThreadError
    } catch {
      lastError = null
    }
  }
  const rawStatus = String(row.last_status ?? 'idle')
  const lastStatus: SoloThreadPersistentStatus =
    rawStatus === 'error' || rawStatus === 'interrupted' ? rawStatus : 'idle'
  return {
    threadId: String(row.thread_id),
    kind: (String(row.kind ?? 'native_acp') as SoloThreadKind) || 'native_acp',
    activeNativeSessionId: row.active_native_session_id
      ? String(row.active_native_session_id)
      : null,
    runId: row.run_id ? String(row.run_id) : null,
    supersededRunId: row.superseded_run_id ? String(row.superseded_run_id) : null,
    title: String(row.title ?? ''),
    cliId: String(row.cli_id) as WorkflowCliId,
    model: row.model ? String(row.model) : null,
    effort: (row.effort ? String(row.effort) : null) as WorkflowEffort,
    workspaceDir: row.workspace_dir ? String(row.workspace_dir) : null,
    lastStatus,
    lastError,
    pinned: Number(row.pinned ?? 0) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  }
}

function hydrateSegmentRow(row: Record<string, unknown>): SoloThreadSegmentRecord {
  return {
    threadId: String(row.thread_id),
    seq: Number(row.seq),
    nativeSessionId: String(row.native_session_id),
    cliId: String(row.cli_id) as WorkflowCliId,
    model: row.model ? String(row.model) : null,
    effort: (row.effort ? String(row.effort) : null) as WorkflowEffort,
    workspaceDir: row.workspace_dir ? String(row.workspace_dir) : null,
    journalRelPath: String(row.journal_rel_path),
    createdAt: String(row.created_at)
  }
}

export class WorkflowSoloStore {
  constructor(private readonly db: DatabaseSync) {}

  insertThread(thread: SoloThreadHeaderRecord, activeTurnId: string | null = null): void {
    this.db
      .prepare(
        `INSERT INTO workflow_solo_threads (
           thread_id, kind, active_native_session_id, run_id, superseded_run_id,
           title, cli_id, model, effort, workspace_dir,
           last_status, last_error_json, active_turn_id, pinned, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        thread.threadId,
        thread.kind,
        thread.activeNativeSessionId,
        thread.runId,
        thread.supersededRunId,
        thread.title,
        thread.cliId,
        thread.model,
        thread.effort,
        thread.workspaceDir,
        thread.lastStatus,
        thread.lastError ? JSON.stringify(thread.lastError) : null,
        activeTurnId,
        thread.pinned ? 1 : 0,
        thread.createdAt,
        thread.updatedAt
      )
  }

  getThread(threadId: string): SoloThreadHeaderRecord | null {
    const row = this.db
      .prepare('SELECT * FROM workflow_solo_threads WHERE thread_id = ?')
      .get(threadId) as Record<string, unknown> | undefined
    return row ? hydrateThreadRow(row) : null
  }

  listThreads(): SoloThreadHeaderRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM workflow_solo_threads ORDER BY pinned DESC, updated_at DESC')
      .all() as Record<string, unknown>[]
    return rows.map(hydrateThreadRow)
  }

  listSupersededRunIds(): Set<string> {
    const rows = this.db
      .prepare(
        'SELECT superseded_run_id FROM workflow_solo_threads WHERE superseded_run_id IS NOT NULL'
      )
      .all() as { superseded_run_id: string }[]
    return new Set(rows.map((r) => r.superseded_run_id).filter(Boolean))
  }

  markTurnOpen(threadId: string, turnId: string, updatedAt: string): void {
    this.db
      .prepare(
        `UPDATE workflow_solo_threads
         SET active_turn_id = ?, last_error_json = NULL, updated_at = ?
         WHERE thread_id = ?`
      )
      .run(turnId, updatedAt, threadId)
  }

  settleThreadState(
    threadId: string,
    status: SoloThreadPersistentStatus,
    error: SoloThreadError | null,
    updatedAt: string,
    activeNativeSessionId?: string | null
  ): void {
    if (activeNativeSessionId !== undefined) {
      this.db
        .prepare(
          `UPDATE workflow_solo_threads
           SET last_status = ?, last_error_json = ?, active_turn_id = NULL,
               active_native_session_id = ?, updated_at = ?
           WHERE thread_id = ?`
        )
        .run(
          status,
          error ? JSON.stringify(error) : null,
          activeNativeSessionId,
          updatedAt,
          threadId
        )
      return
    }
    this.db
      .prepare(
        `UPDATE workflow_solo_threads
         SET last_status = ?, last_error_json = ?, active_turn_id = NULL, updated_at = ?
         WHERE thread_id = ?`
      )
      .run(status, error ? JSON.stringify(error) : null, updatedAt, threadId)
  }

  updateThreadModel(
    threadId: string,
    patch: {
      cliId: WorkflowCliId
      model: string | null
      effort: WorkflowEffort
      workspaceDir?: string | null
    },
    updatedAt: string
  ): SoloThreadHeaderRecord | null {
    if (patch.workspaceDir !== undefined) {
      this.db
        .prepare(
          `UPDATE workflow_solo_threads
           SET cli_id = ?, model = ?, effort = ?, workspace_dir = ?, updated_at = ?
           WHERE thread_id = ?`
        )
        .run(patch.cliId, patch.model, patch.effort, patch.workspaceDir, updatedAt, threadId)
    } else {
      this.db
        .prepare(
          `UPDATE workflow_solo_threads
           SET cli_id = ?, model = ?, effort = ?, updated_at = ?
           WHERE thread_id = ?`
        )
        .run(patch.cliId, patch.model, patch.effort, updatedAt, threadId)
    }
    return this.getThread(threadId)
  }

  updateThreadActiveSession(
    threadId: string,
    activeNativeSessionId: string,
    patch: {
      cliId: WorkflowCliId
      model: string | null
      effort: WorkflowEffort
      workspaceDir: string | null
    },
    updatedAt: string
  ): void {
    this.db
      .prepare(
        `UPDATE workflow_solo_threads
         SET active_native_session_id = ?, cli_id = ?, model = ?, effort = ?, workspace_dir = ?, updated_at = ?
         WHERE thread_id = ?`
      )
      .run(
        activeNativeSessionId,
        patch.cliId,
        patch.model,
        patch.effort,
        patch.workspaceDir,
        updatedAt,
        threadId
      )
  }

  setThreadKind(threadId: string, kind: SoloThreadKind, updatedAt: string): void {
    this.db
      .prepare('UPDATE workflow_solo_threads SET kind = ?, updated_at = ? WHERE thread_id = ?')
      .run(kind, updatedAt, threadId)
  }

  setThreadPinned(
    threadId: string,
    pinned: boolean,
    updatedAt: string
  ): SoloThreadHeaderRecord | null {
    this.db
      .prepare('UPDATE workflow_solo_threads SET pinned = ?, updated_at = ? WHERE thread_id = ?')
      .run(pinned ? 1 : 0, updatedAt, threadId)
    return this.getThread(threadId)
  }

  deleteThread(threadId: string): boolean {
    const res = this.db
      .prepare('DELETE FROM workflow_solo_threads WHERE thread_id = ?')
      .run(threadId)
    return Number(res.changes ?? 0) > 0
  }

  appendSegment(segment: SoloThreadSegmentRecord): void {
    this.db
      .prepare(
        `INSERT INTO workflow_solo_segments (
           thread_id, seq, native_session_id, cli_id, model, effort, workspace_dir, journal_rel_path, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        segment.threadId,
        segment.seq,
        segment.nativeSessionId,
        segment.cliId,
        segment.model,
        segment.effort,
        segment.workspaceDir,
        segment.journalRelPath,
        segment.createdAt
      )
  }

  listSegments(threadId: string): SoloThreadSegmentRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM workflow_solo_segments WHERE thread_id = ? ORDER BY seq ASC')
      .all(threadId) as Record<string, unknown>[]
    return rows.map(hydrateSegmentRow)
  }

  getLatestSegment(threadId: string): SoloThreadSegmentRecord | null {
    const row = this.db
      .prepare('SELECT * FROM workflow_solo_segments WHERE thread_id = ? ORDER BY seq DESC LIMIT 1')
      .get(threadId) as Record<string, unknown> | undefined
    return row ? hydrateSegmentRow(row) : null
  }

  markInterruptedOnStartup(now: string): number {
    const errJson = JSON.stringify({
      code: 'RUNTIME_RESTART_INTERRUPTED',
      message: '上次对话因应用重启而中断，可点击重试继续。',
      recoverable: true
    } satisfies SoloThreadError)
    const res = this.db
      .prepare(
        `UPDATE workflow_solo_threads
         SET last_status = 'interrupted',
             last_error_json = ?,
             active_turn_id = NULL,
             updated_at = ?
         WHERE active_turn_id IS NOT NULL`
      )
      .run(errJson, now)
    return Number(res.changes ?? 0)
  }
}
