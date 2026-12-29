import type { StoreApi } from 'zustand'
import {
  UNGROUPED_BLUEPRINT_GROUP_ID,
  type WorkflowBlueprint,
  type WorkflowBlueprintDefinition,
  type WorkflowDraftPlanResult,
  type WorkflowErrorCode
} from '../../../../../shared/workflow/workflow-types'
import { createIdempotencyKey, workflowRpcClient } from '../rpc/workflow-rpc-client'
import {
  convertPlannedStagesToBlueprintStages,
  deriveConciseBlueprintTitle,
  summarizeBlueprintForPlanner
} from '../utils/blueprint-ai-planner'
import {
  DEFAULT_BLUEPRINT_INPUTS,
  DRAFT_BLUEPRINT_ID,
  extractBlueprintDefinition,
  isDefaultDraftBlueprintName,
  pickUniqueBlueprintName,
  sanitizeBlueprintStages
} from '../utils/blueprint-distill'
import { readCliQuotaHints } from '../utils/quota-hints'
import type { OrchestratorNotice, OrchestratorStore } from './orchestrator-types'

type BlueprintAiActionDeps = {
  get: StoreApi<OrchestratorStore>['getState']
  set: StoreApi<OrchestratorStore>['setState']
  makeNotice: (
    tone: OrchestratorNotice['tone'],
    text: string,
    code?: WorkflowErrorCode
  ) => OrchestratorNotice
  persistDefinitionQueued: (
    blueprintId: string,
    buildNext: (current: WorkflowBlueprint) => {
      definition: WorkflowBlueprintDefinition
      onSuccess?: () => void
    } | null,
    opts?: { successNotice?: string }
  ) => Promise<boolean>
}

export function createBlueprintAiActions({
  get,
  set,
  makeNotice,
  persistDefinitionQueued
}: BlueprintAiActionDeps): Pick<
  OrchestratorStore,
  | 'draftBlueprintWithAi'
  | 'previewAdjustBlueprintWithAi'
  | 'applyBlueprintAiPreview'
  | 'clearBlueprintAiPreview'
  | 'cancelBlueprintAiPlan'
