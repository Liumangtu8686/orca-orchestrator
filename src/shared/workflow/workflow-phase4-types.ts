import type {
  ApprovalPolicy,
  NodeMcpPolicy,
  WorkflowCliId,
  WorkflowEffort,
  WorkflowMode,
  WorkflowNodeRole,
  WorkspacePolicy
} from './workflow-types'

export type TemplateEdgeTransferMode = 'summary_diff' | 'inherit_patch'

export type WorkflowTemplateNodeSpec = {
  title: string
  cliId: WorkflowCliId
  model: string | null
  effort: WorkflowEffort
  role: WorkflowNodeRole
  prompt: string
  workspacePolicy?: WorkspacePolicy
  approvalPolicy: ApprovalPolicy
  mcpPolicy?: NodeMcpPolicy
  pinnedSkills?: string[]
}

export type WorkflowTemplateStageSpec = {
  edgeTransferMode: TemplateEdgeTransferMode
  nodes: WorkflowTemplateNodeSpec[]
}

export type WorkflowTemplateRecord = {
  templateId: string
  name: string
  description: string
  mode: WorkflowMode
  stages: WorkflowTemplateStageSpec[]
  isBuiltin: boolean
  createdAt: string
  updatedAt: string
}

export type WorkflowTemplateListResult = {
  templates: WorkflowTemplateRecord[]
}

export type WorkflowPlannerModelPref = {
  cliId: WorkflowCliId
  model: string | null
  effort: WorkflowEffort
}

export type WorkflowPlannerPrefsResult = {
  pref: WorkflowPlannerModelPref | null
  effective: WorkflowPlannerModelPref | null
  fallbackUsed: boolean
}

export type WorkflowSkillSummary = {
  id: string
  name: string
  bundledName: string | null
  description: string | null
  sourceKind: 'home' | 'repo' | 'bundled' | 'plugin'
  sourceLabel: string
  skillFilePath: string
}

export type WorkflowSkillListResult = {
  skills: WorkflowSkillSummary[]
}

export type WorkflowDraftPlanResult = {
  requestId: string
  plannerCliId: WorkflowCliId
  plannerModel: string | null
  plannerEffort: WorkflowEffort
  title: string
  rationale: string
  stages: WorkflowTemplateStageSpec[]
}
