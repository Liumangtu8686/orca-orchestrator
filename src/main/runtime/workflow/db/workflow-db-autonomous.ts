import type { DatabaseSync } from 'node:sqlite'
import type { AutonomousRuntimeState } from '../../../../shared/workflow/workflow-types'

export function getAutonomousStateRow(
  db: DatabaseSync,
  runId: string
): AutonomousRuntimeState | null {
  const row = db
    .prepare('SELECT state_json FROM workflow_autonomous_state WHERE run_id = ?')
    .get(runId) as { state_json: string } | undefined
  if (!row) {
    return null
  }
  try {
    return JSON.parse(String(row.state_json)) as AutonomousRuntimeState
  } catch {
    return null
  }
}

export function upsertAutonomousStateRow(db: DatabaseSync, state: AutonomousRuntimeState): void {
  db.prepare(
    `INSERT INTO workflow_autonomous_state (run_id, status, state_json, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(run_id) DO UPDATE SET
       status = excluded.status,
       state_json = excluded.state_json,
       updated_at = excluded.updated_at`
  ).run(state.runId, state.status, JSON.stringify(state), state.updatedAt)
}

export function deleteAutonomousStateRow(db: DatabaseSync, runId: string): void {
  db.prepare('DELETE FROM workflow_autonomous_state WHERE run_id = ?').run(runId)
}
