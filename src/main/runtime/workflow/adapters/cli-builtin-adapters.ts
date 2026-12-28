import { resolve } from 'node:path'
import type { CliAdapter } from './cli-adapter-types'

// Windows CreateProcess command-line hard cap is 32,767 UTF-16 code units; leave generous margin for flags & path.
const MAX_WINDOWS_INLINE_PROMPT_CHARS = 24_000

function clampInlineArgForPlatform(promptText: string): string {
  if (process.platform !== 'win32' || promptText.length <= MAX_WINDOWS_INLINE_PROMPT_CHARS) {
    return promptText
  }
  const suffix = '\n\n[Truncated to fit Windows command-line length limit]'
  return `${promptText.slice(0, MAX_WINDOWS_INLINE_PROMPT_CHARS - suffix.length)}${suffix}`
}

function normalizeExtraReadonlyDirs(cwd: string, dirs?: readonly string[]): string[] {
  if (!dirs || dirs.length === 0) {
    return []
  }
  const normKey = (p: string): string => {
    const abs = resolve(p)
    return process.platform === 'win32' ? abs.toLowerCase() : abs
  }
  const seen = new Set<string>([normKey(cwd)])
  const out: string[] = []
  for (const raw of dirs) {
    const trimmed = raw.trim()
    if (!trimmed) {
      continue
    }
    const key = normKey(trimmed)
    if (!seen.has(key)) {
      seen.add(key)
      out.push(trimmed)
    }
  }
  return out
}

export function createCodexAdapter(): CliAdapter {
  return {
    id: 'codex',
    supportsReadonly: true,
    supportsStructuredStream: true,
    supportsNativeSession: true,
    buildCommand(req) {
      if (req.plannerMode) {
        const args = [
          'exec',
          '-C',
          req.cwd,
          '-s',
          'read-only',
          '--ephemeral',
          '--ignore-user-config',
          '-c',
          'mcp_servers={}',
          '--json',
          '--skip-git-repo-check'
        ]
        if (req.model) {
          args.push('-m', req.model)
        }
        if (req.effort) {
          args.push('-c', `model_reasoning_effort="${req.effort}"`)
        }
        args.push('-')
        return { command: 'codex', args, stdinText: req.promptText }
      }
      const isReadonly = req.workspacePolicy === 'readonly_base' || req.workspacePolicy === 'none'
      const mcpDisabled = req.mcpPolicy === 'disabled'
      const effectiveModel = req.model ?? (mcpDisabled ? 'gpt-6-luna' : null)
      const effectiveEffort = req.effort ?? (mcpDisabled ? 'medium' : null)
      const injectedMcpArgs = !mcpDisabled && req.codexMcpArgs?.length ? req.codexMcpArgs : []
      if (req.mode === 'single_chat' && req.isFollowUpTurn && req.nativeSessionId) {
        const args = [
          'exec',
          'resume',
          '-c',
          'approval_policy="never"',
          '--json',
          '--skip-git-repo-check'
        ]
        if (isReadonly) {
          args.push('-c', 'sandbox_mode="read-only"')
        }
        if (mcpDisabled) {
          args.push('--ignore-user-config', '-c', 'mcp_servers={}')
        } else if (injectedMcpArgs.length > 0) {
          args.push(...injectedMcpArgs)
        }
        if (effectiveModel) {
          args.push('-m', effectiveModel)
        }
        if (effectiveEffort) {
          args.push('-c', `model_reasoning_effort="${effectiveEffort}"`)
        }
        args.push(req.nativeSessionId, '-')
        return { command: 'codex', args, stdinText: req.promptText }
      }
      const sandbox = isReadonly ? 'read-only' : 'workspace-write'
      const args = [
        'exec',
        '-C',
        req.cwd,
        '-s',
        sandbox,
        '-c',
        'approval_policy="never"',
        '--json',
        '--skip-git-repo-check'
      ]
      // Only pass --add-dir when sandbox is strictly read-only so writable isolation is never weakened.
      if (isReadonly && req.readonlyDirs?.length) {
        for (const dir of normalizeExtraReadonlyDirs(req.cwd, req.readonlyDirs)) {
          args.push('--add-dir', dir)
        }
      }
      // Keep DAG executions ephemeral; persist single_chat threads for native multi-turn resume.
      if (req.mode !== 'single_chat') {
        args.push('--ephemeral')
      }
      if (mcpDisabled) {
        args.push('--ignore-user-config', '-c', 'mcp_servers={}')
      } else if (injectedMcpArgs.length > 0) {
        args.push(...injectedMcpArgs)
      }
      if (effectiveModel) {
        args.push('-m', effectiveModel)
      }
      if (effectiveEffort) {
        args.push('-c', `model_reasoning_effort="${effectiveEffort}"`)
      }
      args.push('-')
      return { command: 'codex', args, stdinText: req.promptText }
    },
    parseLine(stream, line) {
      if (stream !== 'stdout' || !line.startsWith('{')) {
        return null
      }
      try {
        const evt = JSON.parse(line) as {
          type?: string
          thread_id?: string
          item?: { type?: string; text?: string }
          usage?: {
            input_tokens?: number
            output_tokens?: number
            cached_input_tokens?: number
            context_window?: number
          }
        }
        if (evt.type === 'thread.started' && typeof evt.thread_id === 'string' && evt.thread_id) {
          return { isProtocolEvent: true, sessionId: evt.thread_id }
        }
        if (evt.type === 'item.completed' && evt.item?.type === 'agent_message' && evt.item.text) {
          return { isProtocolEvent: true, assistantText: evt.item.text }
        }
        if (evt.type === 'turn.completed' && evt.usage) {
          const inputTokens =
            typeof evt.usage.input_tokens === 'number' ? evt.usage.input_tokens : null
          const outputTokens =
            typeof evt.usage.output_tokens === 'number' ? evt.usage.output_tokens : null
          const cachedInputTokens =
            typeof evt.usage.cached_input_tokens === 'number' ? evt.usage.cached_input_tokens : null
          const contextWindowTokens =
            typeof evt.usage.context_window === 'number' ? evt.usage.context_window : null
          return {
            isProtocolEvent: true,
            usage: {
              inputTokens,
              outputTokens,
              cachedInputTokens,
              contextUsedTokens: inputTokens,
              ...(contextWindowTokens !== null ? { contextWindowTokens } : {})
            }
          }
        }
        if (
          evt.type === 'turn.started' ||
          evt.type === 'turn.completed' ||
          evt.type === 'item.started' ||
          evt.type === 'item.completed' ||
          evt.type === 'thread.started'
        ) {
          return { isProtocolEvent: true }
        }
      } catch {
        // Ignore non-JSON lines
      }
      return null
    }
  }
}

