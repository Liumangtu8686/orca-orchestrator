import type { DatabaseSync } from 'node:sqlite'
import type { RunBoardEntry, RunBoardEntryKind } from '../../../../shared/workflow/workflow-types'

function hydrateBoardRow(r: Record<string, unknown>): RunBoardEntry {
  return {
    id: String(r.id),
    runId: String(r.run_id),
    kind: r.kind as RunBoardEntryKind,
    authorNodeId: r.author_node_id ? String(r.author_node_id) : null,
    authorLabel: String(r.author_label),
    content: String(r.content),
    artifactPath: r.artifact_path ? String(r.artifact_path) : null,
    artifactMime: r.artifact_mime ? String(r.artifact_mime) : null,
    pinned: Number(r.pinned ?? 0) === 1,
    createdAt: String(r.created_at)
  }
}

export function listBoardEntryRows(db: DatabaseSync, runId: string): RunBoardEntry[] {
  const rows = db
    .prepare(
      `SELECT id, run_id, kind, author_node_id, author_label, content, artifact_path, artifact_mime, pinned, created_at
       FROM workflow_run_board
       WHERE run_id = ?
       ORDER BY pinned DESC, created_at ASC, id ASC`
    )
    .all(runId) as Record<string, unknown>[]
  return rows.map(hydrateBoardRow)
}

export function getBoardEntryRow(
  db: DatabaseSync,
  runId: string,
  entryId: string
): RunBoardEntry | null {
  const row = db
    .prepare(
      `SELECT id, run_id, kind, author_node_id, author_label, content, artifact_path, artifact_mime, pinned, created_at
       FROM workflow_run_board
       WHERE run_id = ? AND id = ?`
    )
    .get(runId, entryId) as Record<string, unknown> | undefined
  return row ? hydrateBoardRow(row) : null
}

export function insertBoardEntryRow(db: DatabaseSync, entry: RunBoardEntry): void {
  db.prepare(
    `INSERT OR REPLACE INTO workflow_run_board
     (id, run_id, kind, author_node_id, author_label, content, artifact_path, artifact_mime, pinned, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    entry.id,
    entry.runId,
    entry.kind,
    entry.authorNodeId,
    entry.authorLabel,
    entry.content,
    entry.artifactPath,
    entry.artifactMime,
    entry.pinned ? 1 : 0,
    entry.createdAt
  )
}

export function updateBoardEntryPinnedRow(
  db: DatabaseSync,
  runId: string,
  entryId: string,
  pinned: boolean
): boolean {
  const info = db
    .prepare('UPDATE workflow_run_board SET pinned = ? WHERE run_id = ? AND id = ?')
    .run(pinned ? 1 : 0, runId, entryId)
  return Number(info.changes ?? 0) > 0
}

export function deleteBoardEntryRow(db: DatabaseSync, runId: string, entryId: string): boolean {
  const info = db
    .prepare('DELETE FROM workflow_run_board WHERE run_id = ? AND id = ?')
    .run(runId, entryId)
  return Number(info.changes ?? 0) > 0
}
