import type { WorkflowMutationResult } from '#shared/workflow/workflow-types'
import type { WorkflowEngine } from '../engine/workflow-engine'
import {
  executeDeleteRun,
  RUN_DELETE_BUSY_MESSAGE,
  runHasLiveExecution
} from '../engine/workflow-lifecycle-actions'
import { failMutation } from '../engine/workflow-interventions'

export const BLUEPRINT_DELETE_BUSY_MESSAGE = '存在运行中任务，请先停止'

export async function removeBlueprint(
  engine: WorkflowEngine,
  blueprintId: string
): Promise<WorkflowMutationResult<{ deleted: boolean }>> {
  const existing = engine.db.blueprints.getBlueprint(blueprintId)
  if (!existing) {
    return { ok: true, data: { deleted: false } }
  }
  const runIds = engine.db.blueprints.listRunIdsByBlueprint(blueprintId)
  for (const runId of runIds) {
    const run = engine.db.getRun(runId)
    if (!run) {
      continue
    }
    const live = await engine.withRunLock(runId, () => runHasLiveExecution(engine, run))
    if (live) {
      return failMutation('INVALID_STATE_TRANSITION', BLUEPRINT_DELETE_BUSY_MESSAGE, true)
    }
  }
  for (const runId of runIds) {
    const deleted = await executeDeleteRun(engine, { runId, includeThread: false })
    if (!deleted.ok) {
      return deleted.message === RUN_DELETE_BUSY_MESSAGE
        ? failMutation('INVALID_STATE_TRANSITION', BLUEPRINT_DELETE_BUSY_MESSAGE, true)
        : deleted
    }
  }
  const deleted = engine.db.transaction(() => {
    if (existing.isBuiltin) {
      engine.db.blueprints.dismissBuiltin(blueprintId)
    }
    return engine.db.blueprints.deleteBlueprint(blueprintId)
  })
  return { ok: true, data: { deleted } }
}
