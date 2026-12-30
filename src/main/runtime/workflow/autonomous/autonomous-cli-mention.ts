import type { WorkflowCliId } from '../../../../shared/workflow/workflow-types'

const CLI_MENTION_ALIASES: Readonly<Record<string, readonly string[]>> = {
  codex: ['codex', 'codex-cli'],
  agy: ['agy', 'agy-cli', 'antigravity', 'antigravity-cli'],
  kiro: ['kiro', 'kiro-cli'],
  grok: ['grok', 'grok-cli', 'grok-build'],
  cursor: ['cursor-agent', 'cursor-cli', 'cursor cli', 'cursor agent'],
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
  grok: 'grok',
  'grok-cli': 'grok',
  'grok-build': 'grok',
  cursor: 'cursor',
  'cursor-agent': 'cursor',
  'cursor-cli': 'cursor',
  claude: 'claude',
  'claude-code': 'claude',
  'claude-cli': 'claude',
  gemini: 'gemini',
  'gemini-cli': 'gemini',
  shell: 'shell'
}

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

export function normalizeCanonicalCliId(
  raw: string | null | undefined,
  fallback: WorkflowCliId
): string {
  const trimmed = raw?.trim().toLowerCase() ?? ''
  if (!trimmed) {
    return fallback
  }
  return CLI_ALIAS_TO_CANONICAL[trimmed] ?? trimmed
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