const AGY_PLANNER_DENY_SETTINGS = JSON.stringify({
  toolPermission: 'strict',
  allowNonWorkspaceAccess: false,
  permissions: {
    allow: [],
    ask: [],
    deny: [
      'read_file(*)',
      'write_file(*)',
      'command(*)',
      'mcp(*)',
      'read_url(*)',
      'execute_url(*)',
      'unsandboxed(*)'
    ]
  }
})

const AGY_MCP_DENY_SETTINGS = JSON.stringify({
  permissions: {
    deny: ['mcp(*)']
  }
})

export function createAgyAdapter(): CliAdapter {
  return {
    id: 'agy',
    supportsReadonly: true,
    supportsStructuredStream: true,
    supportsNativeSession: true,
    buildCommand(req) {
      const mcpDisabled = req.mcpPolicy === 'disabled'
      const mode =
        req.plannerMode || req.workspacePolicy === 'readonly_base' || req.workspacePolicy === 'none'
          ? 'plan'
          : 'auto'
      const args = ['--output-format', 'stream-json', '--mode', mode]
      if (!req.plannerMode && mode === 'plan' && req.readonlyDirs?.length) {
        for (const dir of normalizeExtraReadonlyDirs(req.cwd, req.readonlyDirs)) {
          args.push('--add-dir', dir)
        }
      }
      if (req.plannerMode) {
        args.push('--disable-slash-commands', '--settings', AGY_PLANNER_DENY_SETTINGS)
      } else if (mcpDisabled) {
        args.push('--disable-slash-commands', '--settings', AGY_MCP_DENY_SETTINGS)
      }
      if (req.mode === 'single_chat' && req.isFollowUpTurn && req.nativeSessionId) {
        args.push('--conversation', req.nativeSessionId)
      }
      if (req.model) {
        args.push('--model', req.model)
      }
      if (req.effort) {
        args.push('--effort', req.effort)
      }
      // Verified on agy 1.5.4: --print requires inline value (--print=<prompt>); clamp on win32 to stay within 32 KiB CreateProcess limit.
      args.push(`--print=${clampInlineArgForPlatform(req.promptText)}`)
      return { command: 'agy', args }
    },
    parseLine(_stream, line) {
      const lower = line.toLowerCase()
      if (
        lower.includes('waiting for authentication') ||
        lower.includes('please sign in') ||
        lower.includes('accounts.google.com/o/oauth2')
      ) {
        return {
          authBlocked: 'Antigravity CLI requires interactive sign-in before headless execution.'
        }
      }
      if (line.startsWith('{')) {
        try {
          const evt = JSON.parse(line) as {
            event?: string
            text?: string
            result?:
              | string
              | {
                  conversation_id?: string
                  response?: string
                  text?: string
                  content?: string
                  denied_actions?: Array<{ action?: string; display_name?: string }>
                  usage?: {
                    input_tokens?: number
                    output_tokens?: number
                    cache_read_tokens?: number
                    cached_input_tokens?: number
                    contextWindowTokens?: number
                  }
                }
            step_update?: {
              conversation_id?: string
              step_type?: string
              response?: string
              text?: string
              content?: string
              message?: { content?: string; text?: string }
              usage?: {
                input_tokens?: number
                output_tokens?: number
                cache_read_tokens?: number
                cached_input_tokens?: number
                contextWindowTokens?: number
              }
            }
            content?: string
            conversation_id?: string
            conversationId?: string
            session_id?: string
            usage?: {
              input_tokens?: number
              output_tokens?: number
              cache_read_tokens?: number
              cached_input_tokens?: number
              promptTokenCount?: number
              candidatesTokenCount?: number
              cachedContentTokenCount?: number
              contextWindowTokens?: number
            }
          }
          const resultObj = evt.result && typeof evt.result === 'object' ? evt.result : undefined
          const stepObj =
            evt.step_update && typeof evt.step_update === 'object' ? evt.step_update : undefined
          const sessionId =
            evt.conversation_id ??
            evt.conversationId ??
            evt.session_id ??
            resultObj?.conversation_id ??
            stepObj?.conversation_id
          const isProtocolResult =
            Boolean(resultObj) &&
            (evt.event === 'result' ||
              'conversation_id' in evt ||
              'conversationId' in evt ||
              'conversation_id' in (resultObj ?? {}) ||
              'denied_actions' in (resultObj ?? {}))
          const isProtocolStep =
            Boolean(stepObj) &&
            (evt.event === 'step_update' ||
              (typeof stepObj?.step_type === 'string' &&
                ('conversation_id' in stepObj ||
                  'conversation_id' in evt ||
                  'step_index' in stepObj)))
          const isAgyEvent =
            evt.event === 'init' ||
            evt.event === 'step_update' ||
            evt.event === 'result' ||
            isProtocolStep ||
            isProtocolResult ||
            Boolean(sessionId)

          if (!isAgyEvent) {
            return null
          }

          let text: string | undefined
          if (evt.event === 'init') {
            text = undefined
          } else if (isProtocolResult && resultObj) {
            text =
              (typeof resultObj.response === 'string' && resultObj.response) ||
              (typeof resultObj.text === 'string' && resultObj.text) ||
              (typeof resultObj.content === 'string' && resultObj.content) ||
              undefined
          } else if (isProtocolStep && stepObj) {
            const isAssistantStep =
              stepObj.step_type === 'agent_response' ||
              stepObj.step_type === 'assistant' ||
              stepObj.step_type === 'message'
            if (isAssistantStep) {
              text =
                (typeof stepObj.response === 'string' && stepObj.response) ||
                (typeof stepObj.text === 'string' && stepObj.text) ||
                (typeof stepObj.content === 'string' && stepObj.content) ||
                (typeof stepObj.message?.content === 'string' && stepObj.message.content) ||
                (typeof stepObj.message?.text === 'string' && stepObj.message.text) ||
                undefined
            }
          } else {
            text =
              (typeof evt.result === 'string' ? evt.result : undefined) ?? evt.text ?? evt.content
          }

          const deniedActions: string[] = []
          if (Array.isArray(resultObj?.denied_actions)) {
            for (const item of resultObj.denied_actions) {
              const label =
                (typeof item?.display_name === 'string' && item.display_name) ||
                (typeof item?.action === 'string' && item.action) ||
                ''
              if (label && !deniedActions.includes(label)) {
                deniedActions.push(label)
              }
            }
          }

          const usageSrc = resultObj?.usage ?? stepObj?.usage ?? evt.usage
          const inputTokens =
            usageSrc?.input_tokens ??
            (usageSrc && 'promptTokenCount' in usageSrc ? usageSrc.promptTokenCount : undefined)
          const outputTokens =
            usageSrc?.output_tokens ??
            (usageSrc && 'candidatesTokenCount' in usageSrc
              ? usageSrc.candidatesTokenCount
              : undefined)
          const cachedInputTokens =
            usageSrc?.cached_input_tokens ??
            usageSrc?.cache_read_tokens ??
            (usageSrc && 'cachedContentTokenCount' in usageSrc
              ? usageSrc.cachedContentTokenCount
              : undefined)
          const contextWindowTokens = usageSrc?.contextWindowTokens
          if (
            isAgyEvent ||
            sessionId ||
            deniedActions.length > 0 ||
            (typeof text === 'string' && text.trim()) ||
            typeof inputTokens === 'number' ||
            typeof outputTokens === 'number'
          ) {
            return {
              ...(isAgyEvent || sessionId || deniedActions.length > 0
                ? { isProtocolEvent: true }
                : {}),
              ...(typeof sessionId === 'string' && sessionId ? { sessionId } : {}),
              ...(typeof text === 'string' && text.trim() ? { assistantText: text } : {}),
              ...(deniedActions.length > 0 ? { deniedActions } : {}),
              ...(typeof inputTokens === 'number' || typeof outputTokens === 'number'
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
        } catch {
          // Ignore malformed JSON
        }
      }
      return null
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
