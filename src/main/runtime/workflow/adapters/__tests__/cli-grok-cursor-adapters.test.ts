import { describe, expect, it } from 'vitest'
import { cleanStructuredStreamText } from '../../../../../shared/workflow/workflow-output-sanitizer'
import { CliAdapterRegistry } from '../cli-adapter-registry'
import type { CliAdapterRunRequest } from '../cli-adapter-types'
import { parseCursorStyleStreamJsonLine } from '../cli-grok-cursor-adapters'
import { parseCursorModelListing, parseGrokModelListing } from '../cli-model-probe'
import { CliRadarService } from '../cli-radar-service'
import { resolveEffectivePlannerModel } from '../../engine/workflow-planner-prefs'
import type { CliRadarEntry } from '../../../../../shared/workflow/workflow-types'

function makeRequest(overrides: Partial<CliAdapterRunRequest> = {}): CliAdapterRunRequest {
  return {
    executionId: 'exec_phase6c_1',
    cliId: 'grok',
    customCommandRef: null,
    mode: 'dag_workflow',
    isFollowUpTurn: false,
    nativeSessionId: null,
    model: 'grok-4.7',
    effort: 'medium',
    cwd: 'D:\\tmp\\wt',
    workspacePolicy: 'isolated_worktree',
    readonlyDirs: ['D:\\tmp\\main-repo'],
    promptText: '第一行：中文任务\n第二行：请执行检查',
    turnTimeoutMs: 60_000,
    hardDeadlineMs: Date.now() + 120_000,
    onLogChunk: () => undefined,
    ...overrides
  }
}

