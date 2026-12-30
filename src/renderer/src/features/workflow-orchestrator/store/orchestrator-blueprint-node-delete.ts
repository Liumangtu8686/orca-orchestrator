import type { StoreApi } from 'zustand'
import type {
  BlueprintStage,
  WorkflowBlueprintDefinition,
  WorkflowErrorCode
} from '../../../../../shared/workflow/workflow-types'
import { workflowRpcClient } from '../rpc/workflow-rpc-client'
import {
  DRAFT_BLUEPRINT_ID,
  extractBlueprintDefinition,
  removeBlueprintNodeFromStages,
  sanitizeBlueprintStages
} from '../utils/blueprint-distill'
import type {
  BlueprintEmptyStageSlot,
  OrchestratorNotice,
  OrchestratorStore
} from './orchestrator-types'

const LAST_NODE_WARNING = '工作模式至少保留 1 个节点；如需删除整个工作模式，请在左侧栏菜单操作。'

type NodeDeleteDeps = {
  get: StoreApi<OrchestratorStore>['getState']
  set: StoreApi<OrchestratorStore>['setState']
  makeNotice: (
    tone: OrchestratorNotice['tone'],
    text: string,
    code?: WorkflowErrorCode
  ) => OrchestratorNotice
  enqueue: <T>(blueprintId: string, task: () => Promise<T>) => Promise<T>
  mergeStages: (
    stages: readonly BlueprintStage[],
    emptySlots: readonly BlueprintEmptyStageSlot[] | undefined
  ) => BlueprintStage[]
  collectSlots: (stages: readonly BlueprintStage[]) => BlueprintEmptyStageSlot[]
}

function replacementNodeId(
  stages: readonly BlueprintStage[],
  removedNodeId: string
): string | null {
  const flat = stages.flatMap((stage) => stage.nodes.map((node) => node.nodeId))
  const index = flat.indexOf(removedNodeId)
  if (index === -1) {
    return flat.find((nodeId) => nodeId !== removedNodeId) ?? null
  }
  return flat[index + 1] ?? flat[index - 1] ?? null
}

function nodeCount(stages: readonly BlueprintStage[]): number {
  return stages.reduce((sum, stage) => sum + stage.nodes.length, 0)
}

export function removeBlueprintNodeNow(
  blueprintId: string,
  stageId: string,
  nodeId: string,
  deps: NodeDeleteDeps
): Promise<boolean> {
  const { get, set, makeNotice } = deps
  if (blueprintId === DRAFT_BLUEPRINT_ID) {
    set({ notice: makeNotice('warning', LAST_NODE_WARNING) })
    return Promise.resolve(false)
  }
  const current = get().blueprints.find((item) => item.blueprintId === blueprintId)
  if (!current) {
    return Promise.resolve(false)
  }
  if (nodeCount(current.stages) <= 1) {
    set({ notice: makeNotice('warning', LAST_NODE_WARNING) })
    return Promise.resolve(false)
  }
  return deps.enqueue(blueprintId, () => commitNodeRemoval(blueprintId, stageId, nodeId, deps))
}

async function commitNodeRemoval(
  blueprintId: string,
  stageId: string,
  nodeId: string,
  deps: NodeDeleteDeps
): Promise<boolean> {
  const { get, set, makeNotice, mergeStages, collectSlots } = deps
  const current = get().blueprints.find((item) => item.blueprintId === blueprintId)
  if (!current) {
    return false
  }
  if (nodeCount(current.stages) <= 1) {
    set({ notice: makeNotice('warning', LAST_NODE_WARNING) })
    return false
  }
  const previousSlots = get().blueprintEmptyStagesById[blueprintId]
  const merged = mergeStages(current.stages, previousSlots)
  const inputKeys = new Set(current.inputs.map((input) => input.key))
  const { stages: updatedMerged } = removeBlueprintNodeFromStages(
    merged,
    stageId,
    nodeId,
    inputKeys
  )
  const nonEmptyStages = updatedMerged.filter((stage) => stage.nodes.length > 0)
  if (nonEmptyStages.length === 0) {
    return false
  }
  const nextSlots = collectSlots(updatedMerged)
  const definition: WorkflowBlueprintDefinition = {
    ...extractBlueprintDefinition(current),
    stages: sanitizeBlueprintStages(nonEmptyStages, inputKeys)
  }
  const previousSelected = get().selectedBlueprintNodeId
  const nextSelected =
    previousSelected === nodeId ? replacementNodeId(merged, nodeId) : previousSelected
  set((state) => ({
    blueprints: state.blueprints.map((item) =>
      item.blueprintId === blueprintId
        ? { ...current, ...definition, updatedAt: new Date().toISOString() }
        : item
    ),
    blueprintEmptyStagesById: {
      ...state.blueprintEmptyStagesById,
      [blueprintId]: nextSlots
    },
    selectedBlueprintNodeId: nextSelected,
    blueprintAutoSaveStatus: 'saving'
  }))
  const rollback = (message: string, code?: WorkflowErrorCode): void => {
    set((state) => {
      const nextEmpty = { ...state.blueprintEmptyStagesById }
      if (previousSlots) {
        nextEmpty[blueprintId] = previousSlots
      } else {
        delete nextEmpty[blueprintId]
      }
      return {
        blueprints: state.blueprints.map((item) =>
          item.blueprintId === blueprintId ? current : item
        ),
        blueprintEmptyStagesById: nextEmpty,
        selectedBlueprintNodeId:
          state.selectedBlueprintNodeId === nextSelected
            ? previousSelected
            : state.selectedBlueprintNodeId,
        blueprintAutoSaveStatus: 'error',
        notice: makeNotice('error', message, code)
      }
    })
  }
  try {
    const res = await workflowRpcClient.updateBlueprint({
      blueprintId,
      expectedRevision: current.revision,
      definition
    })
    if (!res.ok) {
      rollback(res.message, res.code)
      return false
    }
    const updated = res.data.blueprint
    set((state) => ({
      blueprints: state.blueprints.map((item) =>
        item.blueprintId === blueprintId ? updated : item
      ),
      blueprintAutoSaveStatus: 'saved'
    }))
    return true
  } catch (err) {
    rollback(err instanceof Error ? err.message : '删除节点失败')
    return false
  }
}
