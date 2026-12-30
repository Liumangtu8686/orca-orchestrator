import { z } from 'zod'
import { normalizeEffortForModel } from '../../../../shared/workflow/workflow-effort'
import type {
  ApprovalPolicy,
  CliRadarEntry,
  NodeMcpPolicy,
  TemplateEdgeTransferMode,
  WorkflowCliId,
  WorkflowEffort,
  WorkflowNodeRole,
  WorkflowSkillSummary,
  WorkflowTemplateNodeSpec,
  WorkflowTemplateStageSpec,
  WorkspacePolicy
} from '../../../../shared/workflow/workflow-types'
import { formatSkillsCatalogForPlanner } from '../adapters/workflow-skills-bridge'

export type GenerateWorkflowPlanParams = {
  requestId?: string
  prompt: string
  workspacePolicy: WorkspacePolicy
  repoPath?: string | null
  preferredCliId?: WorkflowCliId
  preferredModel?: string | null
  preferredEffort?: WorkflowEffort
  draftGoal?: string | null
  currentTrackSummary?: string | null
  quotaHints?: Record<string, string>
  previousRoundSummary?: string | null
}

const RawPlanNodeSchema = z.object({
  title: z.string().min(1).max(120),
  cliId: z.string().min(1).max(32),
  model: z.string().max(80).nullable().optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable().optional(),
  role: z.enum(['executor', 'reviewer', 'aggregator']).optional(),
  prompt: z.string().max(8000).optional(),
  workspacePolicy: z
    .enum(['isolated_worktree', 'readonly_base', 'ephemeral_dir', 'none'])
    .optional(),
  approvalPolicy: z.enum(['auto', 'before_run', 'after_run', 'both']).optional(),
  mcpPolicy: z.enum(['inherit', 'disabled']).optional(),
  pinnedSkills: z.array(z.string().max(120)).max(12).optional()
})

const RawPlanStageSchema = z.object({
  edgeTransferMode: z.enum(['summary_diff', 'inherit_patch']).optional(),
  nodes: z.array(RawPlanNodeSchema).min(1).max(4)
})

const RawPlannerOutputSchema = z.object({
  title: z.string().max(120).optional(),
  rationale: z.string().max(400).optional(),
  stages: z.array(RawPlanStageSchema).min(1).max(6)
})

function stripMarkdownFences(raw: string): string {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw)
  return fenced ? fenced[1].trim() : raw.trim()
}

/** Extracts the first balanced top-level JSON object from potentially noisy model output. */
export function extractBalancedJsonObject(raw: string): string | null {
  const cleaned = stripMarkdownFences(raw)
  const start = cleaned.indexOf('{')
  if (start === -1) {
    return null
  }
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < cleaned.length; i += 1) {
    const ch = cleaned[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        return cleaned.slice(start, i + 1)
      }
    }
  }
  return null
}

