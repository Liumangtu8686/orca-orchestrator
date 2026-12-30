import { isAssistantPartialEvent } from '../../../../shared/workflow/assistant-stream-fold'
import type { CliAdapter, CliAdapterParsedLine } from './cli-adapter-types'
import { MAX_WINDOWS_INLINE_PROMPT_CHARS, normalizeExtraReadonlyDirs } from './cli-builtin-adapters'

type StreamContentPart = {
  type?: string
  text?: string
  content?: string
}

type CursorStyleStreamEvent = {
  type?: string
  subtype?: string
  session_id?: string
  timestamp_ms?: number
  model_call_id?: string
  is_error?: boolean
  result?: unknown
  error?: unknown
  message?: {
    role?: string
    content?: string | StreamContentPart[]
    text?: string
  }
  usage?: {
    inputTokens?: number
    outputTokens?: number
    cacheReadTokens?: number
    cachedInputTokens?: number
    contextWindowTokens?: number
    input_tokens?: number
    output_tokens?: number
    cache_read_tokens?: number
    cached_input_tokens?: number
    context_window?: number
  }
}

function extractMessageText(content: string | StreamContentPart[] | undefined): string {
  if (typeof content === 'string') {
    return content
  }
  if (!Array.isArray(content)) {
    return ''
  }
  const parts: string[] = []
  for (const item of content) {
    if (!item || typeof item !== 'object') {
      continue
    }
    if (typeof item.text === 'string' && item.text) {
      parts.push(item.text)
    } else if (typeof item.content === 'string' && item.content) {
      parts.push(item.content)
    }
  }
  return parts.join('')
}

function extractErrorText(evt: CursorStyleStreamEvent): string {
  if (typeof evt.result === 'string' && evt.result.trim()) {
    return evt.result.trim()
  }
  if (typeof evt.error === 'string' && evt.error.trim()) {
    return evt.error.trim()
  }
  if (evt.error && typeof evt.error === 'object' && 'message' in evt.error) {
    const msg = (evt.error as { message?: unknown }).message
    if (typeof msg === 'string' && msg.trim()) {
      return msg.trim()
    }
  }
  return 'CLI reported is_error=true without error details'
}

const AUTH_BLOCKED_PATTERNS = [
  'not logged in',
  'please sign in',
  'authentication required',
  'run `grok login`',
  'run `agent login`',
  "run 'grok login'",
  "run 'agent login'"
]

function isAuthBlockedMessage(text: string): boolean {
  const lower = text.toLowerCase()
  return AUTH_BLOCKED_PATTERNS.some((p) => lower.includes(p))
}

export function parseCursorStyleStreamJsonLine(
  toolLabel: string,
  stream: 'stdout' | 'stderr',
  line: string
): CliAdapterParsedLine | null {
  if (stream === 'stdout' && line.startsWith('{')) {
    try {
      const evt = JSON.parse(line) as CursorStyleStreamEvent
      const type = typeof evt.type === 'string' ? evt.type.toLowerCase() : ''
      const sessionId =
        typeof evt.session_id === 'string' && evt.session_id.trim() ? evt.session_id.trim() : null

      if (
        type === 'system' ||
        type === 'user' ||
        type === 'thinking' ||
        type === 'tool_call' ||
        type === 'tool_call_update' ||
        type === 'tool_use' ||
        type === 'tool_result'
      ) {
        return {
          isProtocolEvent: true,
          ...(sessionId ? { sessionId } : {})
        }
      }

      if (type === 'error') {
        const errText = extractErrorText(evt)
        if (isAuthBlockedMessage(errText)) {
          return {
            isProtocolEvent: true,
            ...(sessionId ? { sessionId } : {}),
            authBlocked: `${toolLabel} 未完成登录认证，请先在终端完成登录后重试。`
          }
        }
        return {
          isProtocolEvent: true,
          ...(sessionId ? { sessionId } : {}),
          protocolError: errText
        }
      }

      if (type === 'assistant') {
        const text =
          extractMessageText(evt.message?.content) ||
          (typeof evt.message?.text === 'string' ? evt.message.text : '')
        const partial = isAssistantPartialEvent(evt)
        return {
          isProtocolEvent: true,
          ...(sessionId ? { sessionId } : {}),
          ...(text.length > 0 ? { assistantText: text } : {}),
          ...(partial && text.length > 0 ? { assistantPartial: true } : {})
        }
      }

      if (type === 'result') {
        const usageSrc = evt.usage
        const inputTokens = usageSrc?.inputTokens ?? usageSrc?.input_tokens
        const outputTokens = usageSrc?.outputTokens ?? usageSrc?.output_tokens
        const cachedInputTokens =
          usageSrc?.cacheReadTokens ??
          usageSrc?.cachedInputTokens ??
          usageSrc?.cache_read_tokens ??
          usageSrc?.cached_input_tokens
        const contextWindowTokens = usageSrc?.contextWindowTokens ?? usageSrc?.context_window
        const hasUsage = typeof inputTokens === 'number' || typeof outputTokens === 'number'
        const resultText = typeof evt.result === 'string' ? evt.result.trim() : ''
        const isError = evt.is_error === true || evt.subtype === 'error'
        const errText = isError ? extractErrorText(evt) : ''

        return {
          isProtocolEvent: true,
          ...(sessionId ? { sessionId } : {}),
          ...(isError
            ? isAuthBlockedMessage(errText)
              ? { authBlocked: `${toolLabel} 未完成登录认证，请先在终端完成登录后重试。` }
              : { protocolError: errText }
            : resultText
              ? { fallbackAssistantText: resultText }
              : {}),
          ...(hasUsage
            ? {
                usage: {
                  inputTokens: typeof inputTokens === 'number' ? inputTokens : null,
                  outputTokens: typeof outputTokens === 'number' ? outputTokens : null,
                  cachedInputTokens:
                    typeof cachedInputTokens === 'number' ? cachedInputTokens : null,
                  contextUsedTokens: typeof inputTokens === 'number' ? inputTokens : null,
                  ...(typeof contextWindowTokens === 'number' ? { contextWindowTokens } : {})
                }
              }
            : {})
        }
      }
      // Valid JSON object without a recognized protocol event tag: never treat content as auth error.
      return null
    } catch {
      // Non-JSON or malformed line falls through to plain-text auth check below.
    }
  }

  if (isAuthBlockedMessage(line)) {
    return {
      authBlocked: `${toolLabel} 未完成登录认证，请先在终端完成登录后重试。`
    }
  }
  return null
}

