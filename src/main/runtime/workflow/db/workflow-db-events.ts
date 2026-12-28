import type { DatabaseSync } from 'node:sqlite'
import type { WorkflowEventRecord, WorkflowEventType } from '#shared/workflow/workflow-types'
const EVENT_RETENTION_LIMIT = 2000

export function appendWorkflowEvent(
  db: DatabaseSync,
  runId: string,
  type: WorkflowEventType,
  payload: Record<string, unknown>,
  createdAt: string
): WorkflowEventRecord {
  const info = db
    .prepare(
      'INSERT INTO workflow_events (run_id, type, payload_json, created_at) VALUES (?, ?, ?, ?)'
    )
    .run(runId, type, JSON.stringify(payload), createdAt)
  const seq = Number(info.lastInsertRowid)
  // Retain bounded tail per run so cursor expiration is deterministic.
  db.prepare(
    `DELETE FROM workflow_events WHERE run_id = ? AND seq <= (
           SELECT seq FROM workflow_events WHERE run_id = ? ORDER BY seq DESC LIMIT 1 OFFSET ?
         )`
  ).run(runId, runId, EVENT_RETENTION_LIMIT)
  return { seq, runId, type, payload, createdAt }
}

export function getWorkflowEventWindow(
  db: DatabaseSync,
  runId: string
): { minSeq: number | null; maxSeq: number } {
  const row = db
    .prepare(
      'SELECT MIN(seq) as min_seq, MAX(seq) as max_seq FROM workflow_events WHERE run_id = ?'
    )
    .get(runId) as { min_seq: number | null; max_seq: number | null }
  return {
    minSeq: row.min_seq === null ? null : Number(row.min_seq),
    maxSeq: row.max_seq === null ? 0 : Number(row.max_seq)
  }
}

export function listWorkflowEventsAfterSeq(
  db: DatabaseSync,
  runId: string,
  afterSeq: number
): { expired: boolean; events: WorkflowEventRecord[] } {
  const { minSeq } = getWorkflowEventWindow(db, runId)
  if (afterSeq > 0 && minSeq !== null && afterSeq < minSeq - 1) {
    return { expired: true, events: [] }
  }
  const rows = db
    .prepare(
      'SELECT seq, run_id, type, payload_json, created_at FROM workflow_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC'
    )
    .all(runId, afterSeq) as Record<string, unknown>[]
  return {
    expired: false,
    events: rows.map((r) => ({
      seq: Number(r.seq),
      runId: String(r.run_id),
      type: r.type as WorkflowEventType,
      payload: JSON.parse(String(r.payload_json)),
      createdAt: String(r.created_at)
    }))
  }
}
