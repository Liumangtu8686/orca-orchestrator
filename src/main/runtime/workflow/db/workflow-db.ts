import {
  appendWorkflowEvent,
  getWorkflowEventWindow,
  listWorkflowEventsAfterSeq
} from './workflow-db-events'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { WorkflowBlueprintStore } from './workflow-db-blueprints'
import { WorkflowSoloStore } from './workflow-db-solo'
import type {
  ArtifactManifest,
  AutonomousRuntimeState,
  NodeRuntimeRecord,
  PendingSandboxCleanupRecord,
  RunBoardEntry,
  WorkflowChatTurnRecord,
  WorkflowEventRecord,
  WorkflowEventType,
  WorkflowInjectionRecord,
  WorkflowNodeLogEntry,
  WorkflowOperationRecord,
  WorkflowRunRecord,
  WorkflowRunState,
  WorkflowSessionSpec
} from '../../../../shared/workflow/workflow-types'
import {
  deleteAutonomousStateRow,
  getAutonomousStateRow,
  upsertAutonomousStateRow
} from './workflow-db-autonomous'
import {
  deleteBoardEntryRow,
  getBoardEntryRow,
  insertBoardEntryRow,
  listBoardEntryRows,
  updateBoardEntryPinnedRow
} from './workflow-db-board'
import {
  WORKFLOW_SCHEMA_SQL,
  appendNodeLogRow,
  ensureWorkflowDbMigrations,
  getMetaValue,
  hashMutationPayload,
  hydrateNodeRecord,
  hydrateOperationRow,
  hydrateRunRow,
  insertChatTurnRow,
  listChatTurnRows,
  listNodeLogRows,
  setMetaValue
} from './workflow-db-schema'

export { hashMutationPayload }

const RECEIPT_TTL_MS = 24 * 60 * 60 * 1000

export type ReceiptCheckResult =
  | { kind: 'acquired' }
  | { kind: 'completed'; responseJson: string }
  | { kind: 'pending' }
  | { kind: 'conflict' }

