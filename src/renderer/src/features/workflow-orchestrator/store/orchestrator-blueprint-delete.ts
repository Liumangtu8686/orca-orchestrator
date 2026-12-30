import type { StoreApi } from 'zustand'
import {
  UNGROUPED_BLUEPRINT_GROUP_ID,
  type WorkflowBlueprint,
  type WorkflowErrorCode
} from '../../../../../shared/workflow/workflow-types'
import { workflowRpcClient } from '../rpc/workflow-rpc-client'
import { DRAFT_BLUEPRINT_ID } from '../utils/blueprint-distill'
import { holdBlueprintDelete, releaseBlueprintDelete } from './orchestrator-optimistic-deletes'
import type { OrchestratorNotice, OrchestratorStore } from './orchestrator-types'

type DeleteDeps = {
  get: StoreApi<OrchestratorStore>['getState']
  set: StoreApi<OrchestratorStore>['setState']
  makeNotice: (
    tone: OrchestratorNotice['tone'],
    text: string,
    code?: WorkflowErrorCode
  ) => OrchestratorNotice
  syncStreams: () => void
}

function orderedBlueprintIds(
  blueprints: readonly { blueprintId: string; groupId: string }[],
  groups: readonly { groupId: string }[]
): string[] {
  const groupIds = new Set(groups.map((group) => group.groupId))
  const ungrouped: string[] = []
  const byGroup = new Map<string, string[]>()
  for (const blueprint of blueprints) {
    if (blueprint.groupId === UNGROUPED_BLUEPRINT_GROUP_ID || !groupIds.has(blueprint.groupId)) {
      ungrouped.push(blueprint.blueprintId)
    } else {
      const list = byGroup.get(blueprint.groupId) ?? []
      list.push(blueprint.blueprintId)
      byGroup.set(blueprint.groupId, list)
    }
  }
  const ordered = [...ungrouped]
  for (const group of groups) {
    ordered.push(...(byGroup.get(group.groupId) ?? []))
  }
  return ordered
}

/** Next sidebar row after a removal: the following item, otherwise the previous one, otherwise the draft. */
function replacementBlueprintId(
  blueprints: readonly { blueprintId: string; groupId: string }[],
  groups: readonly { groupId: string }[],
  removedId: string,
  draftPresent: boolean
): string | null {
  const ordered = orderedBlueprintIds(blueprints, groups)
  const index = ordered.indexOf(removedId)
  const neighbor = index === -1 ? null : (ordered[index + 1] ?? ordered[index - 1] ?? null)
  if (neighbor) {
    return neighbor
  }
  return draftPresent ? DRAFT_BLUEPRINT_ID : null
}

function insertAt<T>(
  items: readonly T[],
  item: T,
  index: number,
  same: (entry: T) => boolean
): T[] {
  const next = items.filter((entry) => !same(entry))
  const at = Math.max(0, Math.min(next.length, index))
  next.splice(at, 0, item)
  return next
}

export async function deleteBlueprintGroupNow(
  groupId: string,
  deps: Pick<DeleteDeps, 'get' | 'set' | 'makeNotice'>
): Promise<boolean> {
  const { get, set, makeNotice } = deps
  const before = get()
  const index = before.blueprintGroups.findIndex((group) => group.groupId === groupId)
  const removed = index === -1 ? null : before.blueprintGroups[index]
  if (removed) {
    set({
      blueprintGroups: before.blueprintGroups.filter((group) => group.groupId !== groupId)
    })
  }
  const restore = (message: string, code?: WorkflowErrorCode): void => {
    if (!removed) {
      set({ notice: makeNotice('error', message, code) })
      return
    }
    set((state) => ({
      blueprintGroups: insertAt(
        state.blueprintGroups,
        removed,
        index,
        (group) => group.groupId === removed.groupId
      ),
      notice: makeNotice('error', message, code)
    }))
  }
  try {
    const res = await workflowRpcClient.deleteBlueprintGroup({ groupId })
    if (!res.ok) {
      restore(res.message, res.code)
      return false
    }
  } catch (err) {
    restore(err instanceof Error ? err.message : '删除分组失败')
    return false
  }
  set({ notice: makeNotice('success', '已删除分组') })
  return true
}

export async function deleteBlueprintNow(blueprintId: string, deps: DeleteDeps): Promise<boolean> {
  const { get, set, makeNotice, syncStreams } = deps
  if (blueprintId === DRAFT_BLUEPRINT_ID) {
    get().discardEmptyBlueprintDraft()
    return true
  }
  const before = get()
  const index = before.blueprints.findIndex((item) => item.blueprintId === blueprintId)
  const removed = index === -1 ? null : before.blueprints[index]
  if (!removed) {
    return await deleteMissingBlueprint(blueprintId, deps)
  }
  const selectingRemoved = before.selectedBlueprintId === blueprintId
  const replacementId = selectingRemoved
    ? replacementBlueprintId(
        before.blueprints,
        before.blueprintGroups,
        blueprintId,
        Boolean(before.draftBlueprint)
      )
    : before.selectedBlueprintId
  const dropEmptyDraft = Boolean(
    selectingRemoved &&
    before.draftBlueprint &&
    before.draftBlueprint.stages.length === 0 &&
    replacementId &&
    replacementId !== DRAFT_BLUEPRINT_ID
  )
  holdBlueprintDelete(blueprintId)
  applyBlueprintRemoval(set, blueprintId, replacementId, selectingRemoved, dropEmptyDraft)
  if (
    selectingRemoved &&
    before.blueprintAiPlanning &&
    before.blueprintAiPlanning.blueprintId !== replacementId
  ) {
    void get().cancelBlueprintAiPlan()
  }
  if (selectingRemoved && replacementId && replacementId !== DRAFT_BLUEPRINT_ID) {
    void get().loadBlueprintRuns(replacementId)
  }
  syncStreams()

  const restore = (message: string, code?: WorkflowErrorCode): void => {
    releaseBlueprintDelete(blueprintId)
    restoreRemovedBlueprint(set, {
      before,
      removed,
      index,
      blueprintId,
      selectingRemoved,
      replacementId,
      dropEmptyDraft,
      notice: makeNotice('error', message, code)
    })
  }

  try {
    const res = await workflowRpcClient.deleteBlueprint({ blueprintId })
    if (!res.ok) {
      restore(res.message, res.code)
      return false
    }
  } catch (err) {
    restore(err instanceof Error ? err.message : '删除工作模式失败')
    return false
  }
  set((state) => ({
    builtinExamplesRemoved: state.builtinExamplesRemoved || removed.isBuiltin,
    notice: makeNotice('success', '已删除工作模式')
  }))
  return true
}

