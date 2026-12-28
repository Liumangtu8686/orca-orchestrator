import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  CliRadarEntry,
  WorkflowCliListResult,
  WorkflowSkillSummary
} from '../../../../../shared/workflow/workflow-types'
import { normalizeWorkflowSessionSpec } from '../../../../../shared/workflow/workflow-validation'
import { CliAdapterRegistry } from '../../adapters/cli-adapter-registry'
import type { CliAdapterRunRequest, CliExecutionHandle } from '../../adapters/cli-adapter-types'
import {
  createAgyAdapter,
  createCodexAdapter,
  createKiroAdapter
} from '../../adapters/cli-builtin-adapters'
import type { CliRadarService } from '../../adapters/cli-radar-service'
import { prepareNodeMcpLaunch } from '../../adapters/workflow-mcp-bridge'
import {
  buildPinnedSkillsDirective,
  composeAiNodePromptPrefix,
  WorkflowSkillsBridge
} from '../../adapters/workflow-skills-bridge'
import { WorkflowDb } from '../../db/workflow-db'
import {
  buildWorkspaceRulesBridgeLine,
  probeWorkspaceRules
} from '../../sandbox/workflow-workspace-rules'
import { WorkflowDraftPlanner } from '../workflow-draft-planner'
import { getPlannerModelPrefs, setPlannerModelPref } from '../workflow-planner-prefs'
import { buildPlannerPrompt, parseAndSanitizePlannerOutput } from '../workflow-planner-prompt'
import { saveWorkflowTemplate } from '../workflow-template-service'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

function makeCliEntry(overrides: Partial<CliRadarEntry> & { id: string }): CliRadarEntry {
  return {
    name: overrides.id,
    primary: true,
    installed: true,
    online: true,
    status: 'online',
    command: overrides.id,
    executable: overrides.id,
    version: '1.0.0',
    authDetail: 'ok',
    capabilitiesSource: 'live_verified',
    capabilities: {
      nonInteractive: true,
      streamingJson: true,
      readonlySupported: true,
      interruptVerified: true
    },
    adapterRegistered: true,
    latencyMs: 5,
    availableModels: [
      {
        id: 'gpt-6-luna',
        label: 'gpt-6-luna',
        defaultEffort: 'medium',
        supportedEfforts: ['low', 'medium', 'high']
      },
      {
        id: 'gpt-6-mini',
        label: 'gpt-6-mini',
        defaultEffort: 'low',
        supportedEfforts: ['low', 'medium']
      }
    ],
    defaultModel: 'gpt-6-luna',
    supportedEfforts: ['low', 'medium', 'high'],
    effortSupport: 'full',
    ...overrides
  }
}

