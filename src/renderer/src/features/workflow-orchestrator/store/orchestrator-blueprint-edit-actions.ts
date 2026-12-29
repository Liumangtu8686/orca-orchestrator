import type { StoreApi } from 'zustand'
import {
  UNGROUPED_BLUEPRINT_GROUP_ID,
  type BlueprintNode,
  type BlueprintStage,
  type WorkflowBlueprint,
  type WorkflowBlueprintDefinition,
  type WorkflowErrorCode
} from '../../../../../shared/workflow/workflow-types'
import { workflowRpcClient } from '../rpc/workflow-rpc-client'
import {
  createDefaultBlueprintNode,
  createDefaultBlueprintStage,
  createEmptyDraftBlueprint,
  DEFAULT_BLUEPRINT_INPUTS,
  DEFAULT_DRAFT_BLUEPRINT_NAME,
  DRAFT_BLUEPRINT_ID,
  extractBlueprintDefinition,
  pickUniqueBlueprintName,
  removeBlueprintNodeFromStages,
  sanitizeBlueprintStages
} from '../utils/blueprint-distill'
import { createBlueprintAiActions } from './orchestrator-blueprint-ai-actions'
import type {
  BlueprintEmptyStageSlot,
  OrchestratorNotice,
  OrchestratorStore
} from './orchestrator-types'

export type BlueprintEditActionDeps = {
  get: StoreApi<OrchestratorStore>['getState']
  set: StoreApi<OrchestratorStore>['setState']
  makeNotice: (
    tone: OrchestratorNotice['tone'],
    text: string,
    code?: WorkflowErrorCode
  ) => OrchestratorNotice
}

const mutationQueueByBlueprintId = new Map<string, Promise<unknown>>()

export function resetBlueprintActionQueues(): void {
  mutationQueueByBlueprintId.clear()
}

export function enqueueBlueprintMutation<T>(
  blueprintId: string,
  task: () => Promise<T>
): Promise<T> {
  const prev = mutationQueueByBlueprintId.get(blueprintId) ?? Promise.resolve()
  const next = prev.then(task, task)
  mutationQueueByBlueprintId.set(blueprintId, next)
  void next.finally(() => {
    if (mutationQueueByBlueprintId.get(blueprintId) === next) {
      mutationQueueByBlueprintId.delete(blueprintId)
    }
  })
  return next
}

/** Merges persisted stages with transient local empty stage shells for display and editing. */
export function mergeStagesWithEmptySlots(
  stages: readonly BlueprintStage[],
  emptySlots: readonly BlueprintEmptyStageSlot[] | undefined
): BlueprintStage[] {
  if (!emptySlots || emptySlots.length === 0) {
    return [...stages]
  }
  const merged = [...stages]
  for (const slot of [...emptySlots].sort((a, b) => a.index - b.index)) {
    if (!merged.some((s) => s.stageId === slot.stageId)) {
      const clampedIdx = Math.max(0, Math.min(merged.length, slot.index))
      merged.splice(clampedIdx, 0, { stageId: slot.stageId, title: slot.title, nodes: [] })
    }
  }
  return merged
}

function collectEmptyStageSlots(stages: readonly BlueprintStage[]): BlueprintEmptyStageSlot[] {
  const slots: BlueprintEmptyStageSlot[] = []
  stages.forEach((s, idx) => {
    if (s.nodes.length === 0) {
      slots.push({ index: idx, stageId: s.stageId, title: s.title })
    }
  })
  return slots
}

export function createBlueprintEditActions({
  get,
  set,
  makeNotice
}: BlueprintEditActionDeps): Pick<
  OrchestratorStore,
  | 'renameBlueprint'
  | 'moveBlueprintGroup'
  | 'addBlueprintStage'
  | 'addBlueprintNode'
  | 'renameBlueprintStage'
  | 'removeBlueprintNode'
  | 'removeBlueprintEmptyStage'
  | 'draftBlueprintWithAi'
  | 'previewAdjustBlueprintWithAi'
  | 'applyBlueprintAiPreview'
  | 'clearBlueprintAiPreview'
  | 'cancelBlueprintAiPlan'
  | 'updateBlueprintNode'
  | 'updateBlueprintDefinition'
