import { z } from 'zod'
import type { AutonomousOptionIntent } from '../../../../shared/workflow/workflow-phase5b-types'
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
  optionIntents: z.array(z.enum(['continue', 'pause', 'cancel'])).optional(),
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
      optionIntents: AutonomousOptionIntent[]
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

const NEGATED_STOP_RE = /(?:不要|别|勿|不可)(?:暂停|结束|取消|终止|放弃)/
const PAUSE_OPTION_RE =
  /^(?:先暂停|继续暂停|暂停(?:当前)?(?:推进|任务)?|稍后再试|暂不继续|暂时挂起|pause\b)/i
const CANCEL_OPTION_RE =
  /^(?:基于当前成果直接结束|结束本轮|不再继续|取消(?:当前)?(?:推进|任务)?|终止(?:当前)?(?:推进|任务)?|直接结束|放弃|cancel\b|abort\b)/i

/** Infers option intent from a chosen option. Free-text pause/cancel is resolved separately. */
export function inferAutonomousOptionIntent(
  selectedOption: string | null | undefined,
  explicitIntent?: AutonomousOptionIntent | null
): AutonomousOptionIntent {
  if (explicitIntent === 'pause' || explicitIntent === 'cancel' || explicitIntent === 'continue') {
    return explicitIntent
  }
  const text = selectedOption?.trim() ?? ''
  if (!text || NEGATED_STOP_RE.test(text)) {
    return 'continue'
  }
  if (PAUSE_OPTION_RE.test(text)) {
    return 'pause'
  }
  if (CANCEL_OPTION_RE.test(text)) {
    return 'cancel'
  }
  return 'continue'
}

export type ResolvedAutonomousReply = {
  intent: AutonomousOptionIntent
  summaryOption: string | null
  freeText: string | null
}

/**
 * Explicit pause/cancel wins (the 先暂停 button or a chosen stop option).
 * Otherwise free text is the whole instruction: a pause/cancel phrase suspends with 0 tokens,
 * and any other text continues without gluing on a default option.
 * A free-text supplement is concatenated only when the caller also sends a chosen option.
 */
export function resolveAutonomousReply(args: {
  selectedOption: string | null
  freeText: string | null
  optionIntent?: AutonomousOptionIntent | null
}): ResolvedAutonomousReply {
  const selectedOption = args.selectedOption?.trim() || null
  const freeText = args.freeText?.trim() || null
  const explicit = args.optionIntent ?? null
  if (explicit === 'pause' || explicit === 'cancel') {
    return { intent: explicit, summaryOption: selectedOption, freeText }
  }
  if (freeText && !NEGATED_STOP_RE.test(freeText)) {
    if (PAUSE_OPTION_RE.test(freeText)) {
      return { intent: 'pause', summaryOption: null, freeText }
    }
    if (CANCEL_OPTION_RE.test(freeText)) {
      return { intent: 'cancel', summaryOption: null, freeText }
    }
  }
  if (!freeText && selectedOption && !NEGATED_STOP_RE.test(selectedOption)) {
    const bare = inferAutonomousOptionIntent(selectedOption, null)
    if (bare === 'pause' || bare === 'cancel') {
      return { intent: bare, summaryOption: selectedOption, freeText: null }
    }
  }
  if (freeText && !selectedOption) {
    return { intent: 'continue', summaryOption: null, freeText }
  }
  return {
    intent: inferAutonomousOptionIntent(selectedOption, explicit),
    summaryOption: selectedOption,
    freeText
  }
}

/** Strips system-injected rules/round prefixes so distilled templates keep clean prompts. */
export function stripInjectedPromptPrefixes(raw: string): string {
  let text = raw.trim()
  text = text.replace(/^\[项目规则与技能指引\][\s\S]*?\n\n(?=\S)/, '')
  text = text.replace(/\n\n\[上一轮（第 \d+ 轮）最终结论参考\][\s\S]*$/, '')
  return text.trim()
}

/** Grok and no-project tasks stay on `none`, so we never send isolated_worktree or extra dirs. */
export function resolveTaskWorkspacePolicy(
  cliId: string,
  ctxPolicy: WorkspacePolicy,
  requested: WorkspacePolicy | null | undefined
): WorkspacePolicy {
  if (cliId === 'grok' || ctxPolicy === 'none') {
    return 'none'
  }
  if (ctxPolicy === 'isolated_worktree') {
    return requested === 'readonly_base' ? 'readonly_base' : 'isolated_worktree'
  }
  return ctxPolicy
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
  const workspacePolicy = resolveTaskWorkspacePolicy(
    guarded.cliId,
    ctx.workspacePolicy,
    raw.workspacePolicy
  )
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
    const normalizedOptions = data.options.map((o) => o.trim())
    const normalizedIntents: AutonomousOptionIntent[] = normalizedOptions.map((opt, idx) =>
      inferAutonomousOptionIntent(opt, data.optionIntents?.[idx] ?? null)
    )
    return {
      ok: true,
      decision: {
        action: 'ask_user',
        title: data.title?.trim() || '需要你确认一个细节',
        question: data.question.trim(),
        options: normalizedOptions,
        optionIntents: normalizedIntents,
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