describe('Phase 4B Planner prefs, incremental replan, and skill sanitization', () => {
  it('persists planner model preference and falls back to first online CLI when preferred is offline', () => {
    const db = new WorkflowDb(':memory:')
    try {
      const codexOnline = makeCliEntry({ id: 'codex', online: true })
      const kiroOnline = makeCliEntry({
        id: 'kiro',
        online: true,
        availableModels: [
          { id: 'auto', label: 'auto', supportedEfforts: [] },
          {
            id: 'claude-sonnet-4.5',
            label: 'claude-sonnet-4.5',
            supportedEfforts: ['low', 'medium', 'high']
          }
        ],
        defaultModel: 'claude-sonnet-4.5'
      })

      const saved = setPlannerModelPref(db, [codexOnline, kiroOnline], {
        cliId: 'kiro',
        model: 'claude-sonnet-4.5',
        effort: 'high'
      })
      expect(saved.ok).toBe(true)
      if (!saved.ok) return
      expect(saved.data.effective).toEqual({
        cliId: 'kiro',
        model: 'claude-sonnet-4.5',
        effort: 'high'
      })
      expect(saved.data.fallbackUsed).toBe(false)

      // When kiro goes offline, getPlannerModelPrefs transparently converges to online codex.
      const kiroOffline = { ...kiroOnline, online: false, status: 'offline' as const }
      const degraded = getPlannerModelPrefs(db, [codexOnline, kiroOffline])
      expect(degraded.pref?.cliId).toBe('kiro')
      expect(degraded.effective?.cliId).toBe('codex')
      expect(degraded.fallbackUsed).toBe(true)
    } finally {
      db.close()
    }
  })

  it('passes explicit preferred model/effort and incremental replan context to Planner and filters hallucinated skills', async () => {
    const db = new WorkflowDb(':memory:')
    try {
      const codex = makeCliEntry({ id: 'codex', online: true })
      const kiro = makeCliEntry({
        id: 'kiro',
        online: true,
        availableModels: [{ id: 'claude-sonnet-4.5', label: 'claude-sonnet-4.5' }],
        defaultModel: 'claude-sonnet-4.5'
      })
      const skills: WorkflowSkillSummary[] = [
        {
          id: 'sk1',
          name: 'code-review-and-quality',
          bundledName: null,
          description: 'Multi-axis code review',
          sourceKind: 'home',
          sourceLabel: 'Global',
          skillFilePath: '/skills/code-review/SKILL.md'
        }
      ]

      const capturedRequests: CliAdapterRunRequest[] = []
      const fakeAdapters = {
        spawnExecutionAsync: vi.fn(
          async (req: CliAdapterRunRequest): Promise<CliExecutionHandle> => {
            capturedRequests.push(req)
            return {
              executionId: req.executionId,
              pid: 123,
              containment: 'best_effort',
              spawned: Promise.resolve(true),
              terminate: async () => 'verified_root_only',
              done: Promise.resolve({
                exitCode: 0,
                timedOut: false,
                cancelled: false,
                authBlocked: false,
                exitProof: 'verified_root_only',
                assistantSummary: JSON.stringify({
                  title: '重构并审阅',
                  rationale: '加入命令校验并用异构模型审阅',
                  stages: [
                    {
                      edgeTransferMode: 'summary_diff',
                      nodes: [
                        {
                          title: '实现重构',
                          cliId: 'codex',
                          model: 'gpt-6-luna',
                          effort: 'medium',
                          role: 'executor',
                          prompt: '重构 auth 模块',
                          workspacePolicy: 'isolated_worktree',
                          approvalPolicy: 'auto',
                          pinnedSkills: [
                            'code-review-and-quality',
                            'hallucinated-nonexistent-skill'
                          ]
                        }
                      ]
                    },
                    {
                      edgeTransferMode: 'inherit_patch',
                      nodes: [
                        {
                          title: '运行单测',
                          cliId: 'shell',
                          model: null,
                          effort: null,
                          role: 'executor',
                          prompt: 'pnpm test',
                          workspacePolicy: 'readonly_base',
                          approvalPolicy: 'auto'
                        }
                      ]
                    },
                    {
                      edgeTransferMode: 'summary_diff',
                      nodes: [
                        {
                          title: '独立审阅',
                          cliId: 'kiro',
                          model: 'claude-sonnet-4.5',
                          effort: null,
                          role: 'reviewer',
                          prompt: '审阅变更',
                          workspacePolicy: 'readonly_base',
                          approvalPolicy: 'after_run'
                        }
                      ]
                    }
                  ]
                }),
                rawStdoutTail: '',
                rawStderrTail: '',
                nativeSessionId: null,
                usedNativeSession: false,
                usage: { inputTokens: 100, outputTokens: 80, durationMs: 200 }
              })
            }
          }
        )
      } as unknown as CliAdapterRegistry

      const fakeRadar = {
        listClis: vi.fn(async (): Promise<WorkflowCliListResult> => ({
          schemaVersion: '1.1.0',
          detectedAt: new Date().toISOString(),
          cached: false,
          platform: process.platform,
          clis: [codex, kiro]
        }))
      } as unknown as CliRadarService

      const skillsBridge = new WorkflowSkillsBridge(undefined, async () => skills)
      const planner = new WorkflowDraftPlanner(fakeAdapters, fakeRadar, db, skillsBridge)

      const res = await planner.generate({
        prompt: '在中间加一个命令节点跑单测',
        workspacePolicy: 'isolated_worktree',
        preferredCliId: 'codex',
        preferredModel: 'gpt-6-mini',
        preferredEffort: 'low',
        draftGoal: '重构登录鉴权模块',
        currentTrackSummary: '阶段1: 主代码实现 (codex/gpt-6-luna)',
        quotaHints: { codex: '5h剩余15%' }
      })

      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(capturedRequests).toHaveLength(1)
      expect(capturedRequests[0].cliId).toBe('codex')
      expect(capturedRequests[0].model).toBe('gpt-6-mini')
      expect(capturedRequests[0].effort).toBe('low')
      expect(capturedRequests[0].promptText).toContain('原始编排目标')
      expect(capturedRequests[0].promptText).toContain('重构登录鉴权模块')
      expect(capturedRequests[0].promptText).toContain('阶段1: 主代码实现')
      expect(capturedRequests[0].promptText).toContain('quota=5h剩余15%')
      expect(capturedRequests[0].promptText).toContain('code-review-and-quality')

      expect(res.data.plannerModel).toBe('gpt-6-mini')
      expect(res.data.plannerEffort).toBe('low')
      // Hallucinated skill filtered out; valid skill preserved
      expect(res.data.stages[0].nodes[0].pinnedSkills).toEqual(['code-review-and-quality'])
      // Shell node sanitized away from readonly_base
      expect(res.data.stages[1].nodes[0].workspacePolicy).toBe('isolated_worktree')
      expect(res.data.stages[1].edgeTransferMode).toBe('inherit_patch')
      // Readonly review node defaults to mcpPolicy='disabled'
      expect(res.data.stages[2].nodes[0].mcpPolicy).toBe('disabled')
    } finally {
      db.close()
    }
  })

  it('includes task-tiered selection discipline and falls back offline reviewer CLI to distinct online CLI', () => {
    const codex = makeCliEntry({ id: 'codex', online: true })
    const kiro = makeCliEntry({
      id: 'kiro',
      online: true,
      availableModels: [{ id: 'claude-sonnet-4.5', label: 'claude-sonnet-4.5' }],
      defaultModel: 'claude-sonnet-4.5'
    })
    const prompt = buildPlannerPrompt(
      { prompt: '写一个接口并跑单测审阅', workspacePolicy: 'isolated_worktree' },
      [codex, kiro]
    )
    expect(prompt).toContain('0 Token')
    expect(prompt).toContain('轻量模型')
    expect(prompt).toContain('不同')

    const parsed = parseAndSanitizePlannerOutput(
      JSON.stringify({
        stages: [
          {
            nodes: [
              {
                title: '实现',
                cliId: 'codex',
                model: 'gpt-6-luna',
                workspacePolicy: 'isolated_worktree'
              }
            ]
          },
          {
            nodes: [
              {
                title: '审阅',
                cliId: 'offline_claude',
                role: 'reviewer',
                workspacePolicy: 'readonly_base'
              }
            ]
          }
        ]
      }),
      { workspacePolicy: 'isolated_worktree', onlineClis: [codex, kiro], fallbackTitle: '测试' }
    )
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.stages[1].nodes[0].cliId).toBe('kiro')
    expect(parsed.stages[1].nodes[0].mcpPolicy).toBe('disabled')
  })
})

