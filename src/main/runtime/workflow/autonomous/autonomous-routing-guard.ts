import { normalizeEffortForModel } from '../../../../shared/workflow/workflow-effort'
import type {
  AutonomousAllowedProfile,
  CliRadarEntry,
  NodeRoutingReceipt,
  WorkflowCliId,
  WorkflowEffort
} from '../../../../shared/workflow/workflow-types'

export type RoutingGuardCoordinatorProfile = {
  cliId: WorkflowCliId
  model: string | null
  effort: WorkflowEffort
}

export type RoutingGuardInput = {
  requestedCliId: string | null | undefined
  requestedModel: string | null | undefined
  requestedEffort: string | null | undefined
  coordinator: RoutingGuardCoordinatorProfile
  userGoal: string
  onlineClis: readonly CliRadarEntry[]
  allClis?: readonly CliRadarEntry[]
  allowedProfiles?: readonly AutonomousAllowedProfile[]
}

export type RoutingGuardResult = {
  cliId: WorkflowCliId
  model: string | null
  effort: WorkflowEffort
  receipt: NodeRoutingReceipt
}

const CLI_MENTION_ALIASES: Readonly<Record<string, readonly string[]>> = {
  codex: ['codex', 'codex-cli'],
  agy: ['agy', 'agy-cli', 'antigravity', 'antigravity-cli'],
  kiro: ['kiro', 'kiro-cli'],
  claude: ['claude', 'claude-code', 'claude-cli'],
  gemini: ['gemini', 'gemini-cli']
}

const CLI_ALIAS_TO_CANONICAL: Readonly<Record<string, string>> = {
  codex: 'codex',
  'codex-cli': 'codex',
  agy: 'agy',
  'agy-cli': 'agy',
  antigravity: 'agy',
  'antigravity-cli': 'agy',
  kiro: 'kiro',
  'kiro-cli': 'kiro',
  claude: 'claude',
  'claude-code': 'claude',
  'claude-cli': 'claude',
  gemini: 'gemini',
  'gemini-cli': 'gemini',
  shell: 'shell'
}

const VALID_EFFORTS = new Set<Exclude<WorkflowEffort, null>>([
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
])

const EFFORT_RANK: Readonly<Record<Exclude<WorkflowEffort, null>, number>> = {
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 4,
  max: 5
}

const FLAGSHIP_MODEL_RE = /(?:astra|neon|opus|ultra|pro-max|o3-pro|6\.3|4-neon|max\b)/i
const STANDARD_MODEL_RE = /(?:^auto$|flash|mini|haiku|sonnet|standard|luna|5\.6|5\.5)/i

