import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildBoundedSummaryPreservingTail,
  cleanStructuredStreamText,
  extractFinalConclusionPreview
} from '../../../../../shared/workflow/workflow-output-sanitizer'
import type {
  CliRadarEntry,
  WorkflowCliListResult
} from '../../../../../shared/workflow/workflow-types'
import { CliAdapterRegistry } from '../../adapters/cli-adapter-registry'
import type { CliAdapterRunRequest, CliExecutionHandle } from '../../adapters/cli-adapter-types'
import { createAgyAdapter, createCodexAdapter } from '../../adapters/cli-builtin-adapters'
import type { CliRadarService } from '../../adapters/cli-radar-service'
import { WorkflowDb } from '../../db/workflow-db'
import { WorkflowControlService } from '../../engine/workflow-control-service'
import { WorkflowEngine } from '../../engine/workflow-engine'
import { collectChatOnlyOutputs } from '../../sandbox/ephemeral-output-collector'
import { NodeSandboxManager } from '../../sandbox/node-sandbox-manager'
import { detectReadonlyPermissionBlock } from '../autonomous-circuit-breaker'
import { detectExplicitCliMention, guardAutonomousTaskRouting } from '../autonomous-routing-guard'
import { parseAndSanitizeCoordinatorDecision } from '../autonomous-types-and-schema'

const tempDirs: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

function makeClis(): CliRadarEntry[] {
  return [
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
          id: 'gpt-6.3-astra',
          label: 'gpt-6.3-astra',
          defaultEffort: 'high',
          supportedEfforts: ['low', 'medium', 'high', 'xhigh']
        }
      ],
      defaultModel: 'gpt-5.6-luna',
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
      latencyMs: 12,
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
      availableModels: [{ id: 'auto', label: 'auto' }],
      defaultModel: 'auto',
      supportedEfforts: [],
      effortSupport: 'none'
    }
  ]
}

function makeFakeRadar(): CliRadarService {
  const result: WorkflowCliListResult = {
    schemaVersion: '1.1.0',
    detectedAt: '2026-01-01T00:00:00.000Z',
    cached: true,
    platform: process.platform,
    clis: makeClis()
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
  }
): CliExecutionHandle {
  return {
    executionId,
    pid: 23456,
    containment: 'best_effort',
    spawned: Promise.resolve(true),
    done: Promise.resolve({
      exitCode: result.exitCode ?? 0,
      timedOut: false,
      cancelled: false,
      authBlocked: false,
      exitProof: 'verified_root_only',
      assistantSummary: result.assistantSummary,
      fullAssistantText: result.fullAssistantText ?? result.assistantSummary,
      rawStdoutTail: result.assistantSummary,
      rawStderrTail: result.rawStderrTail ?? '',
      nativeSessionId: null,
      usedNativeSession: false,
      usage: { inputTokens: 100, outputTokens: 40, durationMs: 80 }
    }),
    terminate: async () => 'verified_root_only'
  }
}

async function createHarness() {
  const root = await mkdtemp(join(tmpdir(), 'orca-wf-p5b2-'))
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
  const control = new WorkflowControlService(engine, radar)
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
    `Timed out waiting for ${runId} to reach ${expected.join('/')}; got state=${last?.run.state}`
  )
}