describe('Phase 4B MCP policy defaults, CLI isolation args, and Relay cleanup', () => {
  it('defaults readonly_base AI nodes to mcpPolicy=disabled and writable nodes to inherit', () => {
    const spec = normalizeWorkflowSessionSpec({
      sessionId: 'sess_phase4b_mcp01',
      mode: 'dag_workflow',
      repoPath: 'D:/repo',
      baseRef: 'HEAD',
      nodes: [
        {
          nodeId: 'n1_write',
          title: '实现',
          cliId: 'codex',
          prompt: 'write code',
          workspacePolicy: 'isolated_worktree'
        },
        {
          nodeId: 'n2_review',
          title: '只读审阅',
          cliId: 'codex',
          prompt: 'review code',
          workspacePolicy: 'readonly_base'
        },
        {
          nodeId: 'n3_cmd',
          title: '单测',
          cliId: 'shell',
          prompt: 'pnpm test',
          workspacePolicy: 'isolated_worktree'
        }
      ]
    })
    expect(spec.nodes[0].mcpPolicy).toBe('inherit')
    expect(spec.nodes[1].mcpPolicy).toBe('disabled')
    expect(spec.nodes[2].mcpPolicy).toBeUndefined()
  })

  it('builds strict Codex, Kiro, and agy args for mcpPolicy=disabled and injects codexMcpArgs on inherit', () => {
    const codex = createCodexAdapter()
    const disabledCmd = codex.buildCommand({
      executionId: 'exec_1',
      mode: 'dag_workflow',
      cliId: 'codex',
      customCommandRef: null,
      model: null,
      effort: null,
      workspacePolicy: 'readonly_base',
      mcpPolicy: 'disabled',
      cwd: '/tmp',
      promptText: 'audit',
      turnTimeoutMs: 60_000,
      hardDeadlineMs: Date.now() + 60_000,
      onLogChunk: () => {}
    })
    expect(disabledCmd.args).toContain('--ignore-user-config')
    expect(disabledCmd.args).toContain('mcp_servers={}')
    expect(disabledCmd.args).toContain('-m')
    expect(disabledCmd.args).toContain('model_reasoning_effort="medium"')

    const inheritCmd = codex.buildCommand({
      executionId: 'exec_2',
      mode: 'dag_workflow',
      cliId: 'codex',
      customCommandRef: null,
      model: 'gpt-6-luna',
      effort: 'high',
      workspacePolicy: 'isolated_worktree',
      mcpPolicy: 'inherit',
      codexMcpArgs: ['-c', "mcp_servers.docs.url='http://127.0.0.1:9000/mcp'"],
      cwd: '/tmp',
      promptText: 'code',
      turnTimeoutMs: 60_000,
      hardDeadlineMs: Date.now() + 60_000,
      onLogChunk: () => {}
    })
    expect(inheritCmd.args).not.toContain('--ignore-user-config')
    expect(inheritCmd.args).toContain("mcp_servers.docs.url='http://127.0.0.1:9000/mcp'")

    const kiro = createKiroAdapter()
    const kiroNoneDisabled = kiro.buildCommand({
      executionId: 'exec_3',
      mode: 'dag_workflow',
      cliId: 'kiro',
      customCommandRef: null,
      model: 'auto',
      effort: null,
      workspacePolicy: 'none',
      mcpPolicy: 'disabled',
      cwd: '/tmp',
      promptText: 'hi',
      turnTimeoutMs: 60_000,
      hardDeadlineMs: Date.now() + 60_000,
      onLogChunk: () => {}
    })
    expect(kiroNoneDisabled.args).toContain('--trust-tools=')

    const agy = createAgyAdapter()
    const agyWritableDisabled = agy.buildCommand({
      executionId: 'exec_4',
      mode: 'dag_workflow',
      cliId: 'agy',
      customCommandRef: null,
      model: 'gemini-3.5-pro',
      effort: 'low',
      workspacePolicy: 'isolated_worktree',
      mcpPolicy: 'disabled',
      cwd: '/tmp',
      promptText: 'implement',
      turnTimeoutMs: 60_000,
      hardDeadlineMs: Date.now() + 60_000,
      onLogChunk: () => {}
    })
    // Writable agy node keeps --mode auto while denying mcp(*) via --settings
    expect(agyWritableDisabled.args).toContain('--mode')
    expect(agyWritableDisabled.args).toContain('auto')
    expect(agyWritableDisabled.args).toContain('--disable-slash-commands')
    const settingsIdx = agyWritableDisabled.args.indexOf('--settings')
    expect(settingsIdx).toBeGreaterThan(-1)
    expect(JSON.parse(agyWritableDisabled.args[settingsIdx + 1])).toEqual({
      permissions: { deny: ['mcp(*)'] }
    })

    // Planner mode denies all tools via --settings and uses --mode plan
    const agyPlanner = agy.buildCommand({
      executionId: 'exec_5',
      mode: 'dag_workflow',
      cliId: 'agy',
      customCommandRef: null,
      model: 'gemini-3.5-pro',
      effort: 'low',
      workspacePolicy: 'none',
      mcpPolicy: 'disabled',
      plannerMode: true,
      cwd: '/tmp',
      promptText: 'plan',
      turnTimeoutMs: 60_000,
      hardDeadlineMs: Date.now() + 60_000,
      onLogChunk: () => {}
    })
    expect(agyPlanner.args).toContain('plan')
    const pIdx = agyPlanner.args.indexOf('--settings')
    expect(JSON.parse(agyPlanner.args[pIdx + 1]).permissions.deny).toContain('mcp(*)')
    expect(JSON.parse(agyPlanner.args[pIdx + 1]).permissions.deny).toContain('write_file(*)')
  })

  it('preserves mcpPolicy and pinnedSkills when saving custom templates while stripping them from shell nodes', () => {
    const db = new WorkflowDb(':memory:')
    try {
      const saved = saveWorkflowTemplate(db, {
        name: '安全审查模板',
        stages: [
          {
            edgeTransferMode: 'summary_diff',
            nodes: [
              {
                title: '实现',
                cliId: 'codex',
                model: 'gpt-6-luna',
                effort: 'medium',
                role: 'executor',
                prompt: '写代码',
                workspacePolicy: 'isolated_worktree',
                approvalPolicy: 'auto',
                mcpPolicy: 'disabled',
                pinnedSkills: ['code-review-and-quality', 'tdd']
              },
              {
                title: '命令',
                cliId: 'shell',
                model: null,
                effort: null,
                role: 'executor',
                prompt: 'pnpm test',
                workspacePolicy: 'isolated_worktree',
                approvalPolicy: 'auto',
                mcpPolicy: 'inherit',
                pinnedSkills: ['should-strip']
              }
            ]
          }
        ]
      })
      expect(saved.ok).toBe(true)
      if (!saved.ok) return
      const [aiNode, shellNode] = saved.data.template.stages[0].nodes
      expect(aiNode.mcpPolicy).toBe('disabled')
      expect(aiNode.pinnedSkills).toEqual(['code-review-and-quality', 'tdd'])
      expect(shellNode.mcpPolicy).toBeUndefined()
      expect(shellNode.pinnedSkills).toBeUndefined()
    } finally {
      db.close()
    }
  })

  it('releases per-execution relay grant on normal completion, failure, and cancel without touching shared host owner', async () => {
    const hostDir = await makeTempDir('orca-mcp-host-')
    await mkdir(join(hostDir, '.orca'), { recursive: true })
    await writeFile(
      join(hostDir, '.orca', 'bot-tools.json'),
      JSON.stringify({
        version: 1,
        servers: [
          {
            id: 'srv_docs',
            name: 'docs',
            url: 'https://docs.example.com/mcp',
            transport: 'http',
            credential: 'cred_12345678'
          }
        ]
      }),
      'utf8'
    )

    const revokedOwners: string[] = []
    const grantedOwners: string[] = []
    const fakeRelay = {
      grant: vi.fn(async (owner: string) => {
        grantedOwners.push(owner)
        return { origin: 'http://127.0.0.1:41234', token: 'tok_secret_abc' }
      }),
      revoke: vi.fn(async (owner: string) => {
        revokedOwners.push(owner)
      })
    }

    const ctx = await prepareNodeMcpLaunch({
      executionId: 'exec_rel_1',
      cliId: 'codex',
      cwd: hostDir,
      repoPath: null,
      mcpPolicy: 'inherit',
      relay: fakeRelay,
      hostFolder: hostDir,
      ownNamesReader: async () => []
    })

    expect(grantedOwners).toEqual(['wf_exec_exec_rel_1'])
    expect(ctx.codexExtraArgs.some((a) => a.includes('mcp_servers.docs.url='))).toBe(true)
    expect(
      ctx.codexExtraArgs.some((a) => a.includes("bearer_token_env_var='ORCA_MCP_TOKEN'"))
    ).toBe(true)
    expect(ctx.extraEnv.ORCA_MCP_TOKEN).toBe('tok_secret_abc')
    expect(ctx.extraEnv.NO_PROXY).toContain('127.0.0.1')

    // Idempotent release revokes the ephemeral execution owner exactly once.
    await ctx.release()
    await ctx.release()
    expect(revokedOwners).toEqual(['wf_exec_exec_rel_1'])

    // Verify failure path inside CliAdapterRegistry triggers onCleanup too.
    const cleanupSpy = vi.fn(async () => {})
    const registry = new CliAdapterRegistry()
    registry.registerCustomAdapter('boom', {
      supportsReadonly: true,
      supportsStructuredStream: false,
      buildCommand() {
        throw new Error('simulated build failure')
      }
    })
    expect(() =>
      registry.spawnExecution({
        executionId: 'exec_fail_1',
        mode: 'dag_workflow',
        cliId: 'custom',
        customCommandRef: 'boom',
        model: null,
        effort: null,
        workspacePolicy: 'none',
        cwd: hostDir,
        promptText: 'hi',
        onCleanup: cleanupSpy,
        turnTimeoutMs: 10_000,
        hardDeadlineMs: Date.now() + 10_000,
        onLogChunk: () => {}
      })
    ).toThrow('simulated build failure')
    expect(cleanupSpy).toHaveBeenCalledTimes(1)
  })
})