describe('Phase 6C Grok & Cursor CLI adapters', () => {
  const registry = new CliAdapterRegistry()

  it('builds strict read-only, writable, planner, and resume commands for grok', () => {
    const adapter = registry.resolve('grok', null)!
    expect(adapter).not.toBeNull()
    expect(adapter.supportsReadonly).toBe(true)
    expect(adapter.supportsNativeSession).toBe(true)

    const readonlySpec = adapter.buildCommand(
      makeRequest({
        cliId: 'grok',
        workspacePolicy: 'readonly_base',
        effort: 'max'
      })
    )
    expect(readonlySpec.command).toBe('grok')
    expect(readonlySpec.stdinText).toContain('第一行：中文任务')
    expect(readonlySpec.args).toContain('--tools')
    expect(readonlySpec.args).toContain('Read,Grep,Glob')
    expect(readonlySpec.args).toContain('--deny')
    expect(readonlySpec.args).toContain('Bash,Edit,Write')
    expect(readonlySpec.args).toContain('--permission-mode')
    expect(readonlySpec.args).toContain('default')
    expect(readonlySpec.args).not.toContain('--add-dir')
    expect(readonlySpec.args).not.toContain('D:\\tmp\\main-repo')
    expect(readonlySpec.args).toContain('--include-partial-messages')
    expect(readonlySpec.args).toContain('--reasoning-effort')
    expect(readonlySpec.args).toContain('xhigh')
    expect(readonlySpec.args).not.toContain('--always-approve')

    const writeSpec = adapter.buildCommand(
      makeRequest({
        cliId: 'grok',
        workspacePolicy: 'isolated_worktree',
        effort: 'high'
      })
    )
    expect(writeSpec.args).toContain('--always-approve')
    expect(writeSpec.args).not.toContain('--add-dir')
    expect(writeSpec.args).toContain('--no-memory')

    const plannerSpec = adapter.buildCommand(
      makeRequest({
        cliId: 'grok',
        plannerMode: true,
        workspacePolicy: 'none'
      })
    )
    expect(plannerSpec.args).toContain('--disable-web-search')
    expect(plannerSpec.args).not.toContain('--always-approve')
    expect(plannerSpec.args).not.toContain('--add-dir')

    const resumeSpec = adapter.buildCommand(
      makeRequest({
        cliId: 'grok',
        mode: 'single_chat',
        isFollowUpTurn: true,
        nativeSessionId: 'sess-grok-1',
        workspacePolicy: 'none'
      })
    )
    expect(resumeSpec.args).toContain('-r')
    expect(resumeSpec.args).toContain('sess-grok-1')
    expect(resumeSpec.args).not.toContain('--no-memory')
    expect(resumeSpec.args).not.toContain('--always-approve')
  })

  it('builds strict read-only, writable, and resume commands for cursor without --effort', () => {
    const adapter = registry.resolve('cursor', null)!
    expect(adapter).not.toBeNull()
    expect(adapter.supportsReadonly).toBe(true)
    expect(adapter.supportsNativeSession).toBe(true)

    const readonlySpec = adapter.buildCommand(
      makeRequest({
        cliId: 'cursor',
        model: 'claude-sonnet-5-thinking-high',
        effort: 'high',
        workspacePolicy: 'readonly_base'
      })
    )
    expect(readonlySpec.command).toBe(
      process.platform === 'win32' ? 'cursor-agent.cmd' : 'cursor-agent'
    )
    expect(readonlySpec.stdinText).toContain('第一行：中文任务')
    expect(readonlySpec.args).toContain('--mode')
    expect(readonlySpec.args).toContain('ask')
    expect(readonlySpec.args).toContain('--trust')
    expect(readonlySpec.args).toContain('--workspace')
    expect(readonlySpec.args).toContain('D:\\tmp\\wt')
    expect(readonlySpec.args).toContain('--add-dir')
    expect(readonlySpec.args).toContain('D:\\tmp\\main-repo')
    expect(readonlySpec.args).toContain('--model')
    expect(readonlySpec.args).toContain('claude-sonnet-5-thinking-high')
    expect(readonlySpec.args).not.toContain('--force')
    expect(readonlySpec.args).not.toContain('--effort')
    expect(readonlySpec.args).not.toContain('--reasoning-effort')

    const writeSpec = adapter.buildCommand(
      makeRequest({
        cliId: 'cursor',
        model: 'auto',
        workspacePolicy: 'isolated_worktree'
      })
    )
    expect(writeSpec.args).toContain('--force')
    expect(writeSpec.args).not.toContain('--mode')
    expect(writeSpec.args).not.toContain('--add-dir')

    const resumeSpec = adapter.buildCommand(
      makeRequest({
        cliId: 'cursor',
        mode: 'single_chat',
        isFollowUpTurn: true,
        nativeSessionId: 'sess-cursor-1',
        workspacePolicy: 'none'
      })
    )
    expect(resumeSpec.args).toContain('--resume')
    expect(resumeSpec.args).toContain('sess-cursor-1')
    expect(resumeSpec.args).toContain('--mode')
    expect(resumeSpec.args).toContain('ask')
  })

  it('parses stream-json events without leaking thinking/user text and captures fallback/error', () => {
    const initParsed = parseCursorStyleStreamJsonLine(
      'Grok',
      'stdout',
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sid-1' })
    )
    expect(initParsed).toEqual({ isProtocolEvent: true, sessionId: 'sid-1' })

    const thinkingParsed = parseCursorStyleStreamJsonLine(
      'Grok',
      'stdout',
      JSON.stringify({
        type: 'thinking',
        subtype: 'delta',
        text: 'internal reasoning',
        session_id: 'sid-1'
      })
    )
    expect(thinkingParsed).toEqual({ isProtocolEvent: true, sessionId: 'sid-1' })

    const userParsed = parseCursorStyleStreamJsonLine(
      'Cursor',
      'stdout',
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'secret prompt' }] },
        session_id: 'sid-1'
      })
    )
    expect(userParsed).toEqual({ isProtocolEvent: true, sessionId: 'sid-1' })

    const assistantParsed = parseCursorStyleStreamJsonLine(
      'Cursor',
      'stdout',
      JSON.stringify({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: '收到中文' }] },
        session_id: 'sid-1'
      })
    )
    expect(assistantParsed).toEqual({
      isProtocolEvent: true,
      sessionId: 'sid-1',
      assistantText: '收到中文'
    })
    const partialChunk = parseCursorStyleStreamJsonLine(
      'Grok',
      'stdout',
      JSON.stringify({
        type: 'assistant',
        timestamp_ms: 10,
        message: { content: [{ type: 'text', text: ' bubble' }] }
      })
    )
    expect(partialChunk?.assistantPartial).toBe(true)
    expect(partialChunk?.assistantText).toBe(' bubble')
    const wholeChunk = parseCursorStyleStreamJsonLine(
      'Grok',
      'stdout',
      JSON.stringify({
        type: 'assistant',
        timestamp_ms: 11,
        model_call_id: 'call_1',
        message: { content: [{ type: 'text', text: '先看' }] }
      })
    )
    expect(wholeChunk?.assistantPartial).toBeUndefined()
    expect(wholeChunk?.assistantText).toBe('先看')

    const resultParsed = parseCursorStyleStreamJsonLine(
      'Cursor',
      'stdout',
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: '收到中文',
        session_id: 'sid-1',
        usage: { inputTokens: 500, outputTokens: 20, cacheReadTokens: 300 }
      })
    )
    expect(resultParsed?.assistantText).toBeUndefined()
    expect(resultParsed?.fallbackAssistantText).toBe('收到中文')
    expect(resultParsed?.usage).toEqual({
      inputTokens: 500,
      outputTokens: 20,
      cachedInputTokens: 300,
      contextUsedTokens: 500
    })

    const errParsed = parseCursorStyleStreamJsonLine(
      'Grok',
      'stdout',
      JSON.stringify({
        type: 'result',
        subtype: 'error',
        is_error: true,
        result: 'Rate limit exceeded',
        session_id: 'sid-1'
      })
    )
    expect(errParsed?.protocolError).toBe('Rate limit exceeded')

    // Prose mentioning "not logged in" inside user/assistant JSON must NOT trip authBlocked.
    const userAuthText = parseCursorStyleStreamJsonLine(
      'Grok',
      'stdout',
      JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'Fix bug: user sees not logged in' }]
        },
        session_id: 'sid-1'
      })
    )
    expect(userAuthText).toEqual({ isProtocolEvent: true, sessionId: 'sid-1' })

    const assistantAuthText = parseCursorStyleStreamJsonLine(
      'Cursor',
      'stdout',
      JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Handle authentication required errors gracefully.' }]
        },
        session_id: 'sid-1'
      })
    )
    expect(assistantAuthText?.authBlocked).toBeUndefined()
    expect(assistantAuthText?.assistantText).toContain('authentication required')

    const toolCallEvent = parseCursorStyleStreamJsonLine(
      'Grok',
      'stdout',
      JSON.stringify({ type: 'tool_call', name: 'Read', session_id: 'sid-1' })
    )
    expect(toolCallEvent).toEqual({ isProtocolEvent: true, sessionId: 'sid-1' })

    const stderrAuth = parseCursorStyleStreamJsonLine('Cursor', 'stderr', 'Error: not logged in')
    expect(stderrAuth?.authBlocked).toBeTruthy()

    const cleaned = cleanStructuredStreamText(
      [
        JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sid-1' }),
        JSON.stringify({
          type: 'user',
          message: { role: 'user', content: [{ type: 'text', text: 'user prompt' }] },
          session_id: 'sid-1'
        }),
        JSON.stringify({
          type: 'thinking',
          subtype: 'delta',
          text: 'secret thought',
          session_id: 'sid-1'
        }),
        JSON.stringify({
          type: 'assistant',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Final Answer' }] },
          session_id: 'sid-1'
        })
      ].join('\n')
    )
    expect(cleaned).toBe('Final Answer')
  })

  it('parses real grok and cursor-agent model listings and strips zero-width chars', () => {
    const grokOut = [
      'You are logged in with grok.com.',
      '',
      'Default model: grok-4.7',
      '',
      'Available models:',
      '  * grok-4.7 (default)',
      '  - grok-4.7-build-fast',
      '  - grok-4.6',
      '  - grok-4.5'
    ].join('\n')
    const grokParsed = parseGrokModelListing(grokOut)
    expect(grokParsed.defaultModel).toBe('grok-4.7')
    expect(grokParsed.models.map((m) => m.id)).toEqual([
      'grok-4.7',
      'grok-4.7-build-fast',
      'grok-4.6',
      'grok-4.5'
    ])

    const cursorOut = [
      'Available models',
      '',
      'auto - Auto (current, default)',
      'grok-4.7-low-fast - Grok 4.7 Low Fast\u200B\u200B',
      'claude-sonnet-5-thinking-high - Claude Sonnet 5 1M Thinking',
      '',
      'Tip: use --model <id> to switch.'
    ].join('\n')
    const cursorParsed = parseCursorModelListing(cursorOut)
    expect(cursorParsed.defaultModel).toBe('auto')
    expect(cursorParsed.models.map((m) => ({ id: m.id, label: m.label }))).toEqual([
      { id: 'auto', label: 'Auto' },
      { id: 'grok-4.7-low-fast', label: 'Grok 4.7 Low Fast' },
      { id: 'claude-sonnet-5-thinking-high', label: 'Claude Sonnet 5 1M Thinking' }
    ])
  })

  it('includes grok and cursor in planner model resolution', () => {
    const makeCli = (id: string, defaultModel: string): CliRadarEntry => ({
      id,
      name: id,
      primary: true,
      installed: true,
      online: true,
      status: 'online',
      command: id,
      executable: id,
      version: '1.0.0',
      authDetail: 'ok',
      capabilitiesSource: 'declared_profile',
      capabilities: {
        nonInteractive: true,
        streamingJson: true,
        readonlySupported: true,
        interruptVerified: false
      },
      adapterRegistered: true,
      latencyMs: 10,
      availableModels: [{ id: defaultModel, label: defaultModel }],
      defaultModel,
      supportedEfforts: id === 'grok' ? ['low', 'medium', 'high', 'xhigh'] : [],
      effortSupport: id === 'grok' ? 'full' : 'none'
    })

    const clis = [makeCli('grok', 'grok-4.7'), makeCli('cursor', 'auto')]
    const pickedGrok = resolveEffectivePlannerModel(clis, {
      cliId: 'grok',
      model: 'grok-4.7',
      effort: 'high'
    })
    expect(pickedGrok.effective).toEqual({ cliId: 'grok', model: 'grok-4.7', effort: 'high' })
    expect(pickedGrok.fallbackUsed).toBe(false)

    const pickedCursor = resolveEffectivePlannerModel(clis, {
      cliId: 'cursor',
      model: 'auto',
      effort: 'high'
    })
    expect(pickedCursor.effective).toEqual({ cliId: 'cursor', model: 'auto', effort: null })
    expect(pickedCursor.fallbackUsed).toBe(false)

    const fallbackFromMissingCodex = resolveEffectivePlannerModel(clis, {
      cliId: 'codex',
      model: 'gpt-6-luna',
      effort: 'medium'
    })
    expect(fallbackFromMissingCodex.effective?.cliId).toBe('grok')
    expect(fallbackFromMissingCodex.fallbackUsed).toBe(true)
  })

  it.skipIf(process.env.ORCA_LIVE_CLI_PROBE !== '1')(
    'live E2E probe: radar detects grok & cursor and real adapter spawns return OK',
    async () => {
      const radar = new CliRadarService(registry)
      const list = await radar.listClis(true)
      const grokEntry = list.clis.find((c) => c.id === 'grok')
      const cursorEntry = list.clis.find((c) => c.id === 'cursor')
      expect(grokEntry?.installed).toBe(true)
      expect(grokEntry?.online).toBe(true)
      expect((grokEntry?.availableModels.length ?? 0) >= 1).toBe(true)
      expect(cursorEntry?.installed).toBe(true)
      expect(cursorEntry?.online).toBe(true)
      expect((cursorEntry?.availableModels.length ?? 0) >= 1).toBe(true)

      const grokHandle = registry.spawnExecution(
        makeRequest({
          executionId: 'live_probe_grok',
          cliId: 'grok',
          model: grokEntry?.defaultModel ?? 'grok-4.7',
          effort: 'low',
          cwd: process.cwd(),
          workspacePolicy: 'none',
          readonlyDirs: undefined,
          promptText: '第一行：中文探针\n第二行：请只回复 OK，不要其他字符。',
          turnTimeoutMs: 45_000,
          hardDeadlineMs: Date.now() + 60_000
        })
      )
      const grokExit = await grokHandle.done
      expect(grokExit.exitCode).toBe(0)
      expect(grokExit.assistantSummary.trim()).toBe('OK')
      expect(grokExit.nativeSessionId).toBeTruthy()

      const cursorHandle = registry.spawnExecution(
        makeRequest({
          executionId: 'live_probe_cursor',
          cliId: 'cursor',
          model: 'auto',
          effort: null,
          cwd: process.cwd(),
          workspacePolicy: 'none',
          readonlyDirs: undefined,
          promptText: '第一行：中文探针\n第二行：请只回复 OK，不要其他字符。',
          turnTimeoutMs: 45_000,
          hardDeadlineMs: Date.now() + 60_000
        })
      )
      const cursorExit = await cursorHandle.done
      expect(cursorExit.exitCode).toBe(0)
      expect(cursorExit.assistantSummary.trim()).toBe('OK')
      expect(cursorExit.nativeSessionId).toBeTruthy()
    },
    120_000
  )
})