> {
  const runPlannerRequest = async (opts: {
    blueprintId: string
    kind: 'draft' | 'adjust'
    prompt: string
    draftGoal?: string
    currentTrackSummary?: string
    errorPrefix: string
  }): Promise<WorkflowDraftPlanResult | null> => {
    if (get().blueprintAiPlanning) {
      await get().cancelBlueprintAiPlan()
    }
    const requestId = createIdempotencyKey(opts.kind === 'draft' ? 'bpplan' : 'bpadj')
    set({
      blueprintAiPlanning: { blueprintId: opts.blueprintId, requestId, kind: opts.kind },
      blueprintAiPreview: null
    })
    try {
      const snap = get()
      const plannerTarget = snap.plannerModelEffective ?? snap.plannerModelPref
      const quotaHints = await readCliQuotaHints()
      if (get().blueprintAiPlanning?.requestId !== requestId) {
        return null
      }
      const res = await workflowRpcClient.generatePlan({
        requestId,
        prompt: opts.prompt,
        workspacePolicy: snap.blueprintWorkspaceBinding.workspacePolicy,
        repoPath: snap.blueprintWorkspaceBinding.repoPath || null,
        ...(opts.draftGoal ? { draftGoal: opts.draftGoal } : {}),
        ...(opts.currentTrackSummary ? { currentTrackSummary: opts.currentTrackSummary } : {}),
        ...(plannerTarget
          ? {
              preferredCliId: plannerTarget.cliId,
              preferredModel: plannerTarget.model,
              preferredEffort: plannerTarget.effort
            }
          : {}),
        ...(Object.keys(quotaHints).length > 0 ? { quotaHints } : {})
      })
      if (get().blueprintAiPlanning?.requestId !== requestId) {
        return null
      }
      set({ blueprintAiPlanning: null })
      if (!res.ok) {
        if (res.code !== 'RUNTIME_RESTART_INTERRUPTED') {
          set({ notice: makeNotice('error', res.message, res.code) })
        }
        return null
      }
      set({
        plannerModelEffective: {
          cliId: res.data.plannerCliId,
          model: res.data.plannerModel,
          effort: res.data.plannerEffort
        }
      })
      return res.data
    } catch (err) {
      if (get().blueprintAiPlanning?.requestId === requestId) {
        set({
          blueprintAiPlanning: null,
          notice: makeNotice('error', `${opts.errorPrefix}：${String(err)}`)
        })
      }
      return null
    }
  }

  return {
    cancelBlueprintAiPlan: async () => {
      const active = get().blueprintAiPlanning
      if (!active) {
        return
      }
      set({ blueprintAiPlanning: null })
      await workflowRpcClient.cancelPlan({ requestId: active.requestId }).catch(() => {})
    },

    clearBlueprintAiPreview: () => set({ blueprintAiPreview: null }),

    draftBlueprintWithAi: async (instruction) => {
      const trimmed = instruction.trim()
      if (!trimmed) {
        set({ notice: makeNotice('warning', '请先描述你想搭建的工作流目标。') })
        return false
      }
      const plan = await runPlannerRequest({
        blueprintId: DRAFT_BLUEPRINT_ID,
        kind: 'draft',
        prompt: trimmed,
        errorPrefix: 'AI 起草流程失败'
      })
      if (!plan) {
        return false
      }
      const latestState = get()
      if (!latestState.draftBlueprint || latestState.selectedBlueprintId !== DRAFT_BLUEPRINT_ID) {
        return false
      }
      const draft = latestState.draftBlueprint
      const inputs = draft.inputs.length > 0 ? draft.inputs : DEFAULT_BLUEPRINT_INPUTS
      const stages = convertPlannedStagesToBlueprintStages(
        plan.stages,
        new Set(inputs.map((i) => i.key)),
        latestState.clis
      )
      if (stages.length === 0) {
        set({ notice: makeNotice('error', 'AI 未能生成有效阶段，请调整描述后重试。') })
        return false
      }
      const existingNames = latestState.blueprints.map((b) => b.name)
      const rawTitle = isDefaultDraftBlueprintName(draft.name)
        ? deriveConciseBlueprintTitle(plan.title, trimmed)
        : draft.name.trim()
      const autoTitle = pickUniqueBlueprintName(rawTitle, existingNames)
      const created = await get().createBlueprint({
        groupId: draft.groupId || UNGROUPED_BLUEPRINT_GROUP_ID,
        name: autoTitle,
        description: plan.rationale || trimmed.slice(0, 200),
        sortOrder: draft.sortOrder,
        inputs,
        stages
      })
      if (created) {
        set({
          notice: makeNotice('success', `已生成工作流「${created.name}」，可继续点击节点微调`)
        })
      }
      return Boolean(created)
    },

    previewAdjustBlueprintWithAi: async (blueprintId, instruction) => {
      const trimmed = instruction.trim()
      if (!trimmed) {
        set({ notice: makeNotice('warning', '请先输入想对当前流程做的调整意见。') })
        return false
      }
      const targetBp =
        blueprintId === DRAFT_BLUEPRINT_ID
          ? get().draftBlueprint
          : (get().blueprints.find((b) => b.blueprintId === blueprintId) ?? null)
      if (!targetBp || targetBp.stages.length === 0) {
        return await get().draftBlueprintWithAi(trimmed)
      }
      const plan = await runPlannerRequest({
        blueprintId,
        kind: 'adjust',
        prompt: trimmed,
        draftGoal: targetBp.description.trim() || targetBp.name,
        currentTrackSummary: summarizeBlueprintForPlanner(targetBp),
        errorPrefix: 'AI 调整流程失败'
      })
      if (!plan) {
        return false
      }
      const stages = convertPlannedStagesToBlueprintStages(
        plan.stages,
        new Set(targetBp.inputs.map((i) => i.key)),
        get().clis
      )
      if (stages.length === 0) {
        set({ notice: makeNotice('error', 'AI 未能生成有效的调整草案，请重试。') })
        return false
      }
      set({
        blueprintAiPreview: {
          blueprintId,
          instruction: trimmed,
          title: deriveConciseBlueprintTitle(plan.title, targetBp.name),
          rationale: plan.rationale || '已按意见生成流程调整草案',
          stages
        }
      })
      return true
    },

    applyBlueprintAiPreview: async () => {
      const preview = get().blueprintAiPreview
      if (!preview) {
        return false
      }
      const ok = await persistDefinitionQueued(
        preview.blueprintId,
        (current) => ({
          definition: {
            ...extractBlueprintDefinition(current),
            stages: sanitizeBlueprintStages(
              preview.stages,
              new Set(current.inputs.map((i) => i.key))
            )
          },
          onSuccess: () => {
            set((state) => ({
              blueprintAiPreview: null,
              selectedBlueprintNodeId: null,
              blueprintEmptyStagesById: {
                ...state.blueprintEmptyStagesById,
                [preview.blueprintId]: []
              }
            }))
          }
        }),
        { successNotice: '已将 AI 调整草案应用到画布，可继续人工微调' }
      )
      return ok
    }
  }
}