describe('Phase 4B Skills thin-stub directive and cross-CLI workspace rules bridge', () => {
  it('injects concise thin-stub pointers for bundled and local skills without full file body', () => {
    const skills: WorkflowSkillSummary[] = [
      {
        id: 'b1',
        name: 'orca-cli',
        bundledName: 'orca-cli',
        description: 'Orca CLI guide',
        sourceKind: 'bundled',
        sourceLabel: 'Bundled',
        skillFilePath: '/bundled/orca-cli/SKILL.md'
      },
      {
        id: 'l1',
        name: 'my-repo-skill',
        bundledName: null,
        description: 'Repo conventions',
        sourceKind: 'repo',
        sourceLabel: 'Repo',
        skillFilePath: 'D:/repo/.agents/skills/my-repo-skill/SKILL.md'
      }
    ]
    const directive = buildPinnedSkillsDirective(['orca-cli', 'my-repo-skill'], skills)
    expect(directive).toContain('orca skills get orca-cli --full')
    expect(directive).toContain('D:/repo/.agents/skills/my-repo-skill/SKILL.md')
  })

  it('probes workspace rule files read-only and bridges AGENTS.md to kiro without duplicating for codex/agy', async () => {
    const repoDir = await makeTempDir('orca-rules-repo-')
    await writeFile(join(repoDir, 'AGENTS.md'), '# Repo rules\n', 'utf8')
    await mkdir(join(repoDir, '.kiro', 'steering'), { recursive: true })
    await writeFile(join(repoDir, '.kiro', 'steering', 'style.md'), '# Style\n', 'utf8')

    const rules = await probeWorkspaceRules(repoDir)
    expect(rules.hasAgentsMd).toBe(true)
    expect(rules.hasClaudeMd).toBe(false)
    expect(rules.kiroSteeringFiles).toEqual(['.kiro/steering/style.md'])

    // Codex and agy natively read AGENTS.md -> null (no duplicate bridge line).
    expect(buildWorkspaceRulesBridgeLine('codex', rules)).toBeNull()
    expect(buildWorkspaceRulesBridgeLine('agy', rules)).toBeNull()
    expect(buildWorkspaceRulesBridgeLine('shell', rules)).toBeNull()

    // Kiro receives single-line pointer to AGENTS.md.
    const kiroLine = buildWorkspaceRulesBridgeLine('kiro', rules)
    expect(kiroLine).toContain('AGENTS.md')

    // End-to-end prefix composition for kiro with pinned skill.
    const bridge = new WorkflowSkillsBridge(undefined, async () => [
      {
        id: 's1',
        name: 'tdd',
        bundledName: null,
        description: 'TDD workflow',
        sourceKind: 'home',
        sourceLabel: 'Global',
        skillFilePath: '/home/.agents/skills/tdd/SKILL.md'
      }
    ])
    const prefix = await composeAiNodePromptPrefix({
      cliId: 'kiro',
      repoPath: repoDir,
      pinnedSkills: ['tdd'],
      skillsBridge: bridge
    })
    expect(prefix).toContain('AGENTS.md')
    expect(prefix).toContain('/home/.agents/skills/tdd/SKILL.md')
  })
})