describe('Phase 5B.2: Routing Guard, Output Sanitizer, Tail Preservation & Readonly Permission Fallback', () => {
  it('converges empty/whitespace/alias cliId and uppercase/invalid/over-ceiling effort without failing schema validation', () => {
    const clis = makeClis()
    const coordinator = {
      cliId: 'codex' as const,
      model: 'gpt-5.6-luna',
      effort: 'medium' as const
    }
    const rawDecision = JSON.stringify({
      action: 'dispatch',
      stepTitle: '边界参数收敛测试',
      tasks: [
        {
          title: '空引擎与非法档位',
          cliId: '   ',
          model: '   ',
          effort: 'invalid',
          prompt: '调研模块 A'
        },
        {
          title: '大小写与超标档位',
          cliId: 'CODEX',
          model: 'GPT-5.6-LUNA',
          effort: 'HIGH',
          prompt: '调研模块 B'
        },
        {
          title: '跨引擎别名未点名',
          cliId: 'Antigravity',
          model: 'gemini-4-neon',
          effort: 'xhigh',
          prompt: '调研模块 C'
        }
      ]
    })

    const parsed = parseAndSanitizeCoordinatorDecision(rawDecision, {
      workspacePolicy: 'none',
      onlineClis: clis,
      allClis: clis,
      hasWritableUpstream: false,
      coordinator,
      userGoal: '帮我调研当前项目的模块划分'
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok || parsed.decision.action !== 'dispatch') {
      return
    }
    const [t1, t2, t3] = parsed.decision.tasks
    expect(t1).toMatchObject({ cliId: 'codex', model: 'gpt-5.6-luna', effort: 'medium' })
    expect(t1.routingReceipt).toMatchObject({
      overridden: true,
      reason: 'overrode_unrequested_effort'
    })
    expect(t2).toMatchObject({ cliId: 'codex', model: 'gpt-5.6-luna', effort: 'medium' })
    expect(t2.routingReceipt).toMatchObject({
      overridden: true,
      reason: 'overrode_unrequested_effort'
    })
    expect(t3).toMatchObject({ cliId: 'codex', model: 'gpt-5.6-luna', effort: 'medium' })
    expect(t3.routingReceipt).toMatchObject({
      overridden: true,
      reason: 'overrode_unrequested_cli'
    })

    // Explicit cross-CLI + model still clamps over-ceiling or invalid effort
    const explicitClamped = guardAutonomousTaskRouting({
      requestedCliId: 'agy',
      requestedModel: 'gemini-3.5-pro',
      requestedEffort: 'xhigh',
      coordinator,
      userGoal: '请用 agy 的 gemini-3.5-pro 帮我审阅代码',
      onlineClis: clis
    })
    expect(explicitClamped).toMatchObject({
      cliId: 'agy',
      model: 'gemini-3.5-pro',
      effort: 'medium'
    })
    expect(explicitClamped.receipt.overridden).toBe(true)
  })

  it('excludes file paths, code identifiers, code fences, and negated clauses from explicit cross-CLI matching', () => {
    expect(detectExplicitCliMention('帮我修复 src/agy/index.ts 中的空指针问题', 'agy')).toBe(false)
    expect(detectExplicitCliMention('检查 D:\\repo\\agy\\client.ts 的类型错误', 'agy')).toBe(false)
    expect(detectExplicitCliMention('重构 const agy = createAdapter() 和 agy(req)', 'agy')).toBe(
      false
    )
    expect(detectExplicitCliMention('不要使用 agy，保持默认即可', 'agy')).toBe(false)
    expect(detectExplicitCliMention('不要用 agy 或 kiro 跑这个任务', 'agy')).toBe(false)
    expect(detectExplicitCliMention('不要用 agy 或 kiro 跑这个任务', 'kiro')).toBe(false)
    expect(detectExplicitCliMention("Please don't use agy, use codex instead of agy", 'agy')).toBe(
      false
    )
    expect(detectExplicitCliMention('全部走默认引擎，agy 除外', 'agy')).toBe(false)
    expect(
      detectExplicitCliMention('检查这段代码：\n```ts\nimport agy from "agy"\n```', 'agy')
    ).toBe(false)
    expect(detectExplicitCliMention('修复 import { agy } from "./adapter" 的类型错误', 'agy')).toBe(
      false
    )
    expect(detectExplicitCliMention('检查这段代码：\n~~~ts\nconst x = agy\n~~~', 'agy')).toBe(false)

    // Positive clause after an unrelated negated clause, sentence-final punctuation, and aliases MUST be allowed
    expect(detectExplicitCliMention('Use agy.', 'agy')).toBe(true)
    expect(detectExplicitCliMention('请让 agy-cli 帮我审阅代码', 'agy')).toBe(true)
    expect(detectExplicitCliMention('不要修改测试文件，请让 agy 帮我审阅接口', 'agy')).toBe(true)
    expect(detectExplicitCliMention('不要动数据库，用 `agy` 做一次安全检查', 'agy')).toBe(true)
  })

  it('preserves valid JSON prose, fenced JSON blocks, and mixed-stream order while stripping truncated protocol fragments', () => {
    // 1. Valid business JSON prose & unfenced multiline JSON must NOT be stripped
    const validJsonProse = [
      '接口返回示例：',
      '{"result": "ok", "code": 200}',
      '{"result":{"status":"ok","response":"created","code":200}}',
      '{"step_update":{"title":"UI进度"}}',
      '{"item":{"id":"1","type":"message","text":"业务消息"}}',
      '{"data": {"text": "created", "count": 3}}',
      '{',
      '  "input_tokens": 120,',
      '  "output_tokens": 45',
      '}'
    ].join('\n')
    expect(cleanStructuredStreamText(validJsonProse)).toBe(validJsonProse)

    // 2. Protocol JSON inside fenced code block must remain intact
    const fencedExample = [
      '以下是协议示例：',
      '```json',
      '{"event":"init","conversation_id":"demo-1"}',
      '```'
    ].join('\n')
    expect(cleanStructuredStreamText(fencedExample)).toBe(fencedExample)

    // 3. Interleaved plain text + JSONL events preserve sequential order and strip half-cut fragments
    const mixed = [
      'nversation_id":"cut-head","init":{"model":"gemini-4-neon"}}',
      '第一段普通说明',
      '{"event":"init","conversation_id":"cid-1","init":{"model":"gemini-4-neon"}}',
      '{"event":"step_update","step_update":{"step_type":"agent_response","response":"中间事件正文"}}',
      '{"event":"result","result":{"conversation_id":"cid-1","status":"SUCCESS","response":"中间事件正文"}}',
      '{"event":"step_update","step_update":{"step_type":"tool","truncated":',
      '最后一段普通说明'
    ].join('\n')
    const cleaned = cleanStructuredStreamText(mixed)
    expect(cleaned).toBe('第一段普通说明\n\n中间事件正文\n\n最后一段普通说明')
    expect(cleaned).not.toContain('cut-head')
    expect(cleaned).not.toContain('truncated')
  })

  it('matches Chinese conclusion headings without \\b bugs, skips trailing appendix, and preserves long tail conclusions', async () => {
    const reportWithAppendix = [
      '我会先按项目结构做只读调研，确认所有导出模块。',
      '',
      '## 1. 背景分析',
      '项目共有 5 个模块。',
      '',
      '## 核心结论',
      '导出入口应挂在 RunSummaryExporter.exportMarkdown，风险最低且可单测覆盖。',
      '',
      '## 附录：涉及文件清单',
      '- src/a.ts',
      '- src/b.ts',
      '',
      '### 总结',
      '附录内部的小结不应覆盖真正的顶层核心结论。'
    ].join('\n')

    const preview = extractFinalConclusionPreview(reportWithAppendix, 180)
    expect(preview).toContain('RunSummaryExporter.exportMarkdown')
    expect(preview).not.toContain('src/a.ts')
    expect(preview).not.toContain('附录内部的小结')
    expect(preview).not.toMatch(/^我会先按/)

    // Without explicit conclusion heading, still skip trailing appendix section
    const noHeadingWithAppendix = [
      '先排查整个仓库结构。',
      '',
      '最终方案建议采用流式写入并增加错误重试机制以保证稳定性。',
      '',
      '## 附录：参考路径',
      '- docs/foo.md'
    ].join('\n')
    const preview2 = extractFinalConclusionPreview(noHeadingWithAppendix, 180)
    expect(preview2).toContain('流式写入并增加错误重试机制')
    expect(preview2).not.toContain('docs/foo.md')

    // Long output preserves tail conclusion in both bounded summary and persisted manifest
    const longOutput = [
      '我会先扫描目录结构。',
      '中间分析内容：'.repeat(900),
      '## 最终结论',
      'TAIL_VERDICT_PRESERVED_9981：推荐方案 A 并已核实所有依赖。'
    ].join('\n\n')
    const bounded = buildBoundedSummaryPreservingTail(longOutput, 4096)
    expect(bounded).toContain('TAIL_VERDICT_PRESERVED_9981')
    expect(Buffer.byteLength(bounded, 'utf8')).toBeLessThanOrEqual(4096)

    // Verify CliAdapterRegistry preserves tail in assistantSummary (does not hard-slice head at 4096)
    const registry = new CliAdapterRegistry()
    registry.registerCustomAdapter('long_tail_test', {
      supportsReadonly: true,
      supportsStructuredStream: false,
      buildCommand: () => ({
        command: process.execPath,
        args: [
          '-e',
          `process.stdout.write("HEAD_INTRO\\n" + "A".repeat(7000) + "\\n## 最终结论\\nREAL_PROC_TAIL_OK\\n")`
        ]
      })
    })
    const root = await mkdtemp(join(tmpdir(), 'orca-wf-tail-'))
    tempDirs.push(root)
    const handle = registry.spawnExecution({
      executionId: 'exec_tail_1',
      mode: 'dag_workflow',
      cliId: 'custom',
      customCommandRef: 'long_tail_test',
      model: null,
      effort: null,
      workspacePolicy: 'none',
      cwd: root,
      promptText: 'ignored',
      turnTimeoutMs: 10_000,
      hardDeadlineMs: Date.now() + 15_000,
      onLogChunk: () => {}
    })
    const exit = await handle.done
    expect(exit.assistantSummary).toContain('REAL_PROC_TAIL_OK')

    // Verify collector preserves full output to disk AND tail in manifest summary
    const savedFiles: string[] = []
    const { manifest } = await collectChatOnlyOutputs({
      runId: 'run_tail1',
      nodeId: 'n1',
      attemptSeq: 1,
      metaDir: join(root, 'meta'),
      summaryText: '',
      fullSummaryText: longOutput,
      saveFullSummaryFile: async (filename, content) => {
        const p = join(root, filename)
        savedFiles.push(p)
        await import('node:fs/promises').then((fs) => fs.writeFile(p, content, 'utf8'))
        return p
      }
    })
    expect(manifest.summary).toContain('TAIL_VERDICT_PRESERVED_9981')
    expect(savedFiles).toHaveLength(1)
    const onDisk = await readFile(savedFiles[0], 'utf8')
    expect(onDisk).toContain('TAIL_VERDICT_PRESERVED_9981')
  })

  it('passes approval_policy=never on codex and --add-dir only in strict readonly mode without weakening isolated write sandboxes', () => {
    const codex = createCodexAdapter()
    const agy = createAgyAdapter()
    const baseReq: CliAdapterRunRequest = {
      executionId: 'exec_ro_1',
      mode: 'dag_workflow',
      cliId: 'codex',
      customCommandRef: null,
      model: 'gpt-5.6-luna',
      effort: 'low',
      workspacePolicy: 'readonly_base',
      mcpPolicy: 'disabled',
      cwd: 'D:\\repo-a',
      readonlyDirs: ['D:\\repo-a', 'C:\\runs\\run_1'],
      promptText: 'inspect',
      turnTimeoutMs: 30_000,
      hardDeadlineMs: Date.now() + 60_000,
      onLogChunk: () => {}
    }

    const codexRo = codex.buildCommand(baseReq)
    expect(codexRo.args).toContain('approval_policy="never"')
    expect(codexRo.args).toContain('read-only')
    expect(codexRo.args).toContain('--add-dir')
    expect(codexRo.args).toContain('C:\\runs\\run_1')
    // cwd itself is deduplicated out of --add-dir
    expect(codexRo.args.filter((a) => a === '--add-dir')).toHaveLength(1)

    // In writable isolated_worktree, codex MUST NOT pass repoPath via --add-dir (which would grant write access)
    const codexWt = codex.buildCommand({
      ...baseReq,
      workspacePolicy: 'isolated_worktree',
      cwd: 'C:\\wt\\node1',
      readonlyDirs: ['D:\\repo-a', 'C:\\runs\\run_1']
    })
    expect(codexWt.args).toContain('approval_policy="never"')
    expect(codexWt.args).toContain('workspace-write')
    expect(codexWt.args).not.toContain('--add-dir')

    // agy passes --add-dir in read-only plan mode, NOT in writable auto mode
    const agyRo = agy.buildCommand({ ...baseReq, cliId: 'agy' })
    expect(agyRo.args).toContain('--mode')
    expect(agyRo.args).toContain('plan')
    expect(agyRo.args).toContain('--add-dir')
    expect(agyRo.args).toContain('C:\\runs\\run_1')

    const agyWt = agy.buildCommand({
      ...baseReq,
      cliId: 'agy',
      workspacePolicy: 'isolated_worktree',
      cwd: 'C:\\wt\\node1'
    })
    expect(agyWt.args).toContain('auto')
    expect(agyWt.args).not.toContain('--add-dir')
  })

  it('pauses recoverably instead of hard-failing autonomous runs when readonly directory access is blocked', async () => {
    // Normal code-review text mentioning "permission" or hypothetical error handling must NOT false-trigger
    expect(detectReadonlyPermissionBlock('已核实 auth.ts 的 permission 校验逻辑，测试通过。')).toBe(
      false
    )
    expect(
      detectReadonlyPermissionBlock('当无法读取目标项目配置时，当前实现会崩溃，建议补充错误处理。')
    ).toBe(false)
    expect(detectReadonlyPermissionBlock('当工作区无法读取配置文件时，应提示权限不足。')).toBe(
      false
    )
    expect(
      detectReadonlyPermissionBlock('当前工作区无法读取目标项目，权限受限，无法继续调研。')
    ).toBe(true)
    expect(detectReadonlyPermissionBlock('I cannot read D:\\repo: permission denied')).toBe(true)
    expect(
      detectReadonlyPermissionBlock(
        '工作区对所有只读命令均返回 Rejected("approval request failed")'
      )
    ).toBe(true)

    const { db, adapters, control } = await createHarness()
    let coordCall = 0
    let workerCall = 0

    vi.spyOn(adapters, 'spawnExecutionAsync').mockImplementation(
      async (req: CliAdapterRunRequest) => {
        if (req.plannerMode) {
          coordCall += 1
          if (coordCall === 1) {
            // Also verify empty cliId / uppercase effort do not trigger retry pause in real coordinator loop
            return makeFakeHandle(req.executionId, {
              assistantSummary: JSON.stringify({
                action: 'dispatch',
                stepTitle: '首轮只读调研',
                tasks: [
                  {
                    title: '只读结构调研',
                    cliId: '',
                    effort: 'HIGH',
                    role: 'reviewer',
                    prompt: '检查项目结构'
                  }
                ]
              })
            })
          }
          if (coordCall === 2) {
            // Simulate coordinator mistakenly returning fail due to readonly directory access restriction
            return makeFakeHandle(req.executionId, {
              assistantSummary: JSON.stringify({
                action: 'fail',
                reason:
                  '当前任务仅获工作区 D:\\tmp\\coord 的只读权限，无法读取目标项目 D:\\ai-38；请开放 D:\\ai-38 的只读权限后重新发起。',
                rationale: '目录读取受限'
              })
            })
          }
          return makeFakeHandle(req.executionId, {
            assistantSummary: JSON.stringify({
              action: 'finish',
              summary: '重试后已成功完成调研与交付。'
            })
          })
        }

        workerCall += 1
        if (workerCall === 1) {
          // Real failure mode from run_23dcbb7fd63c: exit 0 with Rejected("approval request failed")
          return makeFakeHandle(req.executionId, {
            exitCode: 0,
            assistantSummary:
              '当前无法完成代码证据调研：工作区对所有只读命令均返回 Rejected("approval request failed")。请为 D:\\ai-38 开放只读命令权限后重新执行本任务。'
          })
        }
        return makeFakeHandle(req.executionId, {
          exitCode: 0,
          assistantSummary: '调研完成：核心入口在 src/index.ts。'
        })
      }
    )

    const created = await control.createRun({
      sessionId: 'sess_p5b2_perm',
      title: '只读受阻可恢复测试',
      mode: 'dag_workflow',
      orchestrationMode: 'autonomous',
      autonomousConfig: {
        cliId: 'codex',
        model: 'gpt-5.6-luna',
        effort: 'medium',
        goal: '只读调研当前项目结构',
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
    await control.startRun({ runId, idempotencyKey: 'start_p5b2_perm' })

    // 1. Worker hits approval rejection -> pauses as WaitingUserReply (NOT Failed!)
    const paused1 = await waitForRunState(control, runId, ['WaitingUserReply'])
    expect(paused1.autonomous?.status).toBe('waiting_user_reply')
    expect(paused1.autonomous?.pendingQuestion?.breakerReason).toBe('permission_blocked')

    // 2. User clicks retry -> coordinator tries to return `fail` with readonly permission message ->
    //    intercepted and paused AGAIN as recoverable WaitingUserReply (NOT Failed!)
    const reply1 = await control.replyAutonomous({
      runId,
      idempotencyKey: 'reply_p5b2_1',
      selectedOption: '重新尝试当前步骤'
    })
    expect(reply1.ok).toBe(true)
    const paused2 = await waitForRunState(control, runId, ['WaitingUserReply'])
    expect(paused2.autonomous?.status).toBe('waiting_user_reply')
    expect(paused2.autonomous?.pendingQuestion?.breakerReason).toBe('permission_blocked')
    expect(paused2.run.state).toBe('WaitingUserReply')

    // 3. User confirms retry again -> coordinator finishes cleanly!
    const reply2 = await control.replyAutonomous({
      runId,
      idempotencyKey: 'reply_p5b2_2',
      selectedOption: '重新尝试当前步骤'
    })
    expect(reply2.ok).toBe(true)
    const done = await waitForRunState(control, runId, ['Completed'])
    expect(done.autonomous?.status).toBe('finished')
    expect(done.autonomous?.finalSummary).toContain('重试后已成功完成')
    db.close()
  })

  it('preserves interleaved plain+event order, denied_actions after preamble, and drops giant tool JSONL lines without leaking raw tail fragments in real CliAdapterRegistry execution', async () => {
    const agyAdapter = createAgyAdapter()
    const registry = new CliAdapterRegistry()
    const root = await mkdtemp(join(tmpdir(), 'orca-wf-stream-'))
    tempDirs.push(root)

    // 1. Interleaved plain A -> event B -> plain C + preamble followed by empty denied_actions result
    registry.registerCustomAdapter('agy_mixed_denied', {
      supportsReadonly: true,
      supportsStructuredStream: true,
      parseLine: (stream, line) => agyAdapter.parseLine?.(stream, line) ?? null,
      buildCommand: () => ({
        command: process.execPath,
        args: [
          '-e',
          [
            'console.log("普通正文 A");',
            'console.log(JSON.stringify({ result: { status: "ok", response: "created", code: 200 } }));',
            'console.log(JSON.stringify({ step_update: { title: "UI进度" } }));',
            'console.log(JSON.stringify({ event: "init", conversation_id: "c1", init: { model: "gemini-3.5-flash" } }));',
            'console.log(JSON.stringify({ event: "step_update", step_update: { step_type: "agent_response", response: "事件正文 B" } }));',
            'console.log("普通正文 C");',
            'console.log(JSON.stringify({ event: "result", result: { conversation_id: "c1", status: "SUCCESS", response: "", denied_actions: [{ action: "command", display_name: "Bash" }] } }));'
          ].join('')
        ]
      })
    })
    const res1 = await registry.spawnExecution({
      executionId: 'exec_mixed_1',
      mode: 'dag_workflow',
      cliId: 'custom',
      customCommandRef: 'agy_mixed_denied',
      model: null,
      effort: null,
      workspacePolicy: 'none',
      cwd: root,
      promptText: 'ignored',
      turnTimeoutMs: 10_000,
      hardDeadlineMs: Date.now() + 15_000,
      onLogChunk: () => {}
    }).done
    expect(res1.assistantSummary).toContain(
      '{"result":{"status":"ok","response":"created","code":200}}'
    )
    expect(res1.assistantSummary).toContain('{"step_update":{"title":"UI进度"}}')
    expect(res1.assistantSummary).toContain('事件正文 B\n\n普通正文 C')
    expect(res1.assistantSummary).toContain('受只读权限限制，部分操作被拦截：Bash')
    expect(detectReadonlyPermissionBlock(res1.assistantSummary)).toBe(true)

    // 2. Giant (>12KB) tool-only JSONL event without assistant message must NOT leak mid-string tail fragment
    registry.registerCustomAdapter('codex_giant_tool_only', {
      supportsReadonly: true,
      supportsStructuredStream: true,
      parseLine: (stream, line) => createCodexAdapter().parseLine?.(stream, line) ?? null,
      buildCommand: () => ({
        command: process.execPath,
        args: [
          '-e',
          [
            'console.log(JSON.stringify({ type: "thread.started", thread_id: "t1" }));',
            'console.log(JSON.stringify({ type: "item.completed", item: { id: "i1", type: "command_execution", aggregated_output: "TOOL_BODY_".repeat(1500), exit_code: 0, status: "completed" } }));',
            'console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 10, output_tokens: 5 } }));'
          ].join('')
        ]
      })
    })
    const res2 = await registry.spawnExecution({
      executionId: 'exec_giant_tool_1',
      mode: 'dag_workflow',
      cliId: 'custom',
      customCommandRef: 'codex_giant_tool_only',
      model: null,
      effort: null,
      workspacePolicy: 'none',
      cwd: root,
      promptText: 'ignored',
      turnTimeoutMs: 10_000,
      hardDeadlineMs: Date.now() + 15_000,
      onLogChunk: () => {}
    }).done
    expect(res2.assistantSummary).not.toContain('TOOL_BODY_')
    expect(res2.assistantSummary).not.toContain('exit_code')
    expect(res2.assistantSummary).toBe('任务已结束，未输出正文结论。')
  })
})