export function buildPlannerPrompt(
  params: GenerateWorkflowPlanParams,
  onlineClis: readonly CliRadarEntry[],
  availableSkills: readonly WorkflowSkillSummary[] = []
): string {
  const isGit = params.workspacePolicy === 'isolated_worktree'
  const cliLines = onlineClis.map((c) => {
    const models = c.availableModels
      .slice(0, 6)
      .map((m) => m.id)
      .join(', ')
    const quota = params.quotaHints?.[c.id]?.trim()
    const quotaSuffix = quota ? `; quota=${quota}` : ''
    return `- ${c.id} (default=${c.defaultModel ?? 'null'}; models=[${models || 'default'}]; efforts=[${c.supportedEfforts.join(',')}]${quotaSuffix})`
  })
  const skillLines = formatSkillsCatalogForPlanner(availableSkills, 30)
  const prevSummary = params.previousRoundSummary?.trim().slice(0, 600) ?? ''
  const draftGoal = params.draftGoal?.trim().slice(0, 1200) ?? ''
  const trackSummary = params.currentTrackSummary?.trim().slice(0, 1200) ?? ''
  const userGoal = params.prompt.trim().slice(0, 2200)
  const isIncremental = Boolean(draftGoal && trackSummary)

  return [
    '你是多模型编排规划器。请仅返回一个合法 JSON 对象，不要输出任何额外说明或 Markdown 以外的文字。',
    '核心编排与分级选型纪律：',
    '1. 设计 1~4 个串行阶段（stages），每个阶段可包含 1~3 个并行节点（nodes）。',
    `2. 当前工作区策略：${params.workspacePolicy}${isGit ? '（Git 仓库，可写节点用 isolated_worktree，只读审阅用 readonly_base）' : `（非 Git 环境，所有节点 workspacePolicy 必须为 ${params.workspacePolicy}，edgeTransferMode 必须为 summary_diff）`}。`,
    '3. 可用在线 AI CLI（只能从下面列表选 cliId 与 model）：',
    ...cliLines,
    '4. 严禁无脑全部选用最贵旗舰模型，必须按任务分级选型：',
    '   - 确定性校验/构建/Lint/单测/脚本执行 → 优先安排内置 0 Token 节点（cliId="shell", model=null, effort=null, role="executor", prompt 填实际命令如 "pnpm test"；Git 项目中 shell 只能用 isolated_worktree 且单上游可设 edgeTransferMode="inherit_patch"），严禁浪费大模型跑纯命令；',
    '   - 简单问答/翻译/摘要/格式整理 → 优先选用轻量模型（如 mini/haiku/flash）或 effort="low"；',
    '   - 核心编码/复杂重构/方案架构 → 选用主力旗舰模型 + effort="medium" 或 "high"；',
    '   - 独立代码审阅/边界核查 → 若存在多个在线 AI CLI，优先选择与上游实现节点**不同**的另一家在线 CLI 做跨模型独立审阅；只读审阅节点默认 mcpPolicy="disabled"；',
    '   - 若某 CLI 的 quota 提示余量告急，请避免把重编码任务排给该渠道。',
    '5. 严禁臆造离线 CLI、不存在的模型名或未列出的技能名；单入边且上下游均为 isolated_worktree 时才允许 edgeTransferMode="inherit_patch"，多路汇聚必须为 "summary_diff"。',
    skillLines.length > 0
      ? `6. 当前工作区可用技能目录（仅当任务高度匹配时才填入节点 pinnedSkills，最多 3 个，严禁编造）：\n${skillLines.join('\n')}`
      : '',
    'JSON Schema:',
    `{"title":"简短中文标题","rationale":"一句话说明编排与选型思路","stages":[{"edgeTransferMode":"summary_diff|inherit_patch","nodes":[{"title":"节点短标题","cliId":"${[...onlineClis.map((c) => c.id), 'shell'].join('|')}","model":"模型id或null","effort":"low|medium|high|null","role":"executor|reviewer|aggregator","prompt":"该节点聚焦职责或shell命令","workspacePolicy":"isolated_worktree|readonly_base|ephemeral_dir|none","approvalPolicy":"auto|after_run","mcpPolicy":"inherit|disabled","pinnedSkills":["可选技能名"]}]}]}`,
    prevSummary ? `\n上一轮摘要参考：\n${prevSummary}` : '',
    isIncremental
      ? `\n原始编排目标：\n${draftGoal}\n\n当前已有轨道：\n${trackSummary}\n\n请基于以上现有轨道按下面的修改意见做增量重排：\n${userGoal}`
      : `\n用户需求：\n${userGoal}`
  ]
    .filter(Boolean)
    .join('\n')
}

export type PlannerSanitizeContext = {
  workspacePolicy: WorkspacePolicy
  onlineClis: readonly CliRadarEntry[]
  availableSkillNames?: ReadonlySet<string>
  fallbackTitle: string
}

function sanitizePinnedSkills(
  raw: readonly string[] | undefined,
  canonicalByLower: ReadonlyMap<string, string>
): string[] {
  if (!raw || raw.length === 0 || canonicalByLower.size === 0) {
    return []
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const canonical = canonicalByLower.get(item.trim().toLowerCase())
    if (!canonical || seen.has(canonical)) {
      continue
    }
    seen.add(canonical)
    out.push(canonical)
    if (out.length >= 6) {
      break
    }
  }
  return out
}