function mapGrokReasoningEffort(
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null
): 'low' | 'medium' | 'high' | 'xhigh' | null {
  if (!effort) {
    return null
  }
  return effort === 'max' ? 'xhigh' : effort
}

export function createGrokAdapter(): CliAdapter {
  return {
    id: 'grok',
    supportsReadonly: true,
    supportsStructuredStream: true,
    supportsNativeSession: true,
    buildCommand(req) {
      const isReadonly = Boolean(
        req.plannerMode || req.workspacePolicy === 'readonly_base' || req.workspacePolicy === 'none'
      )
      const args = ['-p', '--output-format', 'stream-json', '--include-partial-messages']
      if (req.cwd) {
        args.push('--cwd', req.cwd)
      }
      if (
        !req.plannerMode &&
        req.mode === 'single_chat' &&
        req.isFollowUpTurn &&
        req.nativeSessionId
      ) {
        args.push('-r', req.nativeSessionId)
      }
      if (req.plannerMode || req.mode !== 'single_chat') {
        args.push('--no-memory')
      }
      if (isReadonly) {
        // Align with src/main/grok/grok-text-task.ts strict read-only tool filter.
        args.push(
          '--tools',
          'Read,Grep,Glob',
          '--disallowed-tools',
          'search_tool,use_tool,Agent',
          '--deny',
          'Bash,Edit,Write',
          '--permission-mode',
          'default',
          '--no-subagents'
        )
        if (req.plannerMode) {
          args.push('--disable-web-search')
        }
      } else {
        args.push('--always-approve')
      }
      // Verified on Windows grok 1.0.116: OS sandbox is unsupported on win32; enable on macOS/Linux only.
      if (process.platform !== 'win32') {
        args.push('--sandbox', 'enabled')
      }
      if (req.model) {
        args.push('-m', req.model)
      }
      const grokEffort = mapGrokReasoningEffort(req.effort)
      if (grokEffort) {
        args.push('--reasoning-effort', grokEffort)
      }
      return { command: 'grok', args, stdinText: req.promptText }
    },
    parseLine(stream, line) {
      return parseCursorStyleStreamJsonLine('Grok', stream, line)
    }
  }
}

export function createCursorAdapter(): CliAdapter {
  return {
    id: 'cursor',
    supportsReadonly: true,
    supportsStructuredStream: true,
    supportsNativeSession: true,
    buildCommand(req) {
      const isReadonly = Boolean(
        req.plannerMode || req.workspacePolicy === 'readonly_base' || req.workspacePolicy === 'none'
      )
      const args = ['-p', '--output-format', 'stream-json', '--trust']
      if (req.cwd) {
        args.push('--workspace', req.cwd)
      }
      if (
        !req.plannerMode &&
        req.mode === 'single_chat' &&
        req.isFollowUpTurn &&
        req.nativeSessionId
      ) {
        args.push('--resume', req.nativeSessionId)
      }
      if (isReadonly) {
        args.push('--mode', 'ask')
        if (
          !req.plannerMode &&
          req.workspacePolicy === 'readonly_base' &&
          req.readonlyDirs?.length
        ) {
          for (const dir of normalizeExtraReadonlyDirs(req.cwd, req.readonlyDirs)) {
            args.push('--add-dir', dir)
          }
        }
      } else {
        args.push('--force')
      }
      // Verified on Windows cursor-agent 2026.12.23: --sandbox enabled exits with code 1 on win32 (macOS/Linux only).
      if (process.platform !== 'win32') {
        args.push('--sandbox', 'enabled')
      }
      if (req.model) {
        args.push('--model', req.model)
      }
      // On Windows, @orca/process-host only resolves .cmd shims when the explicit .cmd suffix is passed.
      const command = process.platform === 'win32' ? 'cursor-agent.cmd' : 'cursor-agent'
      return { command, args, stdinText: req.promptText }
    },
    parseLine(stream, line) {
      return parseCursorStyleStreamJsonLine('Cursor', stream, line)
    }
  }
}

