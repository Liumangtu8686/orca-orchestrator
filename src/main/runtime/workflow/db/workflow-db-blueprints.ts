import type { DatabaseSync } from 'node:sqlite'
import {
  UNGROUPED_BLUEPRINT_GROUP_ID,
  type BlueprintRuntimeState,
  type WorkflowBlueprint,
  type WorkflowBlueprintGroup
} from '#shared/workflow/workflow-phase6a-types'
import { BUILTIN_BLUEPRINT_GROUPS, BUILTIN_BLUEPRINTS } from '../blueprint/blueprint-builtins'

export function migrateBlueprintSchema(db: DatabaseSync): void {
  const names = new Set(
    (db.prepare('PRAGMA table_info(workflow_runs)').all() as { name: string }[]).map((c) => c.name)
  )
  for (const [column, declaration] of [
    ['blueprint_id', 'TEXT'],
    ['pinned', 'INTEGER NOT NULL DEFAULT 0'],
    ['blueprint_state_json', 'TEXT']
  ]) {
    if (!names.has(column)) {
      db.exec(`ALTER TABLE workflow_runs ADD COLUMN ${column} ${declaration}`)
    }
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS workflow_blueprint_groups (
      group_id TEXT PRIMARY KEY, record_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_blueprints (
      blueprint_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, record_json TEXT NOT NULL,
      FOREIGN KEY (group_id) REFERENCES workflow_blueprint_groups(group_id) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS idx_wf_runs_blueprint ON workflow_runs(blueprint_id);
    CREATE INDEX IF NOT EXISTS idx_wf_blueprints_group ON workflow_blueprints(group_id);
  `)
}

const DISMISSED_BUILTINS_KEY = 'builtin_blueprints_dismissed'

export class WorkflowBlueprintStore {
  constructor(private readonly db: DatabaseSync) {}

  seed(): void {
    const now = new Date().toISOString()
    const dismissed = this.dismissedBuiltinIds()
    // Dismissed builtin templates must not recreate their groups until an explicit restore.
    const neededGroupIds = new Set<string>()
    for (const blueprint of BUILTIN_BLUEPRINTS) {
      if (dismissed.has(blueprint.blueprintId) || this.getBlueprint(blueprint.blueprintId)) {
        continue
      }
      neededGroupIds.add(blueprint.groupId)
    }
    for (const blueprint of this.readBlueprints()) {
      if (blueprint.isBuiltin && dismissed.has(blueprint.blueprintId)) {
        continue
      }
      if (BUILTIN_BLUEPRINT_GROUPS.some((group) => group.groupId === blueprint.groupId)) {
        neededGroupIds.add(blueprint.groupId)
      }
    }
    for (const group of BUILTIN_BLUEPRINT_GROUPS) {
      if (!neededGroupIds.has(group.groupId) || this.getGroup(group.groupId)) {
        continue
      }
      this.putGroup({ ...group, isBuiltin: true, createdAt: now, updatedAt: now })
    }
    for (const blueprint of BUILTIN_BLUEPRINTS) {
      if (dismissed.has(blueprint.blueprintId) || this.getBlueprint(blueprint.blueprintId)) {
        continue
      }
      this.putBlueprint({
        ...blueprint,
        isBuiltin: true,
        revision: 1,
        createdAt: now,
        updatedAt: now
      })
    }
    const key = 'phase6a_blueprints_seeded_v1'
    this.db
      .prepare(
        `INSERT INTO workflow_meta (key, value, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO NOTHING`
      )
      .run(key, '1', now)
  }

  listGroups(): WorkflowBlueprintGroup[] {
    return (
      this.db.prepare('SELECT record_json FROM workflow_blueprint_groups').all() as {
        record_json: string
      }[]
    )
      .map((row) => JSON.parse(row.record_json) as WorkflowBlueprintGroup)
      .filter((group) => group.groupId !== UNGROUPED_BLUEPRINT_GROUP_ID)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt))
  }

  getGroup(id: string): WorkflowBlueprintGroup | null {
    const row = this.db
      .prepare('SELECT record_json FROM workflow_blueprint_groups WHERE group_id = ?')
      .get(id) as { record_json: string } | undefined
    return row ? JSON.parse(row.record_json) : null
  }

  putGroup(group: WorkflowBlueprintGroup): void {
    this.db
      .prepare(`INSERT INTO workflow_blueprint_groups (group_id, record_json) VALUES (?, ?)
      ON CONFLICT(group_id) DO UPDATE SET record_json = excluded.record_json`)
      .run(group.groupId, JSON.stringify(group))
  }

  deleteGroup(id: string): boolean {
    return (
      Number(
        this.db.prepare('DELETE FROM workflow_blueprint_groups WHERE group_id = ?').run(id).changes
      ) > 0
    )
  }

  listBlueprints(groupId?: string): WorkflowBlueprint[] {
    const dismissed = this.dismissedBuiltinIds()
    return this.readBlueprints(groupId).filter(
      (row) => !(row.isBuiltin && dismissed.has(row.blueprintId))
    )
  }

  /** Stored rows, including dismissed builtins hidden from the catalog. */
  listBlueprintRows(groupId?: string): WorkflowBlueprint[] {
    return this.readBlueprints(groupId)
  }

  private readBlueprints(groupId?: string): WorkflowBlueprint[] {
    return (
      this.db.prepare('SELECT record_json FROM workflow_blueprints').all() as {
        record_json: string
      }[]
    )
      .map((row) => JSON.parse(row.record_json) as WorkflowBlueprint)
      .filter((row) => !groupId || row.groupId === groupId)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt))
  }

  getBlueprint(id: string): WorkflowBlueprint | null {
    const row = this.db
      .prepare('SELECT record_json FROM workflow_blueprints WHERE blueprint_id = ?')
      .get(id) as { record_json: string } | undefined
    return row ? JSON.parse(row.record_json) : null
  }

  putBlueprint(blueprint: WorkflowBlueprint): void {
    this.db
      .prepare(`INSERT INTO workflow_blueprints (blueprint_id, group_id, record_json) VALUES (?, ?, ?)
      ON CONFLICT(blueprint_id) DO UPDATE SET group_id = excluded.group_id, record_json = excluded.record_json`)
      .run(blueprint.blueprintId, blueprint.groupId, JSON.stringify(blueprint))
  }

  deleteBlueprint(id: string): boolean {
    return (
      Number(
        this.db.prepare('DELETE FROM workflow_blueprints WHERE blueprint_id = ?').run(id).changes
      ) > 0
    )
  }

  listRunIdsByBlueprint(blueprintId: string): string[] {
    return (
      this.db
        .prepare('SELECT run_id FROM workflow_runs WHERE blueprint_id = ?')
        .all(blueprintId) as {
        run_id: string
      }[]
    ).map((row) => row.run_id)
  }

  dismissBuiltin(blueprintId: string): void {
    const ids = this.dismissedBuiltinIds()
    ids.add(blueprintId)
    this.writeMeta(DISMISSED_BUILTINS_KEY, JSON.stringify([...ids]))
  }

  clearDismissedBuiltins(): void {
    this.writeMeta(DISMISSED_BUILTINS_KEY, '[]')
  }

  dismissedBuiltinIds(): Set<string> {
    return this.readDismissedBuiltinIds()
  }

  dismissedBuiltinCount(): number {
    const dismissed = this.readDismissedBuiltinIds()
    return BUILTIN_BLUEPRINTS.filter((blueprint) => dismissed.has(blueprint.blueprintId)).length
  }

  private readDismissedBuiltinIds(): Set<string> {
    const raw = this.readMeta(DISMISSED_BUILTINS_KEY)
    if (!raw) {
      return new Set()
    }
    try {
      const parsed = JSON.parse(raw) as unknown
      return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : [])
    } catch {
      return new Set()
    }
  }

  private readMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM workflow_meta WHERE key = ?').get(key) as
      | { value: string }
      | undefined
    return row ? String(row.value) : null
  }

  private writeMeta(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO workflow_meta (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(key, value, new Date().toISOString())
  }

  saveState(runId: string, state: BlueprintRuntimeState, now = new Date().toISOString()): void {
    this.db
      .prepare(
        'UPDATE workflow_runs SET blueprint_id = ?, blueprint_state_json = ?, updated_at = ? WHERE run_id = ?'
      )
      .run(state.blueprintId, JSON.stringify(state), now, runId)
  }

  setPinned(runId: string, pinned: boolean): boolean {
    return (
      Number(
        this.db
          .prepare('UPDATE workflow_runs SET pinned = ?, updated_at = ? WHERE run_id = ?')
          .run(pinned ? 1 : 0, new Date().toISOString(), runId).changes
      ) > 0
    )
  }
}
