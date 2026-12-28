import { z } from 'zod'
import type {
  AutonomousAllowedProfile,
  CliRadarEntry,
  NodeMcpPolicy,
  NodeRoutingReceipt,
  WorkflowCliId,
  WorkflowEffort,
  WorkflowNodeRole,
  WorkspacePolicy
} from '../../../../shared/workflow/workflow-types'
import { extractBalancedJsonObject } from '../engine/workflow-planner-prompt'
import {
  guardAutonomousTaskRouting,
  type RoutingGuardCoordinatorProfile
} from './autonomous-routing-guard'

const RawTaskSchema = z.object({
  title: z.string().trim().min(1).max(120),
  cliId: z.string().max(64).nullable().optional(),
  model: z.string().max(120).nullable().optional(),
  effort: z.string().max(32).nullable().optional(),
  role: z.enum(['executor', 'reviewer', 'aggregator']).optional(),
  prompt: z.string().trim().min(1).max(16_384),
  workspacePolicy: z
    .enum(['isolated_worktree', 'readonly_base', 'ephemeral_dir', 'none'])
    .optional(),
  mcpPolicy: z.enum(['inherit', 'disabled']).optional(),
  inheritPatch: z.boolean().optional(),
  replacesNodeId: z.string().max(64).nullable().optional()
})

const DispatchActionSchema = z.object({
  action: z.literal('dispatch'),
  stepTitle: z.string().trim().min(1).max(120).optional(),
  rationale: z.string().max(400).optional(),
  tasks: z.array(RawTaskSchema).min(1).max(3)
})

const AskUserActionSchema = z.object({
  action: z.literal('ask_user'),
  title: z.string().trim().max(120).optional(),
  question: z.string().trim().min(1).max(2000),
  options: z.array(z.string().trim().min(1).max(200)).min(2).max(4),
  recommendedIndex: z.number().int().min(0).max(3).optional(),
  rationale: z.string().max(400).optional()
})

const FinishActionSchema = z.object({
  action: z.literal('finish'),
  summary: z.string().trim().min(1).max(8000),
  rationale: z.string().max(400).optional()
})

const FailActionSchema = z.object({
  action: z.literal('fail'),
  reason: z.string().trim().min(1).max(2000),
  rationale: z.string().max(400).optional()
})

const CoordinatorDecisionSchema = z.discriminatedUnion('action', [
  DispatchActionSchema,
  AskUserActionSchema,
  FinishActionSchema,
  FailActionSchema
])

export type SanitizedAutonomousTask = {
  title: string
  cliId: WorkflowCliId
  model: string | null
  effort: WorkflowEffort
  role: WorkflowNodeRole
  prompt: string
  workspacePolicy: WorkspacePolicy
  mcpPolicy?: NodeMcpPolicy
  inheritPatch: boolean
  replacesNodeId: string | null
  routingReceipt: NodeRoutingReceipt
}

export type SanitizedCoordinatorDecision =
  | {
      action: 'dispatch'
      stepTitle: string
      rationale: string
      tasks: SanitizedAutonomousTask[]
    }
  | {
      action: 'ask_user'
      title: string
      question: string
      options: string[]
      recommendedIndex: number
      rationale: string
    }
  | {
      action: 'finish'
      summary: string
      rationale: string
    }
  | {
      action: 'fail'
      reason: string
      rationale: string
    }

export type DecisionSanitizeContext = {
  workspacePolicy: WorkspacePolicy
  onlineClis: readonly CliRadarEntry[]
  allClis?: readonly CliRadarEntry[]
  hasWritableUpstream: boolean
  coordinator: RoutingGuardCoordinatorProfile
  userGoal: string
  allowedProfiles?: readonly AutonomousAllowedProfile[]
}

/** Strips system-injected rules/round prefixes so distilled templates keep clean prompts. */
export function stripInjectedPromptPrefixes(raw: string): string {
  let text = raw.trim()
  text = text.replace(/^\[项目规则与技能指引\][\s\S]*?\n\n(?=\S)/, '')
  text = text.replace(/\n\n\[上一轮（第 \d+ 轮）最终结论参考\][\s\S]*$/, '')
  return text.trim()
}