/** Parses, Zod-validates, and defensively sanitizes raw planner output against live online CLIs, skills & workspace rules. */
export function parseAndSanitizePlannerOutput(
  rawText: string,
  ctx: PlannerSanitizeContext
):
  | { ok: true; title: string; rationale: string; stages: WorkflowTemplateStageSpec[] }
  | { ok: false; error: string } {
  const jsonText = extractBalancedJsonObject(rawText)
  if (!jsonText) {
    return { ok: false, error: 'AI 未返回有效的 JSON 编排草案。' }
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(jsonText)
  } catch (err) {
    return { ok: false, error: `编排草案 JSON 解析失败：${String(err)}` }
  }
  const validated = RawPlannerOutputSchema.safeParse(parsedJson)
  if (!validated.success) {
    return {
      ok: false,
      error: `编排草案结构不合法：${validated.error.issues[0]?.message ?? 'invalid'}`
    }
  }

  const isGit = ctx.workspacePolicy === 'isolated_worktree'
  const onlineById = new Map(ctx.onlineClis.map((c) => [c.id, c]))
  const fallbackCli = ctx.onlineClis[0]
  if (!fallbackCli) {
    return { ok: false, error: '当前无可用在线 AI CLI。' }
  }

  const canonicalSkills = new Map<string, string>()
  for (const name of ctx.availableSkillNames ?? []) {
    canonicalSkills.set(name.trim().toLowerCase(), name.trim())
  }

  const stages: WorkflowTemplateStageSpec[] = []
  for (let sIdx = 0; sIdx < validated.data.stages.length; sIdx += 1) {
    const rawStage = validated.data.stages[sIdx]
    const prevStage = sIdx > 0 ? stages[sIdx - 1] : null
    const prevAiCliId = prevStage?.nodes.find((n) => n.cliId !== 'shell')?.cliId ?? null

    const sanitizedNodes: WorkflowTemplateNodeSpec[] = rawStage.nodes.map((rawNode) => {
      if (rawNode.cliId === 'shell') {
        const shellPolicy: WorkspacePolicy = isGit ? 'isolated_worktree' : ctx.workspacePolicy
        return {
          title: rawNode.title.trim().slice(0, 60) || '命令校验',
          cliId: 'shell',
          model: null,
          effort: null,
          role: 'executor',
          prompt: rawNode.prompt?.trim() || 'pnpm test',
          workspacePolicy: shellPolicy,
          approvalPolicy: (rawNode.approvalPolicy ?? 'auto') as ApprovalPolicy
        }
      }

      const role: WorkflowNodeRole = rawNode.role ?? 'executor'
      const workspacePolicy: WorkspacePolicy = isGit
        ? rawNode.workspacePolicy === 'readonly_base'
          ? 'readonly_base'
          : 'isolated_worktree'
        : ctx.workspacePolicy
      const altReviewCli =
        (role === 'reviewer' || workspacePolicy === 'readonly_base') && prevAiCliId
          ? ctx.onlineClis.find((c) => c.id !== prevAiCliId)
          : undefined
      const matchedCli = onlineById.get(rawNode.cliId) ?? altReviewCli ?? fallbackCli
      const cliId = matchedCli.id as WorkflowCliId
      const rawModel = rawNode.model?.trim() || null
      const modelValid =
        rawModel !== null &&
        (matchedCli.availableModels.length === 0 ||
          matchedCli.availableModels.some((m) => m.id === rawModel))
      const model = modelValid
        ? rawModel
        : (matchedCli.defaultModel ?? matchedCli.availableModels[0]?.id ?? null)
      const effort = normalizeEffortForModel(matchedCli, model, rawNode.effort ?? null)
      const mcpPolicy: NodeMcpPolicy =
        rawNode.mcpPolicy ?? (workspacePolicy === 'readonly_base' ? 'disabled' : 'inherit')
      const pinnedSkills = sanitizePinnedSkills(rawNode.pinnedSkills, canonicalSkills)

      return {
        title: rawNode.title.trim().slice(0, 60) || matchedCli.name,
        cliId,
        model,
        effort,
        role,
        prompt: rawNode.prompt?.trim() ?? '',
        workspacePolicy,
        approvalPolicy: (rawNode.approvalPolicy ?? 'auto') as ApprovalPolicy,
        mcpPolicy,
        ...(pinnedSkills.length > 0 ? { pinnedSkills } : {})
      }
    })

    const canInheritPatch =
      isGit &&
      prevStage !== null &&
      prevStage.nodes.length === 1 &&
      prevStage.nodes[0].workspacePolicy === 'isolated_worktree' &&
      sanitizedNodes.every((n) => n.workspacePolicy === 'isolated_worktree')
    const edgeTransferMode: TemplateEdgeTransferMode =
      rawStage.edgeTransferMode === 'inherit_patch' && canInheritPatch
        ? 'inherit_patch'
        : 'summary_diff'

    stages.push({ edgeTransferMode, nodes: sanitizedNodes })
  }

  return {
    ok: true,
    title: validated.data.title?.trim().slice(0, 80) || ctx.fallbackTitle,
    rationale: validated.data.rationale?.trim().slice(0, 240) || '已按需求拆分为多阶段编排草案。',
    stages
  }
}
