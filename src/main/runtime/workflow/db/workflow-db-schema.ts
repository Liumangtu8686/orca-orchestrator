import { createHash } from 'node:crypto'
import { migrateBlueprintSchema } from './workflow-db-blueprints'
import { migrateSoloSchema } from './workflow-db-solo'
import type { DatabaseSync } from 'node:sqlite'
import type {
  NodeRuntimeRecord,
  WorkflowChatTurnRecord,
  WorkflowNodeLogEntry,
  WorkflowOperationRecord,
  WorkflowRunRecord,
  WorkflowRunState
} from '../../../../shared/workflow/workflow-types'

const LOG_RETENTION_PER_NODE = 500

export const WORKFLOW_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS workflow_runs (
  run_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  title TEXT NOT NULL,
  mode TEXT NOT NULL,
  repo_path TEXT NOT NULL,
  base_ref TEXT NOT NULL,
  base_commit_sha TEXT NOT NULL,
  concurrency_limit INTEGER NOT NULL,
  state TEXT NOT NULL,
  spec_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_nodes (
  run_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  record_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (run_id, node_id),
  FOREIGN KEY (run_id) REFERENCES workflow_runs(run_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS workflow_manifests (
  manifest_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  attempt_seq INTEGER NOT NULL,
  superseded INTEGER NOT NULL DEFAULT 0,
  manifest_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_operations (
  op_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  target_attempt_id TEXT,
  target_execution_id TEXT,
  phase TEXT NOT NULL,
  owned_worktree_path TEXT,
  owned_trash_path TEXT,
  detail TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_injections (
  injection_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  attempt_seq INTEGER NOT NULL,
  status TEXT NOT NULL,
  record_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wf_events_run_seq ON workflow_events(run_id, seq);

CREATE TABLE IF NOT EXISTS workflow_mutation_receipts (
  receipt_key TEXT PRIMARY KEY,
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  response_json TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_sandbox_cleanups (
  cleanup_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  attempt_seq INTEGER NOT NULL,
  stage TEXT NOT NULL,
  record_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_chat_turns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  attempt_seq INTEGER NOT NULL,
  sub_turn_seq INTEGER NOT NULL,
  user_message TEXT NOT NULL,
  assistant_summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wf_chat_turns_run_node ON workflow_chat_turns(run_id, node_id, id);

CREATE TABLE IF NOT EXISTS workflow_node_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  attempt_seq INTEGER NOT NULL,
  sub_turn_seq INTEGER NOT NULL,
  stream TEXT NOT NULL,
  chunk TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wf_node_logs_run_node ON workflow_node_logs(run_id, node_id, id);

CREATE TABLE IF NOT EXISTS workflow_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_templates (
  template_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  mode TEXT NOT NULL,
  spec_json TEXT NOT NULL,
  is_builtin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_run_board (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  author_node_id TEXT,
  author_label TEXT NOT NULL,
  content TEXT NOT NULL,
  artifact_path TEXT,
  artifact_mime TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (run_id) REFERENCES workflow_runs(run_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_wf_run_board_run ON workflow_run_board(run_id, pinned DESC, created_at ASC);

CREATE TABLE IF NOT EXISTS workflow_autonomous_state (
  run_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  state_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (run_id) REFERENCES workflow_runs(run_id) ON DELETE CASCADE
);
`

export function hashMutationPayload(payload: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(payload ?? null))
    .digest('hex')
}

export function ensureWorkflowDbMigrations(db: DatabaseSync): void {
  migrateBlueprintSchema(db)
  migrateSoloSchema(db)
  const nodeCols = db.prepare('PRAGMA table_info(workflow_nodes)').all() as { name: string }[]
  const nodeNames = new Set(nodeCols.map((c) => c.name))
  if (!nodeNames.has('input_tokens')) {
    db.exec('ALTER TABLE workflow_nodes ADD COLUMN input_tokens INTEGER')
  }
  if (!nodeNames.has('output_tokens')) {
    db.exec('ALTER TABLE workflow_nodes ADD COLUMN output_tokens INTEGER')
  }
  if (!nodeNames.has('duration_ms')) {
    db.exec('ALTER TABLE workflow_nodes ADD COLUMN duration_ms INTEGER NOT NULL DEFAULT 0')
  }
  if (!nodeNames.has('retry_count')) {
    db.exec('ALTER TABLE workflow_nodes ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0')
  }

  const runCols = db.prepare('PRAGMA table_info(workflow_runs)').all() as { name: string }[]
  const runNames = new Set(runCols.map((c) => c.name))
  if (!runNames.has('thread_id')) {
    db.exec('ALTER TABLE workflow_runs ADD COLUMN thread_id TEXT')
  }
  if (!runNames.has('round_index')) {
    db.exec('ALTER TABLE workflow_runs ADD COLUMN round_index INTEGER NOT NULL DEFAULT 1')
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_wf_runs_thread ON workflow_runs(thread_id, round_index)')

  const turnCols = db.prepare('PRAGMA table_info(workflow_chat_turns)').all() as { name: string }[]
  const turnNames = new Set(turnCols.map((c) => c.name))
  if (!turnNames.has('turn_kind')) {
    db.exec("ALTER TABLE workflow_chat_turns ADD COLUMN turn_kind TEXT NOT NULL DEFAULT 'chat'")
  }
  if (!turnNames.has('usage_json')) {
    db.exec('ALTER TABLE workflow_chat_turns ADD COLUMN usage_json TEXT')
  }
}

export function hydrateRunRow(row: Record<string, unknown>): WorkflowRunRecord {
  const repoPathRaw = String(row.repo_path ?? '')
  const baseRefRaw = String(row.base_ref ?? '')
  const baseCommitRaw = String(row.base_commit_sha ?? '')
  const runIdStr = String(row.run_id)
  const threadIdRaw = row.thread_id ? String(row.thread_id) : ''
  const roundIdxRaw = Number(row.round_index ?? 1)
  return {
    runId: runIdStr,
    blueprintId: row.blueprint_id ? String(row.blueprint_id) : null,
    pinned: Number(row.pinned ?? 0) === 1,
    blueprintState: row.blueprint_state_json ? JSON.parse(String(row.blueprint_state_json)) : null,
    sessionId: String(row.session_id),
    threadId: threadIdRaw || runIdStr,
    roundIndex: Number.isInteger(roundIdxRaw) && roundIdxRaw >= 1 ? roundIdxRaw : 1,
    title: String(row.title),
    mode: row.mode as WorkflowRunRecord['mode'],
    repoPath: repoPathRaw || null,
    baseRef: baseRefRaw || null,
    baseCommitSha: baseCommitRaw || null,
    concurrencyLimit: Number(row.concurrency_limit),
    state: row.state as WorkflowRunState,
    spec: JSON.parse(String(row.spec_json)),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  }
}

export function hydrateNodeRecord(rawJson: string): NodeRuntimeRecord {
  const parsed = JSON.parse(rawJson) as Partial<NodeRuntimeRecord>
  return {
    ...(parsed as NodeRuntimeRecord),
    nativeSessionId: parsed.nativeSessionId ?? null,
    handoff: parsed.handoff ?? null,
    usage: parsed.usage ?? {
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
      contextUsedTokens: null,
      contextWindowTokens: null,
      durationMs: 0,
      retryCount: Math.max(0, (parsed.attemptSeq ?? 0) - 1)
    }
  }
}

export function hydrateOperationRow(r: Record<string, unknown>): WorkflowOperationRecord {
  return {
    opId: String(r.op_id),
    runId: String(r.run_id),
    nodeId: String(r.node_id),
    kind: r.kind as WorkflowOperationRecord['kind'],
    targetAttemptId: r.target_attempt_id ? String(r.target_attempt_id) : null,
    targetExecutionId: r.target_execution_id ? String(r.target_execution_id) : null,
    phase: r.phase as WorkflowOperationRecord['phase'],
    ownedWorktreePath: r.owned_worktree_path ? String(r.owned_worktree_path) : null,
    ownedTrashPath: r.owned_trash_path ? String(r.owned_trash_path) : null,
    detail: r.detail ? String(r.detail) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at)
  }
}

export function insertChatTurnRow(
  db: DatabaseSync,
  turn: Omit<WorkflowChatTurnRecord, 'id'>
): WorkflowChatTurnRecord {
  const turnKind = turn.turnKind ?? 'chat'
  const usageJson = turn.usage ? JSON.stringify(turn.usage) : null
  const info = db
    .prepare(
      `INSERT INTO workflow_chat_turns
       (run_id, node_id, attempt_seq, sub_turn_seq, user_message, assistant_summary, turn_kind, usage_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      turn.runId,
      turn.nodeId,
      turn.attemptSeq,
      turn.subTurnSeq,
      turn.userMessage,
      turn.assistantSummary,
      turnKind,
      usageJson,
      turn.createdAt
    )
  return { id: Number(info.lastInsertRowid), ...turn, turnKind }
}

export function listChatTurnRows(
  db: DatabaseSync,
  runId: string,
  nodeId: string,
  limit = 100,
  offset?: number
): WorkflowChatTurnRecord[] {
  const rows =
    offset === undefined
      ? (db
          .prepare(
            `SELECT id, run_id, node_id, attempt_seq, sub_turn_seq, user_message, assistant_summary, turn_kind, usage_json, created_at
             FROM (
               SELECT id, run_id, node_id, attempt_seq, sub_turn_seq, user_message, assistant_summary, turn_kind, usage_json, created_at
               FROM workflow_chat_turns
               WHERE run_id = ? AND node_id = ?
               ORDER BY id DESC LIMIT ?
             )
             ORDER BY id ASC`
          )
          .all(runId, nodeId, limit) as Record<string, unknown>[])
      : (db
          .prepare(
            `SELECT id, run_id, node_id, attempt_seq, sub_turn_seq, user_message, assistant_summary, turn_kind, usage_json, created_at
             FROM workflow_chat_turns
             WHERE run_id = ? AND node_id = ?
             ORDER BY id ASC LIMIT ? OFFSET ?`
          )
          .all(runId, nodeId, limit, offset) as Record<string, unknown>[])
  return rows.map((r) => {
    let usage: WorkflowChatTurnRecord['usage'] = null
    if (typeof r.usage_json === 'string' && r.usage_json) {
      try {
        usage = JSON.parse(r.usage_json) as WorkflowChatTurnRecord['usage']
      } catch {
        usage = null
      }
    }
    const rawKind = r.turn_kind ? String(r.turn_kind) : 'chat'
    return {
      id: Number(r.id),
      runId: String(r.run_id),
      nodeId: String(r.node_id),
      attemptSeq: Number(r.attempt_seq),
      subTurnSeq: Number(r.sub_turn_seq),
      userMessage: String(r.user_message),
      assistantSummary: String(r.assistant_summary),
      turnKind: rawKind === 'compact_summary' ? 'compact_summary' : 'chat',
      usage,
      createdAt: String(r.created_at)
    }
  })
}

export function appendNodeLogRow(db: DatabaseSync, entry: Omit<WorkflowNodeLogEntry, 'id'>): void {
  db.prepare(
    `INSERT INTO workflow_node_logs
     (run_id, node_id, attempt_seq, sub_turn_seq, stream, chunk, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    entry.runId,
    entry.nodeId,
    entry.attemptSeq,
    entry.subTurnSeq,
    entry.stream,
    entry.chunk,
    entry.createdAt
  )
  db.prepare(
    `DELETE FROM workflow_node_logs WHERE run_id = ? AND node_id = ? AND id <= (
       SELECT id FROM workflow_node_logs WHERE run_id = ? AND node_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?
     )`
  ).run(entry.runId, entry.nodeId, entry.runId, entry.nodeId, LOG_RETENTION_PER_NODE)
}

export function getMetaValue(db: DatabaseSync, key: string): string | null {
  const row = db.prepare('SELECT value FROM workflow_meta WHERE key = ?').get(key) as
    | { value: string }
    | undefined
  return row ? String(row.value) : null
}

export function setMetaValue(
  db: DatabaseSync,
  key: string,
  value: string,
  updatedAt: string
): void {
  db.prepare(
    `INSERT INTO workflow_meta (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       updated_at = excluded.updated_at`
  ).run(key, value, updatedAt)
}

export function listNodeLogRows(
  db: DatabaseSync,
  runId: string,
  nodeId: string,
  offset: number,
  limit: number
): { total: number; entries: WorkflowNodeLogEntry[] } {
  const countRow = db
    .prepare('SELECT COUNT(*) as total FROM workflow_node_logs WHERE run_id = ? AND node_id = ?')
    .get(runId, nodeId) as { total: number }
  const rows = db
    .prepare(
      `SELECT id, run_id, node_id, attempt_seq, sub_turn_seq, stream, chunk, created_at
       FROM workflow_node_logs
       WHERE run_id = ? AND node_id = ?
       ORDER BY id ASC LIMIT ? OFFSET ?`
    )
    .all(runId, nodeId, limit, offset) as Record<string, unknown>[]
  return {
    total: Number(countRow.total ?? 0),
    entries: rows.map((r) => ({
      id: Number(r.id),
      runId: String(r.run_id),
      nodeId: String(r.node_id),
      attemptSeq: Number(r.attempt_seq),
      subTurnSeq: Number(r.sub_turn_seq),
      stream: r.stream as WorkflowNodeLogEntry['stream'],
      chunk: String(r.chunk),
      createdAt: String(r.created_at)
    }))
  }
}