export function createKiroAdapter(): CliAdapter {
  return {
    id: 'kiro',
    supportsReadonly: true,
    supportsStructuredStream: true,
    supportsNativeSession: true,
    buildCommand(req) {
      if (req.plannerMode) {
        const args = [
          'chat',
          '--no-interactive',
          '--output-format',
          'stream-json',
          '--trust-tools='
        ]
        if (req.model) {
          args.push('--model', req.model)
        }
        if (req.effort && req.model !== 'auto') {
          args.push('--effort', req.effort)
        }
        if (
          process.platform === 'win32' &&
          req.promptText.length > MAX_WINDOWS_INLINE_PROMPT_CHARS
        ) {
          return { command: 'kiro-cli', args, stdinText: req.promptText }
        }
        args.push(req.promptText)
        return { command: 'kiro-cli', args }
      }
      const args = [
        'chat',
        '--no-interactive',
        '--output-format',
        'stream-json',
        '--trust-workspace'
      ]
      if (req.mode === 'single_chat' && req.isFollowUpTurn && req.nativeSessionId) {
        args.push('--resume-id', req.nativeSessionId)
      }
      const mcpDisabled = req.mcpPolicy === 'disabled'
      if (mcpDisabled) {
        if (req.workspacePolicy === 'none') {
          args.push('--trust-tools=')
        } else if (req.workspacePolicy === 'readonly_base') {
          args.push('--trust-tools=fs_read')
        } else {
          // Trust local file/shell tools only; block external MCP tools.
          args.push('--trust-tools=fs_read,fs_write,execute_bash')
        }
      } else if (req.workspacePolicy === 'readonly_base' || req.workspacePolicy === 'none') {
        args.push('--trust-tools=fs_read')
      } else {
        args.push('--trust-all-tools')
      }
      if (req.model) {
        args.push('--model', req.model)
      }
      // Verified on kiro-cli 3.2.1: `auto` reports no effort; other models accept `--effort` and gracefully warn if unsupported.
      if (req.effort && req.model !== 'auto') {
        args.push('--effort', req.effort)
      }
      if (process.platform === 'win32' && req.promptText.length > MAX_WINDOWS_INLINE_PROMPT_CHARS) {
        return { command: 'kiro-cli', args, stdinText: req.promptText }
      }
      args.push(req.promptText)
      return { command: 'kiro-cli', args }
    },
    parseLine(stream, line) {
      if (stream !== 'stdout' || !line.startsWith('{')) {
        return null
      }
      try {
        const evt = JSON.parse(line) as {
          sessionId?: string
          data?: { sessionId?: string; text?: string }
          usage?: {
            inputTokens?: number
            outputTokens?: number
            input_tokens?: number
            output_tokens?: number
            cacheReadInputTokens?: number
            cached_input_tokens?: number
            contextWindow?: number
            context_window?: number
          }
        }
        const sessionId = evt.sessionId ?? evt.data?.sessionId
        if (sessionId || evt.data?.text || evt.usage) {
          const inTok = evt.usage?.inputTokens ?? evt.usage?.input_tokens
          const outTok = evt.usage?.outputTokens ?? evt.usage?.output_tokens
          const cachedTok = evt.usage?.cacheReadInputTokens ?? evt.usage?.cached_input_tokens
          const ctxWin = evt.usage?.contextWindow ?? evt.usage?.context_window
          return {
            isProtocolEvent: true,
            ...(sessionId ? { sessionId } : {}),
            ...(evt.data?.text ? { assistantText: evt.data.text } : {}),
            ...(evt.usage
              ? {
                  usage: {
                    inputTokens: typeof inTok === 'number' ? inTok : null,
                    outputTokens: typeof outTok === 'number' ? outTok : null,
                    cachedInputTokens: typeof cachedTok === 'number' ? cachedTok : null,
                    contextUsedTokens: typeof inTok === 'number' ? inTok : null,
                    ...(typeof ctxWin === 'number' ? { contextWindowTokens: ctxWin } : {})
                  }
                }
              : {})
          }
        }
      } catch {
        // Ignore malformed JSON
      }
      return null
    }
  }
}