export class WorkflowDb {
  readonly blueprints: WorkflowBlueprintStore
  readonly solo: WorkflowSoloStore
  private readonly db: DatabaseSync
  private inTransaction = false
  private closed = false

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true })
    }
    this.db = new DatabaseSync(dbPath)
    this.db.exec('PRAGMA journal_mode = WAL;')
    this.db.exec('PRAGMA busy_timeout = 5000;')
    this.db.exec('PRAGMA foreign_keys = ON;')
    this.db.exec(WORKFLOW_SCHEMA_SQL)
    ensureWorkflowDbMigrations(this.db)
    this.blueprints = new WorkflowBlueprintStore(this.db)
    this.solo = new WorkflowSoloStore(this.db)
    this.transaction(() => this.blueprints.seed())
  }

  isOpen(): boolean {
    return !this.closed
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.db.close()
  }

  rawDb(): DatabaseSync {
    return this.db
  }

  getMeta(key: string): string | null {
    return getMetaValue(this.db, key)
  }

  setMeta(key: string, value: string, updatedAt = new Date().toISOString()): void {
    setMetaValue(this.db, key, value, updatedAt)
  }

  transaction<T>(fn: () => T): T {
    if (this.inTransaction) {
      return fn()
    }
    this.inTransaction = true
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    } finally {
      this.inTransaction = false
    }
  }

  insertRun(run: WorkflowRunRecord): void {
    this.db
      .prepare(
        `INSERT INTO workflow_runs
         (run_id, session_id, thread_id, round_index, title, mode, repo_path, base_ref, base_commit_sha, concurrency_limit, state, spec_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        run.runId,
        run.sessionId,
        run.threadId || run.runId,
        run.roundIndex || 1,
        run.title,
        run.mode,
        run.repoPath ?? '',
        run.baseRef ?? '',
        run.baseCommitSha ?? '',
        run.concurrencyLimit,
        run.state,
        JSON.stringify(run.spec),
        run.createdAt,
        run.updatedAt
      )
  }

  getRun(runId: string): WorkflowRunRecord | null {
    const row = this.db.prepare('SELECT * FROM workflow_runs WHERE run_id = ?').get(runId) as
      | Record<string, unknown>
      | undefined
    return row ? hydrateRunRow(row) : null
  }

  listRunsByThread(threadId: string): WorkflowRunRecord[] {
    const rows = this.db
      .prepare(
        `SELECT run_id FROM workflow_runs
         WHERE COALESCE(NULLIF(thread_id, ''), run_id) = ?
         ORDER BY round_index ASC, created_at ASC`
      )
      .all(threadId) as { run_id: string }[]
    return rows.map((r) => this.getRun(r.run_id)!).filter(Boolean)
  }

  listRuns(): WorkflowRunRecord[] {
    const rows = this.db
      .prepare('SELECT run_id FROM workflow_runs ORDER BY updated_at DESC, created_at DESC')
      .all() as {
      run_id: string
    }[]
    return rows.map((r) => this.getRun(r.run_id)!).filter(Boolean)
  }

  updateRunState(runId: string, state: WorkflowRunState, updatedAt: string): void {
    this.db
      .prepare('UPDATE workflow_runs SET state = ?, updated_at = ? WHERE run_id = ?')
      .run(state, updatedAt, runId)
  }

  updateRunSpec(runId: string, spec: WorkflowSessionSpec, updatedAt: string): void {
    this.db
      .prepare('UPDATE workflow_runs SET spec_json = ?, updated_at = ? WHERE run_id = ?')
      .run(JSON.stringify(spec), updatedAt, runId)
  }

  touchRunUpdatedAt(runId: string, updatedAt: string): void {
    this.db
      .prepare('UPDATE workflow_runs SET updated_at = ? WHERE run_id = ?')
      .run(updatedAt, runId)
  }

  deleteRunCascade(runId: string): boolean {
    return this.transaction(() => {
      deleteAutonomousStateRow(this.db, runId)
      this.db.prepare('DELETE FROM workflow_run_board WHERE run_id = ?').run(runId)
      this.db.prepare('DELETE FROM workflow_nodes WHERE run_id = ?').run(runId)
      this.db.prepare('DELETE FROM workflow_manifests WHERE run_id = ?').run(runId)
      this.db.prepare('DELETE FROM workflow_operations WHERE run_id = ?').run(runId)
      this.db.prepare('DELETE FROM workflow_injections WHERE run_id = ?').run(runId)
      this.db.prepare('DELETE FROM workflow_events WHERE run_id = ?').run(runId)
      this.db.prepare('DELETE FROM workflow_sandbox_cleanups WHERE run_id = ?').run(runId)
      this.db.prepare('DELETE FROM workflow_chat_turns WHERE run_id = ?').run(runId)
      this.db.prepare('DELETE FROM workflow_node_logs WHERE run_id = ?').run(runId)
      const res = this.db.prepare('DELETE FROM workflow_runs WHERE run_id = ?').run(runId)
      return Number(res.changes ?? 0) > 0
    })
  }

  upsertNode(node: NodeRuntimeRecord, updatedAt: string): void {
    const usage = node.usage ?? {
      inputTokens: null,
      outputTokens: null,
      durationMs: 0,
      retryCount: 0
    }
    this.db
      .prepare(
        `INSERT INTO workflow_nodes
         (run_id, node_id, record_json, input_tokens, output_tokens, duration_ms, retry_count, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(run_id, node_id) DO UPDATE SET
           record_json = excluded.record_json,
           input_tokens = excluded.input_tokens,
           output_tokens = excluded.output_tokens,
           duration_ms = excluded.duration_ms,
           retry_count = excluded.retry_count,
           updated_at = excluded.updated_at`
      )
      .run(
        node.runId,
        node.nodeId,
        JSON.stringify(node),
        usage.inputTokens,
        usage.outputTokens,
        usage.durationMs,
        usage.retryCount,
        updatedAt
      )
  }

  getNode(runId: string, nodeId: string): NodeRuntimeRecord | null {
    const row = this.db
      .prepare('SELECT record_json FROM workflow_nodes WHERE run_id = ? AND node_id = ?')
      .get(runId, nodeId) as { record_json: string } | undefined
    return row ? hydrateNodeRecord(row.record_json) : null
  }

  listNodes(runId: string): NodeRuntimeRecord[] {
    const rows = this.db
      .prepare('SELECT record_json FROM workflow_nodes WHERE run_id = ? ORDER BY node_id ASC')
      .all(runId) as { record_json: string }[]
    return rows.map((r) => hydrateNodeRecord(r.record_json))
  }

  saveManifest(manifest: ArtifactManifest): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO workflow_manifests
         (manifest_id, run_id, node_id, attempt_seq, superseded, manifest_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        manifest.manifestId,
        manifest.runId,
        manifest.nodeId,
        manifest.attemptSeq,
        manifest.superseded ? 1 : 0,
        JSON.stringify(manifest),
        manifest.createdAt
      )
  }

  getManifest(manifestId: string): ArtifactManifest | null {
    const row = this.db
      .prepare('SELECT manifest_json, superseded FROM workflow_manifests WHERE manifest_id = ?')
      .get(manifestId) as { manifest_json: string; superseded: number } | undefined
    if (!row) {
      return null
    }
    const parsed = JSON.parse(row.manifest_json) as ArtifactManifest
    parsed.superseded = row.superseded === 1
    return parsed
  }

  markManifestSuperseded(manifestId: string): void {
    const existing = this.getManifest(manifestId)
    if (!existing) {
      return
    }
    existing.superseded = true
    this.saveManifest(existing)
  }

  upsertOperation(op: WorkflowOperationRecord): void {
    this.db
      .prepare(
        `INSERT INTO workflow_operations
         (op_id, run_id, node_id, kind, target_attempt_id, target_execution_id, phase, owned_worktree_path, owned_trash_path, detail, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(op_id) DO UPDATE SET
           phase = excluded.phase,
           owned_worktree_path = excluded.owned_worktree_path,
           owned_trash_path = excluded.owned_trash_path,
           detail = excluded.detail,
           updated_at = excluded.updated_at`
      )
      .run(
        op.opId,
        op.runId,
        op.nodeId,
        op.kind,
        op.targetAttemptId,
        op.targetExecutionId,
        op.phase,
        op.ownedWorktreePath,
        op.ownedTrashPath,
        op.detail,
        op.createdAt,
        op.updatedAt
      )
  }

  listOpenOperations(): WorkflowOperationRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM workflow_operations WHERE phase IN ('intent_logged', 'executing') ORDER BY created_at ASC`
      )
      .all() as Record<string, unknown>[]
    return rows.map(hydrateOperationRow)
  }

  upsertInjection(inj: WorkflowInjectionRecord): void {
    this.db
      .prepare(
        `INSERT INTO workflow_injections
         (injection_id, run_id, node_id, attempt_seq, status, record_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(injection_id) DO UPDATE SET
           status = excluded.status,
           record_json = excluded.record_json,
           updated_at = excluded.updated_at`
      )
      .run(
        inj.injectionId,
        inj.runId,
        inj.nodeId,
        inj.attemptSeq,
        inj.status,
        JSON.stringify(inj),
        inj.createdAt,
        inj.updatedAt
      )
  }

  listInjections(runId: string, nodeId?: string, attemptSeq?: number): WorkflowInjectionRecord[] {
    let sql = 'SELECT record_json FROM workflow_injections WHERE run_id = ?'
    const params: (string | number)[] = [runId]
    if (nodeId !== undefined) {
      sql += ' AND node_id = ?'
      params.push(nodeId)
    }
    if (attemptSeq !== undefined) {
      sql += ' AND attempt_seq = ?'
      params.push(attemptSeq)
    }
    sql += ' ORDER BY created_at ASC'
    const rows = this.db.prepare(sql).all(...params) as { record_json: string }[]
    return rows.map((r) => JSON.parse(r.record_json) as WorkflowInjectionRecord)
  }

  appendEvent(
    runId: string,
    type: WorkflowEventType,
    payload: Record<string, unknown>,
    createdAt: string
  ): WorkflowEventRecord {
    return appendWorkflowEvent(this.db, runId, type, payload, createdAt)
  }

  getEventWindow(runId: string): { minSeq: number | null; maxSeq: number } {
    return getWorkflowEventWindow(this.db, runId)
  }

  listEventsAfterSeq(
    runId: string,
    afterSeq: number
  ): { expired: boolean; events: WorkflowEventRecord[] } {
    return listWorkflowEventsAfterSeq(this.db, runId, afterSeq)
  }

  beginMutationReceipt(receiptKey: string, payloadHash: string): ReceiptCheckResult {
    const now = Date.now()
    const row = this.db
      .prepare(
        'SELECT payload_hash, status, response_json, created_at_ms FROM workflow_mutation_receipts WHERE receipt_key = ?'
      )
      .get(receiptKey) as
      | {
          payload_hash: string
          status: string
          response_json: string | null
          created_at_ms: number
        }
      | undefined
    if (row && now - row.created_at_ms <= RECEIPT_TTL_MS) {
      if (row.payload_hash !== payloadHash) {
        return { kind: 'conflict' }
      }
      if (row.status === 'completed' && row.response_json) {
        return { kind: 'completed', responseJson: row.response_json }
      }
      return { kind: 'pending' }
    }
    this.db
      .prepare(
        `INSERT OR REPLACE INTO workflow_mutation_receipts
         (receipt_key, payload_hash, status, response_json, created_at_ms, updated_at_ms)
         VALUES (?, ?, 'pending', NULL, ?, ?)`
      )
      .run(receiptKey, payloadHash, now, now)
    return { kind: 'acquired' }
  }

  completeMutationReceipt(receiptKey: string, responseJson: string): void {
    this.db
      .prepare(
        'UPDATE workflow_mutation_receipts SET status = ?, response_json = ?, updated_at_ms = ? WHERE receipt_key = ?'
      )
      .run('completed', responseJson, Date.now(), receiptKey)
  }

  deletePendingReceipt(receiptKey: string): void {
    this.db
      .prepare(
        `DELETE FROM workflow_mutation_receipts WHERE receipt_key = ? AND status = 'pending'`
      )
      .run(receiptKey)
  }

  recoverPendingReceiptsOnStartup(): number {
    const responseJson = JSON.stringify({
      ok: false,
      code: 'RUNTIME_RESTART_INTERRUPTED',
      message:
        'Runtime restarted while this idempotent mutation was in flight; inspect snapshot before retrying with a new key.',
      retryable: true
    })
    const res = this.db
      .prepare(
        `UPDATE workflow_mutation_receipts SET status = 'completed', response_json = ?, updated_at_ms = ? WHERE status = 'pending'`
      )
      .run(responseJson, Date.now())
    return Number(res.changes ?? 0)
  }

  upsertSandboxCleanup(record: PendingSandboxCleanupRecord): void {
    this.db
      .prepare(
        `INSERT INTO workflow_sandbox_cleanups
         (cleanup_id, run_id, node_id, attempt_seq, stage, record_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(cleanup_id) DO UPDATE SET
           stage = excluded.stage,
           record_json = excluded.record_json,
           updated_at = excluded.updated_at`
      )
      .run(
        record.cleanupId,
        record.runId,
        record.nodeId,
        record.attemptSeq,
        record.stage,
        JSON.stringify(record),
        record.updatedAt
      )
  }

  listPendingSandboxCleanups(): PendingSandboxCleanupRecord[] {
    const rows = this.db
      .prepare(
        `SELECT record_json FROM workflow_sandbox_cleanups WHERE stage != 'done' ORDER BY updated_at ASC`
      )
      .all() as { record_json: string }[]
    return rows.map((r) => JSON.parse(r.record_json) as PendingSandboxCleanupRecord)
  }

  insertChatTurn(turn: Omit<WorkflowChatTurnRecord, 'id'>): WorkflowChatTurnRecord {
    return insertChatTurnRow(this.db, turn)
  }

  listChatTurns(
    runId: string,
    nodeId: string,
    limit = 100,
    offset?: number
  ): WorkflowChatTurnRecord[] {
    return listChatTurnRows(this.db, runId, nodeId, limit, offset)
  }

  appendNodeLog(entry: Omit<WorkflowNodeLogEntry, 'id'>): void {
    appendNodeLogRow(this.db, entry)
  }

  listNodeLogs(
    runId: string,
    nodeId: string,
    offset: number,
    limit: number
  ): { total: number; entries: WorkflowNodeLogEntry[] } {
    return listNodeLogRows(this.db, runId, nodeId, offset, limit)
  }

  listBoardEntries(runId: string): RunBoardEntry[] {
    return listBoardEntryRows(this.db, runId)
  }

  getBoardEntry(runId: string, entryId: string): RunBoardEntry | null {
    return getBoardEntryRow(this.db, runId, entryId)
  }

  insertBoardEntry(entry: RunBoardEntry): void {
    insertBoardEntryRow(this.db, entry)
  }

  updateBoardEntryPinned(runId: string, entryId: string, pinned: boolean): boolean {
    return updateBoardEntryPinnedRow(this.db, runId, entryId, pinned)
  }

  deleteBoardEntry(runId: string, entryId: string): boolean {
    return deleteBoardEntryRow(this.db, runId, entryId)
  }

  getAutonomousState(runId: string): AutonomousRuntimeState | null {
    return getAutonomousStateRow(this.db, runId)
  }

  upsertAutonomousState(state: AutonomousRuntimeState): void {
    upsertAutonomousStateRow(this.db, state)
  }
}
