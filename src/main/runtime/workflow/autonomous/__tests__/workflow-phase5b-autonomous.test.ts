import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cleanStructuredStreamText,
  extractFinalConclusionPreview
} from '../../../../../shared/workflow/workflow-output-sanitizer'
import type {
  CliRadarEntry,
  WorkflowCliListResult
} from '../../../../../shared/workflow/workflow-types'
import { CliAdapterRegistry } from '../../adapters/cli-adapter-registry'
import type { CliAdapterRunRequest, CliExecutionHandle } from '../../adapters/cli-adapter-types'
import { createAgyAdapter } from '../../adapters/cli-builtin-adapters'
import type { CliRadarService } from '../../adapters/cli-radar-service'
import { WorkflowDb } from '../../db/workflow-db'
import { WorkflowControlService } from '../../engine/workflow-control-service'
import { WorkflowEngine } from '../../engine/workflow-engine'
import { NodeSandboxManager } from '../../sandbox/node-sandbox-manager'
import {
  buildCoordinatorDecisionPrompt,
  buildTaskCompactReceipt
} from '../autonomous-context-firewall'
import { guardAutonomousTaskRouting } from '../autonomous-routing-guard'
import { loadOrchestrationSkill } from '../orchestration-skill-loader'

const tempDirs: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

function makeFakeRadar(): CliRadarService {
  const result: WorkflowCliListResult = {
    schemaVersion: '1.1.0',
    detectedAt: '2026-01-01T00:00:00.000Z',
    cached: true,
    platform: process.platform,
    clis: [
      {
        id: 'codex',
        name: 'Codex',
        primary: true,
        installed: true,
        online: true,
        status: 'online',
        command: 'codex',
        executable: 'codex',
        version: '0.177.4',
        authDetail: 'ok',
        capabilitiesSource: 'live_verified',
        capabilities: {
          nonInteractive: true,
          streamingJson: true,
          readonlySupported: true,
          interruptVerified: true
        },
        adapterRegistered: true,
        latencyMs: 10,
        availableModels: [
          {
            id: 'gpt-5.6-luna',
            label: 'gpt-5.6-luna',
            defaultEffort: 'medium',
            supportedEfforts: ['low', 'medium', 'high']
          },
          {
            id: 'gpt-6-luna',
            label: 'gpt-6-luna',
            defaultEffort: 'medium',
            supportedEfforts: ['low', 'medium', 'high']
          },
          {
            id: 'gpt-6.3-astra',
            label: 'gpt-6.3-astra',
            defaultEffort: 'high',
            supportedEfforts: ['low', 'medium', 'high', 'xhigh']
          }
        ],
        defaultModel: 'gpt-6-luna',
        supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
        effortSupport: 'full'
      },
      {
        id: 'agy',
        name: 'Antigravity CLI',
        primary: true,
        installed: true,
        online: true,
        status: 'online',
        command: 'agy',
        executable: 'agy',
        version: '1.5.4',
        authDetail: 'ok',
        capabilitiesSource: 'live_verified',
        capabilities: {
          nonInteractive: true,
          streamingJson: true,
          readonlySupported: true,
          interruptVerified: true
        },
        adapterRegistered: true,
        latencyMs: 14,
        availableModels: [
          { id: 'gemini-4-neon', label: 'gemini-4-neon' },
          { id: 'gemini-3.5-flash', label: 'gemini-3.5-flash' },
          { id: 'gemini-3.5-pro', label: 'gemini-3.5-pro' }
        ],
        defaultModel: 'gemini-4-neon',
        supportedEfforts: ['low', 'medium', 'high'],
        effortSupport: 'full'
      },
      {
        id: 'kiro',
        name: 'Kiro',
        primary: false,
        installed: true,
        online: true,
        status: 'online',
        command: 'kiro-cli',
        executable: 'kiro-cli',
        version: '3.2.1',
        authDetail: 'ok',
        capabilitiesSource: 'live_verified',
        capabilities: {
          nonInteractive: true,
          streamingJson: true,
          readonlySupported: true,
          interruptVerified: true
        },
        adapterRegistered: true,
        latencyMs: 12,
        availableModels: [{ id: 'claude-sonnet-4.5', label: 'claude-sonnet-4.5' }],
        defaultModel: 'claude-sonnet-4.5',
        supportedEfforts: [],
        effortSupport: 'none'
      }
    ]
  }
  return {
    listClis: vi.fn(async () => result)
  } as unknown as CliRadarService
}