function sanitizeTask(
  raw: z.infer<typeof RawTaskSchema>,
  ctx: DecisionSanitizeContext
): SanitizedAutonomousTask {
  const isGit = ctx.workspacePolicy === 'isolated_worktree'
  const guarded = guardAutonomousTaskRouting({
    requestedCliId: raw.cliId ?? null,
    requestedModel: raw.model ?? null,
    requestedEffort: raw.effort ?? null,
    coordinator: ctx.coordinator,
    userGoal: ctx.userGoal,
    onlineClis: ctx.onlineClis,
    allClis: ctx.allClis,
    allowedProfiles: ctx.allowedProfiles
  })

  if (guarded.cliId === 'shell') {
    const shellPolicy: WorkspacePolicy = isGit ? 'isolated_worktree' : ctx.workspacePolicy
    return {
      title: raw.title.slice(0, 80) || '命令校验',
      cliId: 'shell',
      model: null,
      effort: null,
      role: 'executor',
      prompt: raw.prompt.trim(),
      workspacePolicy: shellPolicy,
      inheritPatch: Boolean(isGit && ctx.hasWritableUpstream && raw.inheritPatch !== false),
      replacesNodeId: raw.replacesNodeId?.trim() || null,
      routingReceipt: guarded.receipt
    }
  }

  const role: WorkflowNodeRole = raw.role ?? 'executor'
  const workspacePolicy: WorkspacePolicy = isGit
    ? raw.workspacePolicy === 'readonly_base'
      ? 'readonly_base'
      : 'isolated_worktree'
    : ctx.workspacePolicy
  const mcpPolicy: NodeMcpPolicy =
    raw.mcpPolicy ?? (workspacePolicy === 'readonly_base' ? 'disabled' : 'inherit')

  return {
    title: raw.title.slice(0, 80) || guarded.cliId,
    cliId: guarded.cliId,
    model: guarded.model,
    effort: guarded.effort,
    role,
    prompt: raw.prompt.trim(),
    workspacePolicy,
    mcpPolicy,
    inheritPatch: Boolean(
      isGit &&
      ctx.hasWritableUpstream &&
      workspacePolicy === 'isolated_worktree' &&
      raw.inheritPatch !== false
    ),
    replacesNodeId: raw.replacesNodeId?.trim() || null,
    routingReceipt: guarded.receipt
  }
}

export function parseAndSanitizeCoordinatorDecision(
  rawText: string,
  ctx: DecisionSanitizeContext
): { ok: true; decision: SanitizedCoordinatorDecision } | { ok: false; error: string } {
  const jsonText = extractBalancedJsonObject(rawText)
  if (!jsonText) {
    return { ok: false, error: '主控模型未返回合法 JSON 决策。' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch (err) {
    return { ok: false, error: `主控决策 JSON 解析失败：${String(err)}` }
  }
  const checked = CoordinatorDecisionSchema.safeParse(parsed)
  if (!checked.success) {
    return {
      ok: false,
      error: `主控决策结构不合法：${checked.error.issues[0]?.message ?? 'invalid'}`
    }
  }

  const data = checked.data
  if (data.action === 'ask_user') {
    const recIdx =
      typeof data.recommendedIndex === 'number' && data.recommendedIndex < data.options.length
        ? data.recommendedIndex
        : 0
    return {
      ok: true,
      decision: {
        action: 'ask_user',
        title: data.title?.trim() || '需要你确认一个细节',
        question: data.question.trim(),
        options: data.options.map((o) => o.trim()),
        recommendedIndex: recIdx,
        rationale: data.rationale?.trim() ?? ''
      }
    }
  }

  if (data.action === 'finish') {
    return {
      ok: true,
      decision: {
        action: 'finish',
        summary: data.summary.trim(),
        rationale: data.rationale?.trim() ?? ''
      }
    }
  }

  if (data.action === 'fail') {
    return {
      ok: true,
      decision: {
        action: 'fail',
        reason: data.reason.trim(),
        rationale: data.rationale?.trim() ?? ''
      }
    }
  }

  if (ctx.onlineClis.length === 0) {
    return { ok: false, error: '当前没有可用的在线 AI CLI 执行子任务。' }
  }

  const tasks = data.tasks.map((t) => sanitizeTask(t, ctx))
  const defaultTitle = tasks.length > 1 ? `派发 ${tasks.length} 项并行任务` : tasks[0].title
  return {
    ok: true,
    decision: {
      action: 'dispatch',
      stepTitle: data.stepTitle?.trim() || defaultTitle,
      rationale: data.rationale?.trim() ?? '',
      tasks
    }
  }
}
