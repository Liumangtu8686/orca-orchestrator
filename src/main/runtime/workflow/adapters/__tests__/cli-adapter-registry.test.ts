import { describe, expect, it } from 'vitest'
import { CliAdapterRegistry } from '../cli-adapter-registry'
import type { CliAdapterRunRequest } from '../cli-adapter-types'

function makeRequest(overrides: Partial<CliAdapterRunRequest> = {}): CliAdapterRunRequest {
  return {
    executionId: 'exec_test_1',
    cliId: 'codex',
    customCommandRef: null,
    mode: 'dag_workflow',
    isFollowUpTurn: false,
    nativeSessionId: null,
    model: 'gpt-6-luna',
    effort: 'xhigh',
    cwd: 'D:\\tmp\\wt',
    workspacePolicy: 'isolated_worktree',
    promptText: 'Review auth module',
    turnTimeoutMs: 60_000,
    hardDeadlineMs: Date.now() + 120_000,
    onLogChunk: () => undefined,
    ...overrides
  }
}

describe('CliAdapterRegistry model & effort argument passthrough', () => {
  const registry = new CliAdapterRegistry()

  it('passes -m and -c model_reasoning_effort for codex initial and resume turns', () => {
    const adapter = registry.resolve('codex', null)!
    const initial = adapter.buildCommand(makeRequest({ model: 'gpt-6.3', effort: 'high' }))
    expect(initial.command).toBe('codex')
    expect(initial.args).toContain('-m')
    expect(initial.args).toContain('gpt-6.3')
    expect(initial.args).toContain('-c')
    expect(initial.args).toContain('model_reasoning_effort="high"')

    const resumed = adapter.buildCommand(
      makeRequest({
        mode: 'single_chat',
        isFollowUpTurn: true,
        nativeSessionId: 'thr_123',
        workspacePolicy: 'none',
        model: 'gpt-6-luna',
        effort: 'xhigh'
      })
    )
    expect(resumed.args.slice(0, 2)).toEqual(['exec', 'resume'])
    expect(resumed.args).toContain('-m')
    expect(resumed.args).toContain('gpt-6-luna')
    expect(resumed.args).toContain('model_reasoning_effort="xhigh"')
    expect(resumed.args).toContain('thr_123')
  })

  it('passes --model and --effort for agy with inline --print=<prompt>', () => {
    const adapter = registry.resolve('agy', null)!
    const spec = adapter.buildCommand(
      makeRequest({
        cliId: 'agy',
        model: 'gemini-3.5-pro',
        effort: 'xhigh',
        workspacePolicy: 'readonly_base',
        promptText: 'Audit security'
      })
    )
    expect(spec.command).toBe('agy')
    expect(spec.args).toContain('--mode')
    expect(spec.args).toContain('plan')
    expect(spec.args).toContain('--model')
    expect(spec.args).toContain('gemini-3.5-pro')
    expect(spec.args).toContain('--effort')
    expect(spec.args).toContain('xhigh')
    expect(spec.args).toContain('--print=Audit security')
  })

  it('passes --model and --effort for kiro non-auto models and omits --effort for auto', () => {
    const adapter = registry.resolve('kiro', null)!
    const sonnet = adapter.buildCommand(
      makeRequest({
        cliId: 'kiro',
        model: 'claude-sonnet-4.5',
        effort: 'high',
        workspacePolicy: 'readonly_base'
      })
    )
    expect(sonnet.command).toBe('kiro-cli')
    expect(sonnet.args).toContain('--model')
    expect(sonnet.args).toContain('claude-sonnet-4.5')
    expect(sonnet.args).toContain('--effort')
    expect(sonnet.args).toContain('high')
    expect(sonnet.args).toContain('--trust-tools=fs_read')

    const autoSpec = adapter.buildCommand(
      makeRequest({
        cliId: 'kiro',
        model: 'auto',
        effort: 'high'
      })
    )
    expect(autoSpec.args).toContain('--model')
    expect(autoSpec.args).toContain('auto')
    expect(autoSpec.args).not.toContain('--effort')
  })
})