function makeFakeHandle(
  executionId: string,
  result: {
    exitCode?: number
    assistantSummary: string
    fullAssistantText?: string
    rawStderrTail?: string
    timedOut?: boolean
    silentTimedOut?: boolean
  }
): CliExecutionHandle {
  return {
    executionId,
    pid: 12345,
    containment: 'best_effort',
    spawned: Promise.resolve(true),
    done: Promise.resolve({
      exitCode: result.exitCode ?? 0,
      timedOut: result.timedOut ?? false,
      ...(result.silentTimedOut ? { silentTimedOut: true } : {}),
      cancelled: false,
      authBlocked: false,
      exitProof: 'verified_root_only',
      assistantSummary: result.assistantSummary,
      fullAssistantText: result.fullAssistantText ?? result.assistantSummary,
      rawStdoutTail: result.assistantSummary,
      rawStderrTail: result.rawStderrTail ?? '',
      nativeSessionId: null,
      usedNativeSession: false,
      usage: {
        inputTokens: 100,
        outputTokens: 50,
        durationMs: 120
      }
    }),
    terminate: async () => 'verified_root_only'
  }
}

async function createAutonomousHarness(opts?: { safetyValveLimit?: number }) {
  const root = await mkdtemp(join(tmpdir(), 'orca-wf-p5b-'))
  tempDirs.push(root)
  const db = new WorkflowDb(join(root, 'workflow.sqlite'))
  const sandbox = new NodeSandboxManager({
    worktreeRoot: join(root, 'wt'),
    runDataRoot: join(root, 'runs'),
    db
  })
  const adapters = new CliAdapterRegistry()
  const engine = new WorkflowEngine(db, sandbox, adapters)
  const radar = makeFakeRadar()
  const control = new WorkflowControlService(engine, radar, opts)
  return { root, db, sandbox, adapters, engine, radar, control }
}

async function waitForRunState(
  control: WorkflowControlService,
  runId: string,
  expected: string[],
  timeoutMs = 8000
) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const snap = control.readSnapshot(runId)
    if (snap && expected.includes(snap.run.state)) {
      return snap
    }
    await new Promise((r) => setTimeout(r, 25))
  }
  const last = control.readSnapshot(runId)
  throw new Error(
    `Timed out waiting for ${runId} to reach ${expected.join('/')}; got state=${last?.run.state}, auto=${last?.autonomous?.status}`
  )
}

