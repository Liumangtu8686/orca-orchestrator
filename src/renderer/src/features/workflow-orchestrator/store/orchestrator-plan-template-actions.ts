import type { StoreApi } from 'zustand'
import type {
  WorkflowErrorCode,
  WorkflowPlannerModelPref,
  WorkflowTemplateRecord,
  WorkflowTemplateStageSpec,
  WorkspacePolicy
} from '../../../../../shared/workflow/workflow-types'
import { createIdempotencyKey, workflowRpcClient } from '../rpc/workflow-rpc-client'
import { readCliQuotaHints } from '../utils/quota-hints'
import { createDraftNode, summarizeDraftTrackForPlanner } from './orchestrator-draft-helpers'
import { nextDraftDndId } from './orchestrator-stage-dnd'
import type {
  DraftStage,
  OrchestratorNotice,
  OrchestratorStore,
  PaneId
} from './orchestrator-types'

type PlanTemplateActionDeps = {
  get: StoreApi<OrchestratorStore>['getState']
  set: StoreApi<OrchestratorStore>['setState']
  makeNotice: (
    tone: OrchestratorNotice['tone'],
    text: string,
    code?: WorkflowErrorCode
  ) => OrchestratorNotice
}

function adaptStagesForWorkspace(
  templateStages: WorkflowTemplateStageSpec[],
  workspacePolicy: WorkspacePolicy
): DraftStage[] {
  const isGit = workspacePolicy === 'isolated_worktree'
  const out: DraftStage[] = []
  for (let sIdx = 0; sIdx < templateStages.length; sIdx += 1) {
    const rawStage = templateStages[sIdx]
    const prevStage = sIdx > 0 ? out[sIdx - 1] : null
    const nodes = rawStage.nodes.map((n) => {
      const isShell = n.cliId === 'shell'
      const effectivePolicy: WorkspacePolicy = isGit
        ? !isShell && n.workspacePolicy === 'readonly_base'
          ? 'readonly_base'
          : 'isolated_worktree'
        : workspacePolicy
      return createDraftNode(n.cliId, {
        title: n.title,
        model: isShell ? null : n.model,
        effort: isShell ? null : n.effort,
        role: isShell ? 'executor' : n.role,
        prompt: n.prompt,
        workspacePolicy: effectivePolicy,
        approvalPolicy: n.approvalPolicy,
        ...(isShell
          ? {}
          : {
              mcpPolicy:
                n.mcpPolicy ?? (effectivePolicy === 'readonly_base' ? 'disabled' : 'inherit'),
              pinnedSkills: n.pinnedSkills ? [...n.pinnedSkills] : []
            })
      })
    })
    const canInheritPatch =
      isGit &&
      prevStage !== null &&
      prevStage.nodes.length === 1 &&
      prevStage.nodes[0].workspacePolicy !== 'readonly_base' &&
      nodes.every((n) => n.workspacePolicy !== 'readonly_base')
    out.push({
      stageId: nextDraftDndId('stage'),
      edgeTransferMode:
        rawStage.edgeTransferMode === 'inherit_patch' && canInheritPatch
          ? 'inherit_patch'
          : 'summary_diff',
      nodes
    })
  }
  return out
}

const MAX_DRAFT_GOAL_CHARS = 4000

function mergeDraftGoalWithAdjustment(prevGoal: string, adjustment: string): string {
  const base = prevGoal.trim()
  const adj = adjustment.trim().slice(0, 800)
  if (!base) {
    return adj.slice(0, MAX_DRAFT_GOAL_CHARS)
  }
  const suffix = `（调整：${adj}）`
  const maxBaseLen = Math.max(0, MAX_DRAFT_GOAL_CHARS - suffix.length)
  if (base.length <= maxBaseLen) {
    return `${base}${suffix}`
  }
  return `${base.slice(0, Math.max(0, maxBaseLen - 1))}…${suffix}`
}

export function skillsCwdKey(cwd?: string | null): string {
  const trimmed = cwd?.trim()
  return trimmed ? trimmed.toLowerCase() : '__global__'
}

let plannerPrefRequestSeq = 0

export function createPlanTemplateActions({
  get,
  set,
  makeNotice
}: PlanTemplateActionDeps): Pick<
  OrchestratorStore,
  | 'refreshTemplates'
  | 'refreshPlannerModelPref'
  | 'setPlannerModelPref'
  | 'refreshSkills'
  | 'applyTemplateToPane'
  | 'saveCurrentTrackAsTemplate'
  | 'deleteTemplate'
  | 'generatePlanInPane'
  | 'cancelPlanInPane'