async function deleteMissingBlueprint(blueprintId: string, deps: DeleteDeps): Promise<boolean> {
  const { set, makeNotice } = deps
  try {
    const missing = await workflowRpcClient.deleteBlueprint({ blueprintId })
    if (!missing.ok) {
      set({ notice: makeNotice('error', missing.message, missing.code) })
      return false
    }
  } catch (err) {
    set({
      notice: makeNotice('error', err instanceof Error ? err.message : '删除工作模式失败')
    })
    return false
  }
  return true
}

function applyBlueprintRemoval(
  set: DeleteDeps['set'],
  blueprintId: string,
  replacementId: string | null,
  selectingRemoved: boolean,
  dropEmptyDraft: boolean
): void {
  set((state) => {
    const nextEmpty = { ...state.blueprintEmptyStagesById }
    delete nextEmpty[blueprintId]
    const nextActive = { ...state.activeBlueprintRunIdByBlueprintId }
    delete nextActive[blueprintId]
    const nextRuns = { ...state.blueprintRunsByBlueprintId }
    delete nextRuns[blueprintId]
    if (replacementId && replacementId !== DRAFT_BLUEPRINT_ID && selectingRemoved) {
      nextActive[replacementId] = null
    }
    return {
      blueprints: state.blueprints.filter((item) => item.blueprintId !== blueprintId),
      draftBlueprint: dropEmptyDraft ? null : state.draftBlueprint,
      blueprintEmptyStagesById: nextEmpty,
      activeBlueprintRunIdByBlueprintId: nextActive,
      blueprintRunsByBlueprintId: nextRuns,
      ...(selectingRemoved
        ? {
            selectedBlueprintId: replacementId,
            selectedBlueprintNodeId: null,
            blueprintRunHistoryOpen: false,
            blueprintAiPreview:
              state.blueprintAiPreview?.blueprintId === blueprintId
                ? null
                : state.blueprintAiPreview,
            blueprintAutoSaveStatus: 'idle' as const
          }
        : {})
    }
  })
}

function restoreRemovedBlueprint(
  set: DeleteDeps['set'],
  args: {
    before: OrchestratorStore
    removed: WorkflowBlueprint
    index: number
    blueprintId: string
    selectingRemoved: boolean
    replacementId: string | null
    dropEmptyDraft: boolean
    notice: OrchestratorNotice
  }
): void {
  const {
    before,
    removed,
    index,
    blueprintId,
    selectingRemoved,
    replacementId,
    dropEmptyDraft,
    notice
  } = args
  set((state) => {
    const selectionUntouched = !selectingRemoved || state.selectedBlueprintId === replacementId
    const nextEmpty = { ...state.blueprintEmptyStagesById }
    const previousSlots = before.blueprintEmptyStagesById[blueprintId]
    if (previousSlots) {
      nextEmpty[blueprintId] = previousSlots
    }
    const nextActive = { ...state.activeBlueprintRunIdByBlueprintId }
    if (blueprintId in before.activeBlueprintRunIdByBlueprintId) {
      nextActive[blueprintId] = before.activeBlueprintRunIdByBlueprintId[blueprintId] ?? null
    }
    if (selectingRemoved && replacementId && replacementId !== DRAFT_BLUEPRINT_ID) {
      nextActive[replacementId] = before.activeBlueprintRunIdByBlueprintId[replacementId] ?? null
    }
    const nextRuns = { ...state.blueprintRunsByBlueprintId }
    const previousRuns = before.blueprintRunsByBlueprintId[blueprintId]
    if (previousRuns) {
      nextRuns[blueprintId] = previousRuns
    }
    return {
      blueprints: insertAt(
        state.blueprints,
        removed,
        index,
        (item) => item.blueprintId === removed.blueprintId
      ),
      draftBlueprint:
        dropEmptyDraft && state.draftBlueprint === null
          ? before.draftBlueprint
          : state.draftBlueprint,
      blueprintEmptyStagesById: nextEmpty,
      activeBlueprintRunIdByBlueprintId: nextActive,
      blueprintRunsByBlueprintId: nextRuns,
      ...(selectionUntouched
        ? {
            selectedBlueprintId: before.selectedBlueprintId,
            selectedBlueprintNodeId: before.selectedBlueprintNodeId,
            blueprintRunHistoryOpen: before.blueprintRunHistoryOpen,
            blueprintAiPreview: before.blueprintAiPreview
          }
        : {}),
      notice
    }
  })
}