describe('Phase 5B: Autonomous Coordinator, Context Firewall, Circuit Breakers & 0-Token Template Distiller', () => {
  it('completes dispatch -> ask_user -> reply -> dispatch -> finish loop and distills template while filtering failed nodes & ask_user', async () => {
    const { db, adapters, control } = await createAutonomousHarness()
    let coordCall = 0
    const coordinatorPrompts: string[] = []

    vi.spyOn(adapters, 'spawnExecutionAsync').mockImplementation(
      async (req: CliAdapterRunRequest) => {
        if (req.plannerMode) {
          coordCall += 1
          coordinatorPrompts.push(req.promptText)
          if (coordCall === 1) {
            return makeFakeHandle(req.executionId, {
              assistantSummary: JSON.stringify({
                action: 'dispatch',
                stepTitle: '调研并跑基线校验',
                rationale: '先并行做只读调研与 0 Token 基线命令校验',
                tasks: [
                  {
                    title: '只读调研',
                    cliId: 'codex',
                    model: 'gpt-6-luna',
                    effort: 'low',
                    role: 'reviewer',
                    prompt: '检查项目目录并输出方案要点'
                  },
                  {
                    title: '错误实验节点',
                    cliId: 'shell',
                    prompt: 'exit 1'
                  }
                ]
              })
            })
          }
          if (coordCall === 2) {
            return makeFakeHandle(req.executionId, {
              assistantSummary: JSON.stringify({
                action: 'ask_user',
                title: '需要你确认实现方案',
                question: '建议使用方案 A 还是方案 B？',
                options: ['方案 A（推荐）', '方案 B'],
                recommendedIndex: 0
              })
            })
          }
          if (coordCall === 3) {
            return makeFakeHandle(req.executionId, {
              assistantSummary: JSON.stringify({
                action: 'dispatch',
                stepTitle: '执行校验命令',
                rationale: '用户已确认方案 A，执行最终校验',
                tasks: [
                  {
                    title: '最终校验',
                    cliId: 'shell',
                    prompt: 'echo ok'
                  }
                ]
              })
            })
          }
          return makeFakeHandle(req.executionId, {
            assistantSummary: JSON.stringify({
              action: 'finish',
              summary: '已按方案 A 完成全部步骤并通过校验。',
              rationale: '目标达成'
            })
          })
        }

        // Worker node simulation
        if (req.cliId === 'shell' && req.promptText === 'exit 1') {
          return makeFakeHandle(req.executionId, {
            exitCode: 1,
            assistantSummary: '',
            rawStderrTail: 'synthetic shell failure'
          })
        }
        return makeFakeHandle(req.executionId, {
          exitCode: 0,
          assistantSummary: '调研完成：发现 2 个核心模块。',
          fullAssistantText: `RAW_GIANT_LOG_START ${'X'.repeat(12_000)} RAW_GIANT_LOG_END`
        })
      }
    )

    const created = await control.createRun({
      sessionId: 'sess_auto_loop01',
      title: '重构鉴权模块',
      mode: 'dag_workflow',
      orchestrationMode: 'autonomous',
      autonomousConfig: {
        cliId: 'codex',
        model: 'gpt-6-luna',
        effort: 'medium',
        goal: '调研鉴权模块并给出方案，确认后执行校验',
        workspacePolicy: 'none'
      },
      nodes: [],
      edges: []
    })
    expect(created.ok).toBe(true)
    if (!created.ok) {
      return
    }
    const runId = created.data.snapshot.run.runId

    const started = await control.startRun({ runId, idempotencyKey: 'start_auto_1' })
    expect(started.ok).toBe(true)

    const waitingSnap = await waitForRunState(control, runId, ['WaitingUserReply'])
    expect(waitingSnap.autonomous?.pendingQuestion?.title).toBe('需要你确认实现方案')
    expect(waitingSnap.autonomous?.pendingQuestion?.options).toEqual(['方案 A（推荐）', '方案 B'])

    // Verify sidebar run list marks WaitingUserReply properly
    const listWhileWaiting = control.listRuns({})
    const item = listWhileWaiting.runs.find((r) => r.runId === runId)
    expect(item?.waitingUserReply).toBe(true)
    expect(item?.needsAttention).toBe(true)
    expect(item?.orchestrationMode).toBe('autonomous')

    // Context firewall check: giant 12KB raw output tail must NEVER enter coordinator prompt!
    expect(coordinatorPrompts[1]).not.toContain('RAW_GIANT_LOG_END')
    expect(coordinatorPrompts[1].length).toBeLessThan(6500)
    expect(coordinatorPrompts[1]).toContain('只读调研')

    // User replies to confirmation card
    const replied = await control.replyAutonomous({
      runId,
      idempotencyKey: 'reply_auto_1',
      selectedOption: '方案 A（推荐）',
      freeText: '请保持极简'
    })
    expect(replied.ok).toBe(true)

    const doneSnap = await waitForRunState(control, runId, ['Completed'])
    expect(doneSnap.autonomous?.status).toBe('finished')
    expect(doneSnap.autonomous?.finalSummary).toContain('方案 A')
    // User reply was persisted into board ("纪要与产物")
    const board = control.getRunBoard(runId)
    expect(
      board?.entries.some((e) => e.authorLabel === '你的决定' && e.content.includes('方案 A'))
    ).toBe(true)

    // 0-Token deterministic template distiller (NO extra LLM call!)
    const coordCallsBeforeSave = coordCall
    const savedTpl = control.saveAutonomousAsTemplate({
      runId,
      name: '鉴权调研校验流'
    })
    expect(coordCall).toBe(coordCallsBeforeSave)
    expect(savedTpl.ok).toBe(true)
    if (!savedTpl.ok) {
      return
    }
    // Failed shell node ("错误实验节点") & ask_user step were filtered out!
    expect(savedTpl.data.template.stages).toHaveLength(2)
    expect(savedTpl.data.template.stages[0].nodes).toHaveLength(1)
    expect(savedTpl.data.template.stages[0].nodes[0]).toMatchObject({
      title: '只读调研',
      cliId: 'codex',
      prompt: '检查项目目录并输出方案要点'
    })
    expect(savedTpl.data.template.stages[1].nodes[0]).toMatchObject({
      title: '最终校验',
      cliId: 'shell',
      model: null,
      effort: null,
      prompt: 'echo ok'
    })
    // Readable from existing template library
    const tplList = await control.listTemplates()
    expect(tplList.templates.some((t) => t.templateId === savedTpl.data.template.templateId)).toBe(
      true
    )
    db.close()
  })

  it('trips same_error_twice circuit breaker when the same error persists across 2 consecutive failures', async () => {
    const { db, adapters, control } = await createAutonomousHarness()
    let step = 0
    vi.spyOn(adapters, 'spawnExecutionAsync').mockImplementation(
      async (req: CliAdapterRunRequest) => {
        if (req.plannerMode) {
          step += 1
          return makeFakeHandle(req.executionId, {
            assistantSummary: JSON.stringify({
              action: 'dispatch',
              stepTitle: `修复尝试 ${step}`,
              tasks: [{ title: '跑单测', cliId: 'shell', prompt: 'pnpm test' }]
            })
          })
        }
        return makeFakeHandle(req.executionId, {
          exitCode: 1,
          assistantSummary: '',
          rawStderrTail: 'TS2304: Cannot find name FooBar at 2026-01-01T00:00:00Z'
        })
      }
    )

    const created = await control.createRun({
      sessionId: 'sess_auto_err001',
      title: '同错熔断测试',
      mode: 'dag_workflow',
      orchestrationMode: 'autonomous',
      autonomousConfig: {
        cliId: 'codex',
        model: 'gpt-6-luna',
        effort: 'low',
        goal: '修复编译错误',
        workspacePolicy: 'none'
      },
      nodes: [],
      edges: []
    })
    expect(created.ok).toBe(true)
    if (!created.ok) {
      return
    }
    const runId = created.data.snapshot.run.runId
    await control.startRun({ runId, idempotencyKey: 'start_err_1' })

    const paused = await waitForRunState(control, runId, ['WaitingUserReply'])
    expect(paused.autonomous?.pendingQuestion?.breakerReason).toBe('same_error_twice')
    expect(step).toBe(2)
    db.close()
  })

  it('trips stagnant_two_steps circuit breaker when 2 consecutive steps produce no new files or conclusions', async () => {
    const { db, adapters, control } = await createAutonomousHarness()
    let step = 0
    vi.spyOn(adapters, 'spawnExecutionAsync').mockImplementation(
      async (req: CliAdapterRunRequest) => {
        if (req.plannerMode) {
          step += 1
          return makeFakeHandle(req.executionId, {
            assistantSummary: JSON.stringify({
              action: 'dispatch',
              stepTitle: `空转步 ${step}`,
              tasks: [{ title: '重复检查', cliId: 'codex', prompt: '重复检查' }]
            })
          })
        }
        return makeFakeHandle(req.executionId, {
          exitCode: 0,
          assistantSummary: '一切不变，没有任何新发现。'
        })
      }
    )

    const created = await control.createRun({
      sessionId: 'sess_auto_stag01',
      title: '空转熔断测试',
      mode: 'dag_workflow',
      orchestrationMode: 'autonomous',
      autonomousConfig: {
        cliId: 'codex',
        model: 'gpt-6-luna',
        effort: 'low',
        goal: '检查项目状态',
        workspacePolicy: 'none'
      },
      nodes: [],
      edges: []
    })
    expect(created.ok).toBe(true)
    if (!created.ok) {
      return
    }
    const runId = created.data.snapshot.run.runId
    await control.startRun({ runId, idempotencyKey: 'start_stag_1' })

    const paused = await waitForRunState(control, runId, ['WaitingUserReply'])
    expect(paused.autonomous?.pendingQuestion?.breakerReason).toBe('stagnant_two_steps')
    // Step 1 establishes initial conclusion hash, Step 2 & Step 3 have identical hash -> trips after 2 stagnant steps
    expect(step).toBe(3)
    db.close()
  })

  it('trips silent_timeout circuit breaker when a real child process produces no output past silentTimeoutMs', async () => {
    const { db, adapters, engine, control } = await createAutonomousHarness()
    engine.autonomousSilentTimeoutMs = 250
    const origSpawn = adapters.spawnExecutionAsync.bind(adapters)

    vi.spyOn(adapters, 'spawnExecutionAsync').mockImplementation(
      async (req: CliAdapterRunRequest) => {
        if (req.plannerMode) {
          return makeFakeHandle(req.executionId, {
            assistantSummary: JSON.stringify({
              action: 'dispatch',
              stepTitle: '静默卡住测试',
              tasks: [
                {
                  title: '静默命令',
                  cliId: 'shell',
                  prompt: `"${process.execPath}" -e "setTimeout(() => {}, 10000)"`
                }
              ]
            })
          })
        }
        return origSpawn(req)
      }
    )

    const created = await control.createRun({
      sessionId: 'sess_auto_sil001',
      title: '静默超时测试',
      mode: 'dag_workflow',
      orchestrationMode: 'autonomous',
      autonomousConfig: {
        cliId: 'codex',
        model: 'gpt-6-luna',
        effort: 'low',
        goal: '测试静默超时熔断',
        workspacePolicy: 'none'
      },
      nodes: [],
      edges: []
    })
    expect(created.ok).toBe(true)
    if (!created.ok) {
      return
    }
    const runId = created.data.snapshot.run.runId
    await control.startRun({ runId, idempotencyKey: 'start_sil_1' })

    const paused = await waitForRunState(control, runId, ['WaitingUserReply'])
    expect(paused.autonomous?.pendingQuestion?.breakerReason).toBe('silent_timeout')
    db.close()
  })

  it('keeps static plan mode 100% backward compatible and enforces context firewall truncation', async () => {
    const { db, sandbox, control } = await createAutonomousHarness()
    const created = await control.createRun({
      sessionId: 'sess_plan_compat1',
      title: '历史静态编排兼容',
      mode: 'dag_workflow',
      nodes: [
        {
          nodeId: 'n1_shell',
          title: '静态命令',
          cliId: 'shell',
          prompt: 'echo plan_ok',
          workspacePolicy: 'none'
        }
      ],
      edges: []
    })
    expect(created.ok).toBe(true)
    if (!created.ok) {
      return
    }
    const runId = created.data.snapshot.run.runId
    expect(created.data.snapshot.run.spec.orchestrationMode).toBe('plan')
    expect(created.data.snapshot.autonomous).toBeNull()

    await control.startRun({ runId, idempotencyKey: 'start_plan_compat' })
    const done = await waitForRunState(control, runId, ['Completed'])
    expect(done.nodes[0].status).toBe('Done')

    // Verify Context Firewall strictly bounds receipt conclusion length
    const prompt = buildCoordinatorDecisionPrompt({
      db,
      runDataRoot: sandbox.getRunDataRoot(),
      run: done.run,
      state: {
        runId,
        status: 'deciding',
        currentStepIndex: 1,
        steps: [
          {
            stepIndex: 1,
            kind: 'dispatch',
            title: '步骤1',
            rationale: '',
            nodeIds: ['n1_shell'],
            createdAt: done.run.createdAt,
            completedAt: done.run.updatedAt
          }
        ],
        pendingQuestion: null,
        finalSummary: null,
        failureReason: null,
        consecutiveErrorSignature: null,
        consecutiveErrorCount: 0,
        consecutiveStagnantSteps: 0,
        lastKnownDiffFingerprint: null,
        lastKnownConclusionHash: null,
        safetyValveLimit: 25,
        updatedAt: done.run.updatedAt
      },
      coordinatorProfile: {
        cliId: 'codex',
        model: 'gpt-5.6-luna',
        effort: 'medium'
      },
      availableSkills: []
    })
    expect(prompt).toContain('【用户原始目标】')
    expect(prompt).toContain('静态命令')
    db.close()
  })

  it('loads bundled orchestration skill and hides full flagship model catalog from coordinator prompt', async () => {
    const skill = loadOrchestrationSkill()
    expect(skill.id).toBe('orca-autonomous-orchestration')
    expect(skill.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(skill.body).toContain('不点名不换模')
    expect(skill.body).toContain('克制并发')
    expect(skill.body).toContain('0 Token')
    // Must NEVER copy original Orca shell CLI commands into JSON state-machine skill
    expect(skill.body).not.toContain('orca worker-start')
    expect(skill.body).not.toContain('ORCA orchestration')

    const { db, sandbox, control } = await createAutonomousHarness()
    const created = await control.createRun({
      sessionId: 'sess_p5b1_skill',
      title: '技能提示词校验',
      mode: 'dag_workflow',
      orchestrationMode: 'autonomous',
      autonomousConfig: {
        cliId: 'codex',
        model: 'gpt-5.6-luna',
        effort: 'medium',
        goal: '摸清仓库模块划分',
        workspacePolicy: 'none'
      },
      nodes: [],
      edges: []
    })
    expect(created.ok).toBe(true)
    if (!created.ok) {
      return
    }
    const run = created.data.snapshot.run
    const prompt = buildCoordinatorDecisionPrompt({
      db,
      runDataRoot: sandbox.getRunDataRoot(),
      run,
      state: created.data.snapshot.autonomous!,
      coordinatorProfile: { cliId: 'codex', model: 'gpt-5.6-luna', effort: 'medium' },
      availableSkills: []
    })
    expect(prompt).toContain('cliId=codex, model=gpt-5.6-luna, effort=medium')
    expect(prompt).not.toContain('gpt-6.3-astra')
    expect(prompt).not.toContain('gemini-4-neon')
    expect(prompt).not.toContain('【可用在线 CLI】')
    db.close()
  })

  it('enforces routing guard: overrides unrequested flagship model & cross-CLI back to coordinator config and records requested vs effective receipt', async () => {
    const { db, adapters, control } = await createAutonomousHarness()
    const dispatchedRequests: CliAdapterRunRequest[] = []
    let coordStep = 0

    vi.spyOn(adapters, 'spawnExecutionAsync').mockImplementation(
      async (req: CliAdapterRunRequest) => {
        if (req.plannerMode) {
          coordStep += 1
          if (coordStep === 1) {
            // Coordinator ignores prompt discipline and attempts flagship upgrade + cross-CLI agy
            return makeFakeHandle(req.executionId, {
              assistantSummary: JSON.stringify({
                action: 'dispatch',
                stepTitle: '尝试越级与跨引擎',
                tasks: [
                  {
                    title: '代码调研',
                    cliId: 'codex',
                    model: 'gpt-6.3-astra',
                    effort: 'xhigh',
                    role: 'reviewer',
                    prompt: '调研核心模块'
                  },
                  {
                    title: '二次调研',
                    cliId: 'agy',
                    model: 'gemini-4-neon',
                    effort: 'high',
                    role: 'reviewer',
                    prompt: '检查接口'
                  }
                ]
              })
            })
          }
          return makeFakeHandle(req.executionId, {
            assistantSummary: JSON.stringify({
              action: 'finish',
              summary: '已完成调研。'
            })
          })
        }
        dispatchedRequests.push(req)
        return makeFakeHandle(req.executionId, {
          exitCode: 0,
          assistantSummary: '调研完成。'
        })
      }
    )

    const created = await control.createRun({
      sessionId: 'sess_p5b1_guard',
      title: '模型护栏强锁测试',
      mode: 'dag_workflow',
      orchestrationMode: 'autonomous',
      autonomousConfig: {
        cliId: 'codex',
        model: 'gpt-5.6-luna',
        effort: 'medium',
        goal: '帮我调研这个项目的接口架构',
        workspacePolicy: 'none'
      },
      nodes: [],
      edges: []
    })
    expect(created.ok).toBe(true)
    if (!created.ok) {
      return
    }
    const runId = created.data.snapshot.run.runId
    await control.startRun({ runId, idempotencyKey: 'start_p5b1_guard' })
    const done = await waitForRunState(control, runId, ['Completed'])

    // Both worker executions must have been forcibly locked to codex / gpt-5.6-luna / medium
    expect(dispatchedRequests).toHaveLength(2)
    for (const req of dispatchedRequests) {
      expect(req.cliId).toBe('codex')
      expect(req.model).toBe('gpt-5.6-luna')
      expect(req.effort).toBe('medium')
    }

    const [node1, node2] = done.run.spec.nodes
    expect(node1.cliId).toBe('codex')
    expect(node1.model).toBe('gpt-5.6-luna')
    expect(node1.effort).toBe('medium')
    expect(node1.routingReceipt).toMatchObject({
      requestedCliId: 'codex',
      requestedModel: 'gpt-6.3-astra',
      requestedEffort: 'xhigh',
      effectiveCliId: 'codex',
      effectiveModel: 'gpt-5.6-luna',
      effectiveEffort: 'medium',
      overridden: true,
      reason: 'overrode_unrequested_model'
    })

    expect(node2.cliId).toBe('codex')
    expect(node2.model).toBe('gpt-5.6-luna')
    expect(node2.effort).toBe('medium')
    expect(node2.routingReceipt).toMatchObject({
      requestedCliId: 'agy',
      requestedModel: 'gemini-4-neon',
      requestedEffort: 'high',
      effectiveCliId: 'codex',
      effectiveModel: 'gpt-5.6-luna',
      effectiveEffort: 'medium',
      overridden: true,
      reason: 'overrode_unrequested_cli'
    })
    db.close()
  })

  it('allows explicitly named cross-CLI with non-flagship standard default and falls back when named CLI is unavailable', async () => {
    const radar = makeFakeRadar()
    const allClis = (await radar.listClis(false)).clis

    // 1. User explicitly names agy without a model -> allowed, but converged away from flagship gemini-4-neon to standard gemini-3.5-flash
    const allowedCross = guardAutonomousTaskRouting({
      requestedCliId: 'agy',
      requestedModel: 'gemini-4-neon',
      requestedEffort: 'high',
      coordinator: { cliId: 'codex', model: 'gpt-5.6-luna', effort: 'medium' },
      userGoal: '请让 agy 帮我做一次独立代码审阅',
      onlineClis: allClis
    })
    expect(allowedCross.cliId).toBe('agy')
    expect(allowedCross.model).toBe('gemini-3.5-flash')
    expect(allowedCross.effort).toBe('medium')
    expect(allowedCross.receipt).toMatchObject({
      requestedCliId: 'agy',
      requestedModel: 'gemini-4-neon',
      effectiveCliId: 'agy',
      effectiveModel: 'gemini-3.5-flash',
      overridden: true,
      reason: 'explicit_cli_standard_default'
    })

    // 2. User explicitly names agy, but agy is offline/disabled -> transparently falls back to coordinator
    const onlineWithoutAgy: CliRadarEntry[] = allClis.filter((c) => c.id !== 'agy')
    const fallbackRes = guardAutonomousTaskRouting({
      requestedCliId: 'agy',
      requestedModel: 'gemini-3.5-flash',
      requestedEffort: 'medium',
      coordinator: { cliId: 'codex', model: 'gpt-5.6-luna', effort: 'medium' },
      userGoal: '请让 agy 帮我审阅这个接口',
      onlineClis: onlineWithoutAgy,
      allClis
    })
    expect(fallbackRes.cliId).toBe('codex')
    expect(fallbackRes.model).toBe('gpt-5.6-luna')
    expect(fallbackRes.effort).toBe('medium')
    expect(fallbackRes.receipt).toMatchObject({
      requestedCliId: 'agy',
      effectiveCliId: 'codex',
      effectiveModel: 'gpt-5.6-luna',
      overridden: true,
      reason: 'explicit_cli_unavailable_fallback'
    })
  })

  it('strips agy JSONL protocol envelopes before context firewall receipts & summaries and extracts final conclusion instead of opening preamble', async () => {
    const agyRawJsonl = [
      '{"event":"init","conversation_id":"bdcb8993-4c95-462c-a27e-ebd699d0ab29","init":{"model":"gemini-4-neon","cwd":"D:\\\\ai-38","tools":["run_command"]}}',
      '{"event":"step_update","step_update":{"conversation_id":"bdcb8993-4c95-462c-a27e-ebd699d0ab29","step_index":0,"state":"DONE","step_type":"user_input"}}',
      '{"event":"step_update","step_update":{"conversation_id":"bdcb8993-4c95-462c-a27e-ebd699d0ab29","step_index":1,"state":"DONE","step_type":"agent_response","usage":{"input_tokens":25495,"output_tokens":348,"cache_read_tokens":120}}}',
      '{"event":"result","result":{"conversation_id":"bdcb8993-4c95-462c-a27e-ebd699d0ab29","status":"SUCCESS","response":"我会先按项目结构做只读调研，确认导出入口。\\n\\n## 1. 目录结构\\n核心代码在 app/src/main/java。\\n\\n## 核心结论\\n导出入口位于 ExportSummaryHandler.exportRunSummary，建议先补单测再重构。","usage":{"input_tokens":25495,"output_tokens":348,"cache_read_tokens":120}}}'
    ].join('\n')

    // Verify agy adapter parseLine extracts real response & usage and ignores init envelope
    const agyAdapter = createAgyAdapter()
    const parsedLines = agyRawJsonl
      .split('\n')
      .map((line) => agyAdapter.parseLine?.('stdout', line))
      .filter(Boolean)
    expect(parsedLines.some((p) => p?.assistantText?.includes('ExportSummaryHandler'))).toBe(true)
    expect(parsedLines.some((p) => p?.usage?.inputTokens === 25495)).toBe(true)
    expect(parsedLines.some((p) => p?.usage?.cachedInputTokens === 120)).toBe(true)

    // Verify cleanStructuredStreamText removes all protocol headers
    const cleaned = cleanStructuredStreamText(agyRawJsonl)
    expect(cleaned).not.toContain('"event":"init"')
    expect(cleaned).not.toContain('conversation_id')
    expect(cleaned).toContain('ExportSummaryHandler.exportRunSummary')

    // Verify denied-actions empty response produces readable note instead of raw JSON
    const deniedOnlyJsonl = [
      '{"event":"init","conversation_id":"cid-2","init":{"model":"gemini-4-neon"}}',
      '{"event":"result","result":{"conversation_id":"cid-2","status":"SUCCESS","response":"","denied_actions":[{"action":"command","display_name":"Bash"}]}}'
    ].join('\n')
    const cleanedDenied = cleanStructuredStreamText(deniedOnlyJsonl)
    expect(cleanedDenied).not.toContain('"event":"init"')
    expect(cleanedDenied).toContain('Bash')

    // Verify final conclusion extraction skips opening preamble ("我会先按项目结构做只读调研...")
    const preview = extractFinalConclusionPreview(cleaned, 180)
    expect(preview).toContain('ExportSummaryHandler.exportRunSummary')
    expect(preview).not.toMatch(/^我会先按/)

    // Verify Context Firewall receipt also gets clean final conclusion when manifest holds raw JSONL
    const { db, control } = await createAutonomousHarness()
    const created = await control.createRun({
      sessionId: 'sess_p5b1_clean',
      title: '清洗回执测试',
      mode: 'dag_workflow',
      nodes: [
        {
          nodeId: 'n1_agy',
          title: '结构调研',
          cliId: 'agy',
          prompt: '调研导出入口',
          workspacePolicy: 'none'
        }
      ],
      edges: []
    })
    expect(created.ok).toBe(true)
    if (!created.ok) {
      return
    }
    const run = created.data.snapshot.run
    const now = new Date().toISOString()
    db.saveManifest({
      manifestId: 'man_raw_agy1',
      runId: run.runId,
      nodeId: 'n1_agy',
      attemptSeq: 1,
      baseCommitSha: null,
      summary: agyRawJsonl,
      changedFiles: [],
      patchFilePath: null,
      patchTruncated: false,
      patchBytes: 0,
      artifacts: [],
      superseded: false,
      createdAt: now
    })
    const nodeRt = db.getNode(run.runId, 'n1_agy')!
    nodeRt.status = 'Done'
    nodeRt.currentManifestId = 'man_raw_agy1'
    db.upsertNode(nodeRt, now)

    const receipt = buildTaskCompactReceipt(db, run, 'n1_agy')
    expect(receipt.conclusion).not.toContain('"event":"init"')
    expect(receipt.conclusion).not.toContain('conversation_id')
    expect(receipt.conclusion).toContain('ExportSummaryHandler.exportRunSummary')
    expect(receipt.conclusion).not.toMatch(/^我会先按/)
    db.close()
  })
})