> {
  return {
    refreshTemplates: async () => {
      set({ templatesLoading: true })
      try {
        const res = await workflowRpcClient.listTemplates()
        set({ templates: res.templates, templatesLoading: false })
      } catch (err) {
        set({
          templatesLoading: false,
          notice: makeNotice('error', `加载编排模板失败：${String(err)}`)
        })
      }
    },

    refreshPlannerModelPref: async () => {
      try {
        const res = await workflowRpcClient.getPlannerModelPref()
        set({
          plannerModelPref: res.pref,
          plannerModelEffective: res.effective,
          plannerModelFallbackUsed: res.fallbackUsed
        })
      } catch {
        // Non-blocking: UI falls back to live online CLI list
      }
    },

    setPlannerModelPref: async (pref: WorkflowPlannerModelPref) => {
      const seq = ++plannerPrefRequestSeq
      const prevState = get()
      const prevPref = prevState.plannerModelPref
      const prevEffective = prevState.plannerModelEffective
      const prevFallback = prevState.plannerModelFallbackUsed
      set({
        plannerModelPref: pref,
        plannerModelEffective: pref,
        plannerModelFallbackUsed: false
      })
      try {
        const res = await workflowRpcClient.setPlannerModelPref(pref)
        if (seq !== plannerPrefRequestSeq) {
          return res.ok
        }
        if (!res.ok) {
          set({
            plannerModelPref: prevPref,
            plannerModelEffective: prevEffective,
            plannerModelFallbackUsed: prevFallback,
            notice: makeNotice('error', res.message, res.code)
          })
          return false
        }
        set({
          plannerModelPref: res.data.pref,
          plannerModelEffective: res.data.effective,
          plannerModelFallbackUsed: res.data.fallbackUsed
        })
        return true
      } catch (err) {
        if (seq === plannerPrefRequestSeq) {
          set({
            plannerModelPref: prevPref,
            plannerModelEffective: prevEffective,
            plannerModelFallbackUsed: prevFallback,
            notice: makeNotice('error', `保存规划模型失败：${String(err)}`)
          })
        }
        return false
      }
    },

    refreshSkills: async (cwd, forceRefresh = false) => {
      const key = skillsCwdKey(cwd)
      set({ skillsLoading: true })
      try {
        const res = await workflowRpcClient.listSkills({
          cwd: cwd?.trim() || null,
          refresh: forceRefresh
        })
        set((state) => ({
          skillsLoading: false,
          skillsByCwdKey: { ...state.skillsByCwdKey, [key]: res.skills }
        }))
      } catch {
        set({ skillsLoading: false })
      }
    },

    applyTemplateToPane: (paneId, template) => {
      void get().cancelPlanInPane(paneId)
      set((state) => {
        const pane = state.panes[paneId]
        const stages = adaptStagesForWorkspace(template.stages, pane.draft.workspacePolicy)
        return {
          trackExpandedByRunId: pane.runId
            ? { ...state.trackExpandedByRunId, [pane.runId]: true }
            : state.trackExpandedByRunId,
          panes: {
            ...state.panes,
            [paneId]: {
              ...pane,
              draft: {
                ...pane.draft,
                mode: 'dag_workflow',
                orchestrationMode: 'plan',
                title: '',
                draftGoal: '',
                plannedNodeIds: [],
                stages
              }
            }
          },
          notice: makeNotice('info', `已切换模板「${template.name}」`)
        }
      })
    },

    saveCurrentTrackAsTemplate: async (paneId, name, description) => {
      const trimmed = name.trim()
      if (!trimmed) {
        set({ notice: makeNotice('warning', '请输入模板名称。') })
        return false
      }
      const draft = get().panes[paneId].draft
      const nonEmpty = draft.stages.filter((s) => s.nodes.length > 0)
      if (nonEmpty.length === 0) {
        set({ notice: makeNotice('warning', '当前轨道为空，无法保存模板。') })
        return false
      }
      const stages: WorkflowTemplateStageSpec[] = nonEmpty.map((s) => ({
        edgeTransferMode: s.edgeTransferMode,
        nodes: s.nodes.map((n) => ({
          title: n.title,
          cliId: n.cliId,
          model: n.cliId === 'shell' ? null : n.model,
          effort: n.cliId === 'shell' ? null : n.effort,
          role: n.cliId === 'shell' ? 'executor' : n.role,
          prompt: n.prompt,
          workspacePolicy: n.workspacePolicy,
          approvalPolicy: n.approvalPolicy,
          ...(n.cliId === 'shell'
            ? {}
            : {
                mcpPolicy: n.mcpPolicy,
                pinnedSkills:
                  n.pinnedSkills && n.pinnedSkills.length > 0 ? n.pinnedSkills : undefined
              })
        }))
      }))
      const res = await workflowRpcClient.saveTemplate({
        name: trimmed,
        description: description?.trim() || `${nonEmpty.length} 阶段常用模板`,
        mode: 'dag_workflow',
        stages
      })
      if (!res.ok) {
        set({ notice: makeNotice('error', res.message, res.code) })
        return false
      }
      set({ notice: makeNotice('success', `已保存模板「${res.data.template.name}」`) })
      await get().refreshTemplates()
      return true
    },

    deleteTemplate: async (templateId) => {
      const res = await workflowRpcClient.deleteTemplate({ templateId })
      if (!res.ok) {
        set({ notice: makeNotice('error', res.message, res.code) })
        return false
      }
      set({ notice: makeNotice('info', '已删除自定义模板。') })
      await get().refreshTemplates()
      return true
    },

    cancelPlanInPane: async (paneId) => {
      const active = get().planningByPaneId[paneId]
      if (!active) {
        return
      }
      set((state) => ({
        planningByPaneId: { ...state.planningByPaneId, [paneId]: null }
      }))
      await workflowRpcClient.cancelPlan({ requestId: active.requestId }).catch(() => {})
    },

    generatePlanInPane: async (paneId, prompt, opts = {}) => {
      const trimmed = prompt.trim()
      const paneBefore = get().panes[paneId]
      const existingGoal = paneBefore.draft.draftGoal.trim()
      const hasExistingNodes = paneBefore.draft.stages.some((s) => s.nodes.length > 0)
      const effectivePrompt = trimmed || existingGoal
      if (!effectivePrompt) {
        set({ notice: makeNotice('warning', '请先在底部输入任务目标，再让 AI 生成编排草案。') })
        return false
      }
      const existing = get().planningByPaneId[paneId]
      if (existing) {
        await get().cancelPlanInPane(paneId)
      }
      const requestId = createIdempotencyKey('plan')
      set((state) => ({
        planningByPaneId: {
          ...state.planningByPaneId,
          [paneId]: { requestId, startedAt: Date.now() }
        }
      }))

      try {
        const stateSnap = get()
        const pane = stateSnap.panes[paneId]
        const plannerTarget = stateSnap.plannerModelEffective ?? stateSnap.plannerModelPref
        const isIncremental = Boolean(hasExistingNodes && existingGoal && trimmed)
        const currentTrackSummary = isIncremental
          ? summarizeDraftTrackForPlanner(pane.draft.stages)
          : null
        const quotaHints = await readCliQuotaHints()
        if (get().planningByPaneId[paneId]?.requestId !== requestId) {
          return false
        }
        const res = await workflowRpcClient.generatePlan({
          requestId,
          prompt: effectivePrompt,
          workspacePolicy: pane.draft.workspacePolicy,
          repoPath: pane.draft.repoPath || null,
          ...(plannerTarget
            ? {
                preferredCliId: plannerTarget.cliId,
                preferredModel: plannerTarget.model,
                preferredEffort: plannerTarget.effort
              }
            : {}),
          ...(isIncremental
            ? { draftGoal: existingGoal.slice(0, MAX_DRAFT_GOAL_CHARS), currentTrackSummary }
            : {}),
          ...(Object.keys(quotaHints).length > 0 ? { quotaHints } : {}),
          previousRoundSummary: opts.previousRoundSummary ?? null
        })
        if (get().planningByPaneId[paneId]?.requestId !== requestId) {
          return false
        }
        set((state) => ({
          planningByPaneId: { ...state.planningByPaneId, [paneId]: null }
        }))
        if (!res.ok) {
          if (res.code !== 'RUNTIME_RESTART_INTERRUPTED') {
            set({ notice: makeNotice('error', res.message, res.code) })
          }
          return false
        }
        const latestPane = get().panes[paneId]
        const nextStages = adaptStagesForWorkspace(
          res.data.stages,
          latestPane.draft.workspacePolicy
        )
        const expandId = opts.expandRunId ?? latestPane.runId
        const nextDraftGoal = isIncremental
          ? mergeDraftGoalWithAdjustment(existingGoal, trimmed)
          : effectivePrompt.slice(0, MAX_DRAFT_GOAL_CHARS)
        set((state) => ({
          trackExpandedByRunId: expandId
            ? { ...state.trackExpandedByRunId, [expandId]: true }
            : state.trackExpandedByRunId,
          plannerModelEffective: {
            cliId: res.data.plannerCliId,
            model: res.data.plannerModel,
            effort: res.data.plannerEffort
          },
          panes: {
            ...state.panes,
            [paneId]: {
              ...state.panes[paneId],
              draft: {
                ...state.panes[paneId].draft,
                mode: 'dag_workflow',
                orchestrationMode: 'plan',
                title: res.data.title,
                draftGoal: nextDraftGoal,
                plannedNodeIds: nextStages.flatMap((s) => s.nodes.map((n) => n.localId)),
                stages: nextStages
              }
            }
          },
          notice: makeNotice('info', `✦ ${res.data.rationale}`)
        }))
        return true
      } catch (err) {
        if (get().planningByPaneId[paneId]?.requestId === requestId) {
          set((state) => ({
            planningByPaneId: { ...state.planningByPaneId, [paneId]: null },
            notice: makeNotice('error', `生成编排草案失败：${String(err)}`)
          }))
        }
        return false
      }
    }
  }
}