const CODE_DECL_BEFORE_RE =
  /(?:^|[^\p{L}\p{N}_])(?:const|let|var|function|class|interface|type|enum|def|fn|func|struct|import|export|from|package|module|namespace|return|new|typeof|instanceof|await)\s+`?$/iu
const IMPORT_OR_DESTRUCTURE_BEFORE_RE =
  /\b(?:import(?:\s+type)?|export(?:\s+type)?|const|let|var)\b[^;,\n]*\{[^}\n]*$/i
const IMPORT_OR_DESTRUCTURE_AFTER_RE =
  /^\s*(?:as\s+[a-z_$]|\}\s*(?:from\b|=)|,\s*[a-z_$][^}\n]*\}\s*(?:from\b|=))/i
const PATH_BEFORE_RE = /(?:https?:\/\/|file:\/\/|[a-z]:\\|\.\.?[\\/]|[\w.-]+[\\/])[^\s`'"]*$/i
const CODE_AFTER_RE = /^(?:\(|\[|["']\s*:|\s*(?:=[^=]|\+=|-=|\*=|\/=|:=|=>|::|->|\.(?=[a-z_$])))/i
const ZH_NEGATION_BEFORE_RE =
  /(?:不要|别|不用|不可|不能|不得|禁止|禁用|严禁|切勿|勿|避免|排除|不走|无需|不必|不打算|不想|绝不|千万别|千万不要)[^，,。.;；!！?？\n]{0,20}$/
const EN_NEGATION_BEFORE_RE =
  /(?:\b(?:do\s+not|don't|dont|never|no|not|without|avoid|exclude|skip|disable|forbid|ban)\b|\b(?:instead\s+of|rather\s+than)\b)[^,.;!?\n]{0,28}$/i
const ZH_NEGATION_AFTER_RE = /^\s*(?:除外|不用|不要|不要用|禁用|禁止|排除|跳过)/
const CLAUSE_BREAK_RE = /[，,。.;；!！?？\n]/

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalizeCanonicalCliId(raw: string | null | undefined, fallback: WorkflowCliId): string {
  const trimmed = raw?.trim().toLowerCase() ?? ''
  if (!trimmed) {
    return fallback
  }
  return CLI_ALIAS_TO_CANONICAL[trimmed] ?? trimmed
}

function parseRequestedEffort(raw: string | null | undefined): {
  parsed: WorkflowEffort
  malformed: boolean
} {
  if (typeof raw !== 'string') {
    return { parsed: null, malformed: false }
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return { parsed: null, malformed: false }
  }
  const lower = trimmed.toLowerCase()
  if (VALID_EFFORTS.has(lower as Exclude<WorkflowEffort, null>)) {
    return { parsed: lower as Exclude<WorkflowEffort, null>, malformed: false }
  }
  return { parsed: null, malformed: true }
}

function isInsideCodeBackticks(text: string, start: number, end: number): boolean {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1
  const lineEndRaw = text.indexOf('\n', end)
  const lineEnd = lineEndRaw === -1 ? text.length : lineEndRaw
  const line = text.slice(lineStart, lineEnd)
  const relStart = start - lineStart
  const relEnd = end - lineStart
  let openTick = -1
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '`') {
      if (openTick === -1) {
        openTick = i
      } else {
        if (openTick < relStart && relEnd <= i) {
          const inside = line.slice(openTick + 1, i)
          return /[=/\\()[\]{};]|\b(?:const|let|var|import|from|function|class)\b/.test(inside)
        }
        openTick = -1
      }
    }
  }
  return false
}

function findLastClauseBreak(text: string, pos: number): number {
  for (let i = pos - 1; i >= 0; i -= 1) {
    if (CLAUSE_BREAK_RE.test(text[i])) {
      return i + 1
    }
  }
  return 0
}

function findNextClauseBreak(text: string, pos: number): number {
  for (let i = pos; i < text.length; i += 1) {
    if (CLAUSE_BREAK_RE.test(text[i])) {
      return i
    }
  }
  return text.length
}

function hasPositiveTokenMention(text: string, token: string): boolean {
  const trimmed = token.trim()
  if (!trimmed) {
    return false
  }
  const stripped = text.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, ' \n ')
  const regex = new RegExp(escapeRegex(trimmed), 'gi')
  for (const match of stripped.matchAll(regex)) {
    const start = match.index ?? -1
    if (start < 0) {
      continue
    }
    const end = start + match[0].length
    const prevChar = start > 0 ? stripped[start - 1] : ''
    const nextChar = end < stripped.length ? stripped[end] : ''
    const nextNextChar = end + 1 < stripped.length ? stripped[end + 1] : ''
    const hasLeftPathOrIdent = /[a-z0-9_.\-/\\$@#]/i.test(prevChar)
    const hasRightPathOrIdent =
      /[a-z0-9_\-/\\]/i.test(nextChar) || (nextChar === '.' && /[a-z0-9_]/i.test(nextNextChar))
    if (hasLeftPathOrIdent || hasRightPathOrIdent) {
      continue
    }
    if (isInsideCodeBackticks(stripped, start, end)) {
      continue
    }
    const beforeWindow = stripped.slice(Math.max(0, start - 96), start)
    const afterWindow = stripped.slice(end, Math.min(stripped.length, end + 64))
    if (
      CODE_DECL_BEFORE_RE.test(beforeWindow) ||
      (IMPORT_OR_DESTRUCTURE_BEFORE_RE.test(beforeWindow) &&
        IMPORT_OR_DESTRUCTURE_AFTER_RE.test(afterWindow)) ||
      PATH_BEFORE_RE.test(beforeWindow) ||
      CODE_AFTER_RE.test(afterWindow)
    ) {
      continue
    }
    const clauseBefore = stripped.slice(findLastClauseBreak(stripped, start), start)
    const clauseAfter = stripped.slice(end, findNextClauseBreak(stripped, end))
    if (
      ZH_NEGATION_BEFORE_RE.test(clauseBefore) ||
      EN_NEGATION_BEFORE_RE.test(clauseBefore) ||
      ZH_NEGATION_AFTER_RE.test(clauseAfter)
    ) {
      continue
    }
    return true
  }
  return false
}

export function detectExplicitCliMention(userGoal: string, cliId: string): boolean {
  const canonical = normalizeCanonicalCliId(cliId, cliId as WorkflowCliId)
  const aliases = CLI_MENTION_ALIASES[canonical] ?? [canonical]
  return aliases.some((alias) => hasPositiveTokenMention(userGoal, alias))
}

export function detectExplicitModelMention(userGoal: string, modelId: string | null): boolean {
  if (!modelId || !modelId.trim()) {
    return false
  }
  return hasPositiveTokenMention(userGoal, modelId)
}

function resolveModelIdForCli(cli: CliRadarEntry, modelId: string): string | null {
  if (cli.availableModels.length === 0) {
    return modelId
  }
  const matched = cli.availableModels.find((m) => m.id.toLowerCase() === modelId.toLowerCase())
  return matched ? matched.id : null
}

function resolveBoundedExplicitEffort(args: {
  cli: CliRadarEntry | undefined
  modelId: string | null
  requestedEffort: WorkflowEffort
  effortMalformed: boolean
  coordinatorEffort: WorkflowEffort
}): { effort: WorkflowEffort; effortOverridden: boolean } {
  const { cli, modelId, requestedEffort, effortMalformed, coordinatorEffort } = args
  const coordDefault = cli
    ? normalizeEffortForModel(cli, modelId, coordinatorEffort)
    : coordinatorEffort
  if (effortMalformed) {
    return { effort: coordDefault, effortOverridden: true }
  }
  if (requestedEffort === null) {
    return { effort: coordDefault, effortOverridden: false }
  }
  const ceilingRank = coordinatorEffort ? EFFORT_RANK[coordinatorEffort] : EFFORT_RANK.medium
  if (EFFORT_RANK[requestedEffort] > ceilingRank) {
    const fallback = coordinatorEffort ?? 'medium'
    const bounded = cli ? normalizeEffortForModel(cli, modelId, fallback) : fallback
    return { effort: bounded, effortOverridden: bounded !== requestedEffort }
  }
  const normalized = cli ? normalizeEffortForModel(cli, modelId, requestedEffort) : requestedEffort
  return { effort: normalized, effortOverridden: normalized !== requestedEffort }
}

/** Picks a non-flagship standard/lightweight default model & effort when a cross-CLI is named without a model. */
export function pickStandardDefaultModelForCli(cli: CliRadarEntry): {
  model: string | null
  effort: WorkflowEffort
} {
  const models = cli.availableModels
  const autoEntry = models.find((m) => m.id.toLowerCase() === 'auto')
  const standardNonFlagship = models.find(
    (m) => STANDARD_MODEL_RE.test(m.id) && !FLAGSHIP_MODEL_RE.test(m.id)
  )
  const defaultNonFlagship =
    cli.defaultModel && !FLAGSHIP_MODEL_RE.test(cli.defaultModel) ? cli.defaultModel : null
  const firstNonFlagship = models.find((m) => !FLAGSHIP_MODEL_RE.test(m.id))?.id ?? null

  const selectedModel =
    autoEntry?.id ??
    standardNonFlagship?.id ??
    defaultNonFlagship ??
    firstNonFlagship ??
    cli.defaultModel ??
    models[0]?.id ??
    null

  const preferredEffort: WorkflowEffort = selectedModel?.toLowerCase() === 'auto' ? null : 'medium'
  const effort = normalizeEffortForModel(cli, selectedModel, preferredEffort)
  return { model: selectedModel, effort }
}

function matchAllowedProfile(
  profiles: readonly AutonomousAllowedProfile[] | undefined,
  requestedCliId: string,
  requestedModel: string | null,
  onlineById: ReadonlyMap<string, CliRadarEntry>
): { cli: CliRadarEntry; profile: AutonomousAllowedProfile } | null {
  if (!profiles || profiles.length === 0) {
    return null
  }
  for (const profile of profiles) {
    if (profile.cliId !== requestedCliId) {
      continue
    }
    if (requestedModel && profile.model && profile.model !== requestedModel) {
      continue
    }
    const cli = onlineById.get(profile.cliId)
    if (cli) {
      return { cli, profile }
    }
  }
  return null
}

function buildGuardResult(args: {
  cliId: WorkflowCliId
  model: string | null
  effort: WorkflowEffort
  requestedCliId: string
  requestedModel: string | null
  requestedEffort: WorkflowEffort
  overridden: boolean
  reason: NodeRoutingReceipt['reason']
  note: string
}): RoutingGuardResult {
  return {
    cliId: args.cliId,
    model: args.model,
    effort: args.effort,
    receipt: {
      requestedCliId: args.requestedCliId,
      requestedModel: args.requestedModel,
      requestedEffort: args.requestedEffort,
      effectiveCliId: args.cliId,
      effectiveModel: args.model,
      effectiveEffort: args.effort,
      overridden: args.overridden,
      reason: args.reason,
      note: args.note
    }
  }
}

function resolveCrossCliRouting(args: {
  rawCli: string
  reqModel: string | null
  reqEffort: WorkflowEffort
  effortMalformed: boolean
  coordinator: RoutingGuardCoordinatorProfile
  effectiveCoordEffort: WorkflowEffort
  userGoal: string
  onlineById: ReadonlyMap<string, CliRadarEntry>
}): RoutingGuardResult {
  const {
    rawCli,
    reqModel,
    reqEffort,
    effortMalformed,
    coordinator,
    effectiveCoordEffort,
    userGoal,
    onlineById
  } = args
  const userNamedCli = detectExplicitCliMention(userGoal, rawCli)
  const userNamedModel = detectExplicitModelMention(userGoal, reqModel)
  const targetCli = onlineById.get(rawCli)
  const canonicalTargetModel =
    reqModel && targetCli ? resolveModelIdForCli(targetCli, reqModel) : null
  const explicitModelBelongsToTarget = userNamedModel && canonicalTargetModel !== null

  if (!userNamedCli && !explicitModelBelongsToTarget) {
    return buildGuardResult({
      cliId: coordinator.cliId,
      model: coordinator.model,
      effort: effectiveCoordEffort,
      requestedCliId: rawCli,
      requestedModel: reqModel,
      requestedEffort: reqEffort,
      overridden: true,
      reason: 'overrode_unrequested_cli',
      note: '未在目标中点名其他引擎，已按当前主选配置执行'
    })
  }

  if (!targetCli) {
    return buildGuardResult({
      cliId: coordinator.cliId,
      model: coordinator.model,
      effort: effectiveCoordEffort,
      requestedCliId: rawCli,
      requestedModel: reqModel,
      requestedEffort: reqEffort,
      overridden: true,
      reason: 'explicit_cli_unavailable_fallback',
      note: `点名的引擎（${rawCli}）当前不可用，已回退至当前主选配置`
    })
  }

  if (userNamedModel && canonicalTargetModel) {
    const { effort, effortOverridden } = resolveBoundedExplicitEffort({
      cli: targetCli,
      modelId: canonicalTargetModel,
      requestedEffort: reqEffort,
      effortMalformed,
      coordinatorEffort: effectiveCoordEffort
    })
    return buildGuardResult({
      cliId: targetCli.id as WorkflowCliId,
      model: canonicalTargetModel,
      effort,
      requestedCliId: rawCli,
      requestedModel: reqModel,
      requestedEffort: reqEffort,
      overridden: effortOverridden,
      reason: effortOverridden ? 'overrode_unrequested_effort' : 'explicit_user_request_allowed',
      note: effortOverridden
        ? '已按目标点名引擎与模型执行，并收敛不合法或超标的推理档位'
        : '已按目标中点名的引擎与模型执行'
    })
  }

  const std = pickStandardDefaultModelForCli(targetCli)
  const changed =
    effortMalformed ||
    (reqModel !== null && reqModel.toLowerCase() !== (std.model ?? '').toLowerCase()) ||
    (reqEffort !== null && reqEffort !== std.effort)
  return buildGuardResult({
    cliId: targetCli.id as WorkflowCliId,
    model: std.model,
    effort: std.effort,
    requestedCliId: rawCli,
    requestedModel: reqModel,
    requestedEffort: reqEffort,
    overridden: changed,
    reason: 'explicit_cli_standard_default',
    note: changed
      ? '已按目标点名引擎执行，并收敛至标准默认档位'
      : '已按目标点名引擎的标准默认档位执行'
  })
}

function resolveSameCliRouting(args: {
  rawCli: string
  reqModel: string | null
  reqEffort: WorkflowEffort
  effortMalformed: boolean
  coordinator: RoutingGuardCoordinatorProfile
  coordCliEntry: CliRadarEntry | undefined
  effectiveCoordEffort: WorkflowEffort
  userGoal: string
}): RoutingGuardResult {
  const {
    rawCli,
    reqModel,
    reqEffort,
    effortMalformed,
    coordinator,
    coordCliEntry,
    effectiveCoordEffort,
    userGoal
  } = args

  const sameAsCoordModel =
    reqModel === null ||
    (coordinator.model !== null && reqModel.toLowerCase() === coordinator.model.toLowerCase())

  if (!sameAsCoordModel && reqModel !== null) {
    const userNamedModel = detectExplicitModelMention(userGoal, reqModel)
    const canonicalModel = coordCliEntry ? resolveModelIdForCli(coordCliEntry, reqModel) : reqModel
    if (userNamedModel && canonicalModel) {
      const { effort, effortOverridden } = resolveBoundedExplicitEffort({
        cli: coordCliEntry,
        modelId: canonicalModel,
        requestedEffort: reqEffort,
        effortMalformed,
        coordinatorEffort: effectiveCoordEffort
      })
      return buildGuardResult({
        cliId: coordinator.cliId,
        model: canonicalModel,
        effort,
        requestedCliId: rawCli,
        requestedModel: reqModel,
        requestedEffort: reqEffort,
        overridden: effortOverridden,
        reason: effortOverridden ? 'overrode_unrequested_effort' : 'explicit_user_request_allowed',
        note: effortOverridden
          ? '已按目标点名模型执行，并收敛不合法或超标的推理档位'
          : '已按目标中明确点名的模型执行'
      })
    }
    return buildGuardResult({
      cliId: coordinator.cliId,
      model: coordinator.model,
      effort: effectiveCoordEffort,
      requestedCliId: rawCli,
      requestedModel: reqModel,
      requestedEffort: reqEffort,
      overridden: true,
      reason: 'overrode_unrequested_model',
      note: '未在目标中点名切换模型，已按当前主选模型执行'
    })
  }

  if (effortMalformed || (reqEffort !== null && reqEffort !== effectiveCoordEffort)) {
    return buildGuardResult({
      cliId: coordinator.cliId,
      model: coordinator.model,
      effort: effectiveCoordEffort,
      requestedCliId: rawCli,
      requestedModel: reqModel,
      requestedEffort: reqEffort,
      overridden: true,
      reason: 'overrode_unrequested_effort',
      note: effortMalformed
        ? '推理档位配置不合法，已收敛至当前主选档位'
        : '未在目标中点名调整推理强度，已按当前主选档位执行'
    })
  }

  return buildGuardResult({
    cliId: coordinator.cliId,
    model: coordinator.model,
    effort: effectiveCoordEffort,
    requestedCliId: rawCli,
    requestedModel: reqModel,
    requestedEffort: reqEffort,
    overridden: false,
    reason: 'inherited_coordinator',
    note: '沿用当前主选配置'
  })
}

/**
 * Deterministic code-level routing guard for autonomous subtasks.
 * Strictly enforces "inherit coordinator unless explicitly named by user or allowed profile".
 */
export function guardAutonomousTaskRouting(input: RoutingGuardInput): RoutingGuardResult {
  const { coordinator, userGoal, onlineClis, allowedProfiles } = input
  const rawCli = normalizeCanonicalCliId(input.requestedCliId, coordinator.cliId)
  const reqModel = input.requestedModel?.trim() || null
  const { parsed: reqEffort, malformed: effortMalformed } = parseRequestedEffort(
    input.requestedEffort
  )

  if (rawCli === 'shell') {
    return buildGuardResult({
      cliId: 'shell',
      model: null,
      effort: null,
      requestedCliId: 'shell',
      requestedModel: null,
      requestedEffort: null,
      overridden: false,
      reason: 'shell_builtin',
      note: '内置 0 Token 命令执行'
    })
  }

  const onlineById = new Map(onlineClis.map((c) => [c.id, c]))
  const coordCliEntry = onlineById.get(coordinator.cliId)
  const effectiveCoordEffort = coordCliEntry
    ? normalizeEffortForModel(coordCliEntry, coordinator.model, coordinator.effort)
    : coordinator.effort

  // Phase 5C extensibility: honor explicit allowed expert profile when configured
  const matchedProfile = matchAllowedProfile(allowedProfiles, rawCli, reqModel, onlineById)
  if (matchedProfile) {
    const model =
      matchedProfile.profile.model ?? pickStandardDefaultModelForCli(matchedProfile.cli).model
    const effort = normalizeEffortForModel(
      matchedProfile.cli,
      model,
      matchedProfile.profile.effort ?? reqEffort ?? effectiveCoordEffort
    )
    return buildGuardResult({
      cliId: matchedProfile.profile.cliId,
      model,
      effort,
      requestedCliId: rawCli,
      requestedModel: reqModel,
      requestedEffort: reqEffort,
      overridden: effortMalformed || model !== reqModel || effort !== reqEffort,
      reason: 'allowed_profile_matched',
      note: `匹配已授权配置（${matchedProfile.profile.id}）`
    })
  }

  if (rawCli !== coordinator.cliId) {
    return resolveCrossCliRouting({
      rawCli,
      reqModel,
      reqEffort,
      effortMalformed,
      coordinator,
      effectiveCoordEffort,
      userGoal,
      onlineById
    })
  }

  return resolveSameCliRouting({
    rawCli,
    reqModel,
    reqEffort,
    effortMalformed,
    coordinator,
    coordCliEntry,
    effectiveCoordEffort,
    userGoal
  })
}
