import type { WorkflowRunListItem } from '../../../../../shared/workflow/workflow-types'
import { invalidateBlueprintRuns } from './orchestrator-blueprint-run-generation'
import type { OrchestratorStore } from './orchestrator-types'

type RunListState = Pick<
  OrchestratorStore,
  'runs' | 'blueprintRunsByBlueprintId' | 'activeBlueprintRunIdByBlueprintId'
>

export function sessionRunIds(
  state: RunListState,
  runId: string,
  includeThread: boolean
): Set<string> {
  const pool = [...state.runs, ...Object.values(state.blueprintRunsByBlueprintId).flat()]
  const root = pool.find((run) => run.runId === runId)
  const ids = new Set<string>([runId])
  if (!includeThread) {
    return ids
  }
  const threadKey = root ? root.threadId || root.runId : runId
  for (const run of pool) {
    if ((run.threadId || run.runId) === threadKey) {
      ids.add(run.runId)
    }
  }
  return ids
}

export function omitBlueprintRunIds(
  state: RunListState,
  ids: ReadonlySet<string>
): Pick<OrchestratorStore, 'blueprintRunsByBlueprintId' | 'activeBlueprintRunIdByBlueprintId'> {
  const blueprintRunsByBlueprintId: Record<string, WorkflowRunListItem[]> = {}
  for (const [blueprintId, runs] of Object.entries(state.blueprintRunsByBlueprintId)) {
    const kept = runs.filter((run) => !ids.has(run.runId))
    if (kept.length !== runs.length) {
      invalidateBlueprintRuns(blueprintId)
    }
    blueprintRunsByBlueprintId[blueprintId] = kept
  }
  const activeBlueprintRunIdByBlueprintId = { ...state.activeBlueprintRunIdByBlueprintId }
  for (const [blueprintId, activeId] of Object.entries(activeBlueprintRunIdByBlueprintId)) {
    if (activeId && ids.has(activeId)) {
      activeBlueprintRunIdByBlueprintId[blueprintId] = null
    }
  }
  return { blueprintRunsByBlueprintId, activeBlueprintRunIdByBlueprintId }
}

export function restoreBlueprintRunIds(
  state: RunListState,
  before: RunListState,
  ids: ReadonlySet<string>
): Pick<OrchestratorStore, 'blueprintRunsByBlueprintId' | 'activeBlueprintRunIdByBlueprintId'> {
  const blueprintRunsByBlueprintId = { ...state.blueprintRunsByBlueprintId }
  for (const [blueprintId, runs] of Object.entries(before.blueprintRunsByBlueprintId)) {
    const removed = runs.filter((run) => ids.has(run.runId))
    if (removed.length === 0) {
      continue
    }
    const current = blueprintRunsByBlueprintId[blueprintId] ?? []
    const seen = new Set(current.map((run) => run.runId))
    blueprintRunsByBlueprintId[blueprintId] = [
      ...current,
      ...removed.filter((run) => !seen.has(run.runId))
    ]
  }
  const activeBlueprintRunIdByBlueprintId = { ...state.activeBlueprintRunIdByBlueprintId }
  for (const [blueprintId, activeId] of Object.entries(before.activeBlueprintRunIdByBlueprintId)) {
    if (
      activeId &&
      ids.has(activeId) &&
      state.activeBlueprintRunIdByBlueprintId[blueprintId] == null
    ) {
      activeBlueprintRunIdByBlueprintId[blueprintId] = activeId
    }
  }
  return { blueprintRunsByBlueprintId, activeBlueprintRunIdByBlueprintId }
}