> {
  const persistDefinitionQueued = async (
    blueprintId: string,
    buildNext: (current: WorkflowBlueprint) => {
      definition: WorkflowBlueprintDefinition
      onSuccess?: () => void
    } | null,
    opts: { successNotice?: string } = {}
  ): Promise<boolean> =>
    await enqueueBlueprintMutation(blueprintId, async () => {
      const current = get().blueprints.find((b) => b.blueprintId === blueprintId)
      if (!current) {
        return false
      }
      const built = buildNext(current)
      if (!built) {
        return false
      }
      set({ blueprintAutoSaveStatus: 'saving' })
      const res = await workflowRpcClient.updateBlueprint({
        blueprintId,
        expectedRevision: current.revision,
        definition: built.definition
      })
      if (!res.ok) {
        set({
          blueprintAutoSaveStatus: 'error',
          notice: makeNotice('error', res.message, res.code)
        })
        return false
      }
      const updated = res.data.blueprint
      built.onSuccess?.()
      set((state) => ({
        blueprints: state.blueprints.map((item) =>
          item.blueprintId === blueprintId ? updated : item
        ),
        blueprintAutoSaveStatus: 'saved',
        ...(opts.successNotice ? { notice: makeNotice('success', opts.successNotice) } : {})
      }))
      return true
    })

  const aiActions = createBlueprintAiActions({ get, set, makeNotice, persistDefinitionQueued })

  return {
    ...aiActions,

    renameBlueprint: async (blueprintId, name) => {
      const trimmed = name.trim()
      if (!trimmed) {
        return false
      }
      if (blueprintId === DRAFT_BLUEPRINT_ID) {
        const draft = get().draftBlueprint
        if (!draft) {
          return false
        }
        set({ draftBlueprint: { ...draft, name: trimmed } })
        return true
      }
      return await persistDefinitionQueued(blueprintId, (current) =>
        current.name === trimmed
          ? null
          : { definition: { ...extractBlueprintDefinition(current), name: trimmed } }
      )
    },

    moveBlueprintGroup: async (blueprintId, groupId) => {
      const targetGroupId = groupId || UNGROUPED_BLUEPRINT_GROUP_ID
      if (blueprintId === DRAFT_BLUEPRINT_ID) {
        const draft = get().draftBlueprint
        if (!draft) {
          return false
        }
        set({ draftBlueprint: { ...draft, groupId: targetGroupId } })
        return true
      }
      return await persistDefinitionQueued(blueprintId, (current) =>
        current.groupId === targetGroupId
          ? null
          : { definition: { ...extractBlueprintDefinition(current), groupId: targetGroupId } }
      )
    },

    addBlueprintStage: async (blueprintId, insertIndex) => {
      const clis = get().clis
      if (blueprintId === DRAFT_BLUEPRINT_ID) {
        const draft = get().draftBlueprint ?? createEmptyDraftBlueprint()
        const existingNames = get().blueprints.map((b) => b.name)
        const baseName = draft.name.trim() || DEFAULT_DRAFT_BLUEPRINT_NAME
        const uniqueName = pickUniqueBlueprintName(baseName, existingNames)
        const newStage = createDefaultBlueprintStage(draft.stages, clis, '核心执行')
        const created = await get().createBlueprint({
          groupId: draft.groupId || UNGROUPED_BLUEPRINT_GROUP_ID,
          name: uniqueName,
          description: draft.description,
          sortOrder: draft.sortOrder,
          inputs: draft.inputs.length > 0 ? draft.inputs : DEFAULT_BLUEPRINT_INPUTS,
          stages: [newStage]
        })
        if (created) {
          set({
            selectedBlueprintNodeId: newStage.nodes[0]?.nodeId ?? null,
            blueprintNodeDrawerTab: 'config'
          })
        }
        return Boolean(created)
      }
      let insertedNodeId: string | null = null
      const ok = await persistDefinitionQueued(blueprintId, (current) => {
        const merged = mergeStagesWithEmptySlots(
          current.stages,
          get().blueprintEmptyStagesById[blueprintId]
        )
        const newStage = createDefaultBlueprintStage(merged, clis)
        insertedNodeId = newStage.nodes[0]?.nodeId ?? null
        const targetIdx =
          insertIndex === undefined
            ? merged.length
            : Math.max(0, Math.min(merged.length, insertIndex))
        const nextMerged = [...merged]
        nextMerged.splice(targetIdx, 0, newStage)
        const nextSlots = collectEmptyStageSlots(nextMerged)
        return {
          definition: {
            ...extractBlueprintDefinition(current),
            stages: sanitizeBlueprintStages(
              nextMerged.filter((s) => s.nodes.length > 0),
              new Set(current.inputs.map((i) => i.key))
            )
          },
          onSuccess: () => {
            set((state) => ({
              blueprintEmptyStagesById: {
                ...state.blueprintEmptyStagesById,
                [blueprintId]: nextSlots
              }
            }))
          }
        }
      })
      if (ok && insertedNodeId) {
        set({ selectedBlueprintNodeId: insertedNodeId, blueprintNodeDrawerTab: 'config' })
      }
      return ok
    },

    addBlueprintNode: async (blueprintId, stageId) => {
      if (blueprintId === DRAFT_BLUEPRINT_ID) {
        return await get().addBlueprintStage(blueprintId, 0)
      }
      const clis = get().clis
      let insertedNodeId: string | null = null
      const ok = await persistDefinitionQueued(blueprintId, (current) => {
        const merged = mergeStagesWithEmptySlots(
          current.stages,
          get().blueprintEmptyStagesById[blueprintId]
        )
        if (!merged.some((s) => s.stageId === stageId)) {
          return null
        }
        const newNode = createDefaultBlueprintNode(merged, clis)
        insertedNodeId = newNode.nodeId
        const nextMerged = merged.map((stage) =>
          stage.stageId === stageId ? { ...stage, nodes: [...stage.nodes, newNode] } : stage
        )
        const nextSlots = collectEmptyStageSlots(nextMerged)
        return {
          definition: {
            ...extractBlueprintDefinition(current),
            stages: sanitizeBlueprintStages(
              nextMerged.filter((s) => s.nodes.length > 0),
              new Set(current.inputs.map((i) => i.key))
            )
          },
          onSuccess: () => {
            set((state) => ({
              blueprintEmptyStagesById: {
                ...state.blueprintEmptyStagesById,
                [blueprintId]: nextSlots
              }
            }))
          }
        }
      })
      if (ok && insertedNodeId) {
        set({ selectedBlueprintNodeId: insertedNodeId, blueprintNodeDrawerTab: 'config' })
      }
      return ok
    },

    renameBlueprintStage: async (blueprintId, stageId, title) => {
      const trimmed = title.trim()
      if (!trimmed || blueprintId === DRAFT_BLUEPRINT_ID) {
        return false
      }
      const emptySlots = get().blueprintEmptyStagesById[blueprintId] ?? []
      if (emptySlots.some((slot) => slot.stageId === stageId)) {
        set((state) => ({
          blueprintEmptyStagesById: {
            ...state.blueprintEmptyStagesById,
            [blueprintId]: (state.blueprintEmptyStagesById[blueprintId] ?? []).map((slot) =>
              slot.stageId === stageId ? { ...slot, title: trimmed } : slot
            )
          }
        }))
        return true
      }
      return await persistDefinitionQueued(blueprintId, (current) => {
        const stage = current.stages.find((s) => s.stageId === stageId)
        if (!stage || stage.title === trimmed) {
          return null
        }
        return {
          definition: {
            ...extractBlueprintDefinition(current),
            stages: current.stages.map((s) =>
              s.stageId === stageId ? { ...s, title: trimmed } : s
            )
          }
        }
      })
    },

    removeBlueprintNode: async (blueprintId, stageId, nodeId) => {
      if (blueprintId === DRAFT_BLUEPRINT_ID) {
        set({
          notice: makeNotice(
            'warning',
            '工作模式至少保留 1 个节点；如需删除整个工作模式，请在左侧栏菜单操作。'
          )
        })
        return false
      }
      const bpBefore = get().blueprints.find((b) => b.blueprintId === blueprintId)
      if (!bpBefore) {
        return false
      }
      if (bpBefore.stages.reduce((sum, s) => sum + s.nodes.length, 0) <= 1) {
        set({
          notice: makeNotice(
            'warning',
            '工作模式至少保留 1 个节点；如需删除整个工作模式，请在左侧栏菜单操作。'
          )
        })
        return false
      }
      return await persistDefinitionQueued(blueprintId, (current) => {
        const merged = mergeStagesWithEmptySlots(
          current.stages,
          get().blueprintEmptyStagesById[blueprintId]
        )
        const inputKeys = new Set(current.inputs.map((i) => i.key))
        const { stages: updatedMerged } = removeBlueprintNodeFromStages(
          merged,
          stageId,
          nodeId,
          inputKeys
        )
        const nonEmptyStages = updatedMerged.filter((s) => s.nodes.length > 0)
        if (nonEmptyStages.length === 0) {
          return null
        }
        const nextSlots = collectEmptyStageSlots(updatedMerged)
        return {
          definition: {
            ...extractBlueprintDefinition(current),
            stages: sanitizeBlueprintStages(nonEmptyStages, inputKeys)
          },
          onSuccess: () => {
            set((state) => ({
              blueprintEmptyStagesById: {
                ...state.blueprintEmptyStagesById,
                [blueprintId]: nextSlots
              },
              selectedBlueprintNodeId:
                state.selectedBlueprintNodeId === nodeId ? null : state.selectedBlueprintNodeId
            }))
          }
        }
      })
    },

    removeBlueprintEmptyStage: (blueprintId, stageId) => {
      set((state) => ({
        blueprintEmptyStagesById: {
          ...state.blueprintEmptyStagesById,
          [blueprintId]: (state.blueprintEmptyStagesById[blueprintId] ?? []).filter(
            (slot) => slot.stageId !== stageId
          )
        }
      }))
    },

    updateBlueprintNode: async (blueprintId, node: BlueprintNode) =>
      await enqueueBlueprintMutation(blueprintId, async () => {
        const bp = get().blueprints.find((b) => b.blueprintId === blueprintId)
        if (!bp) {
          return false
        }
        const stageIdx = bp.stages.findIndex((s) => s.nodes.some((n) => n.nodeId === node.nodeId))
        if (stageIdx === -1) {
          return false
        }
        const validUpstreamIds = new Set(
          bp.stages.slice(0, stageIdx).flatMap((s) => s.nodes.map((n) => n.nodeId))
        )
        const sanitizedNode: BlueprintNode =
          node.rejectPolicy && !validUpstreamIds.has(node.rejectPolicy.targetNodeId)
            ? { ...node, rejectPolicy: null }
            : node
        set({ blueprintAutoSaveStatus: 'saving' })
        const res = await workflowRpcClient.updateBlueprint({
          blueprintId,
          expectedRevision: bp.revision,
          node: sanitizedNode
        })
        if (!res.ok) {
          set({
            blueprintAutoSaveStatus: 'error',
            notice: makeNotice('error', res.message, res.code)
          })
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
      }),

    updateBlueprintDefinition: async (blueprintId, definition) =>
      await persistDefinitionQueued(blueprintId, () => ({ definition }))
  }
}
