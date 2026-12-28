import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  CliRadarEntry,
  WorkflowCliListResult
} from '../../../../../shared/workflow/workflow-types'
import {
  normalizeWorkflowSessionSpec,
  validateWorkflowSessionSpec
} from '../../../../../shared/workflow/workflow-validation'
import { CliAdapterRegistry } from '../../adapters/cli-adapter-registry'
import type { CliRadarService } from '../../adapters/cli-radar-service'
import { WorkflowDb } from '../../db/workflow-db'
import { NodeSandboxManager } from '../../sandbox/node-sandbox-manager'
import { WorkflowControlService } from '../workflow-control-service'
import { WorkflowDraftPlanner, parseAndSanitizePlannerOutput } from '../workflow-draft-planner'
import { WorkflowEngine } from '../workflow-engine'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const MOCK_CLIS: CliRadarEntry[] = [
  {
    id: 'codex',
    name: 'OpenAI Codex CLI',
    primary: true,
    installed: true,
    online: true,
    status: 'online',
    command: 'codex',
    executable: 'codex',
    version: '0.177.4',
    authDetail: 'Authenticated',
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
      }
    ],
    defaultModel: 'gpt-6-luna',
    supportedEfforts: ['low', 'medium', 'high'],
    effortSupport: 'full'
  },
  {
    id: 'kiro',
    name: 'Kiro CLI',
    primary: false,
    installed: true,
    online: true,
    status: 'online',
    command: 'kiro-cli',
    executable: 'kiro-cli',
    version: '3.2.1',
    authDetail: 'Authenticated',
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
      { id: 'auto', label: 'auto', defaultEffort: null, supportedEfforts: [] },
      {
        id: 'claude-sonnet-4.5',
        label: 'claude-sonnet-4.5',
        defaultEffort: 'medium',
        supportedEfforts: ['low', 'medium', 'high']
      }
    ],
    defaultModel: 'claude-sonnet-4.5',
    supportedEfforts: ['low', 'medium', 'high'],
    effortSupport: 'model_dependent'
  },
  {
    id: 'agy',
    name: 'Antigravity CLI',
    primary: true,
    installed: true,
    online: false,
    status: 'unauthenticated',
    command: 'agy',
    executable: 'agy',
    version: '1.5.4',
    authDetail: 'Not signed in',
    capabilitiesSource: 'live_verified',
    capabilities: {
      nonInteractive: true,
      streamingJson: true,
      readonlySupported: true,
      interruptVerified: true
    },
    adapterRegistered: true,
    latencyMs: 5,
    availableModels: [],
    defaultModel: null,
    supportedEfforts: [],
    effortSupport: 'none'
  }
]

function makeMockRadar(clis: CliRadarEntry[] = MOCK_CLIS): CliRadarService {
  return {
    async listClis(): Promise<WorkflowCliListResult> {
      return {
        schemaVersion: '1.1.0',
        detectedAt: new Date().toISOString(),
        cached: true,
        platform: process.platform,
        clis
      }
    }
  } as unknown as CliRadarService
}

async function waitForNodeStatus(
  control: WorkflowControlService,
  runId: string,
  nodeId: string,
  expected: string[],
  timeoutMs = 10_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const snap = control.readSnapshot(runId)
    const status = snap?.nodes.find((n) => n.nodeId === nodeId)?.status
    if (status && expected.includes(status)) {
      return
    }
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error(`Timed out waiting for ${nodeId} to reach ${expected.join('|')}`)
}

describe('Phase 4A: 0-Token shell tool node', () => {
  it('rejects readonly_base for shell nodes in admission validation', () => {
    const spec = normalizeWorkflowSessionSpec({
      sessionId: 'sess_shell_ro_001',
      mode: 'dag_workflow',
      repoPath: 'D:/fake-repo',
      baseRef: 'HEAD',
      nodes: [
        {
          nodeId: 'n1_shell',
          title: 'Shell Check',
          cliId: 'shell',
          prompt: 'echo hi',
          workspacePolicy: 'readonly_base'
        }
      ]
    })
    const res = validateWorkflowSessionSpec(spec)
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.errors.join(' ')).toContain('cannot run on readonly_base')
    }
  })

  it('executes shell verbatim with 0 tokens, ORCA_WF_* env vars, exit 0 -> Done and non-zero -> Error', async () => {
    const root = makeTempDir('orca-wf-shell-')
    const db = new WorkflowDb(join(root, 'workflow.sqlite'))
    try {
      const sandbox = new NodeSandboxManager({
        worktreeRoot: join(root, 'wt'),
        runDataRoot: join(root, 'runs'),
        db
      })
      const adapters = new CliAdapterRegistry()
      const engine = new WorkflowEngine(db, sandbox, adapters)
      const control = new WorkflowControlService(engine, makeMockRadar())

      // Run 1: exit code 0 verifying verbatim command & ORCA_WF_* env vars (no AI envelope pollution).
      const okCmd = `node -e "console.log('SHELL_OK:' + process.env.ORCA_WF_RUN_ID + ':' + process.env.ORCA_WF_NODE_ID + ':' + Boolean(process.env.ORCA_WF_META_DIR))"`
      const createdOk = await control.createRun({
        sessionId: 'sess_shell_ok_001',
        mode: 'dag_workflow',
        nodes: [
          {
            nodeId: 'n1_shell',
            title: 'Echo Env',
            cliId: 'shell',
            model: null,
            effort: null,
            prompt: okCmd,
            workspacePolicy: 'none'
          }
        ],
        edges: []
      })
      expect(createdOk.ok).toBe(true)
      if (!createdOk.ok) {
        return
      }
      const runIdOk = createdOk.data.snapshot.run.runId
      await control.startRun({ runId: runIdOk, idempotencyKey: 'start_ok_001' })
      await waitForNodeStatus(control, runIdOk, 'n1_shell', ['Done', 'Error'])

      const detailOk = await control.readNodeDetail({ runId: runIdOk, nodeId: 'n1_shell' })
      expect(detailOk?.node.status).toBe('Done')
      expect(detailOk?.node.usage.inputTokens).toBe(0)
      expect(detailOk?.node.usage.outputTokens).toBe(0)
      expect(detailOk?.manifest?.summary).toContain(`SHELL_OK:${runIdOk}:n1_shell:true`)
      expect(detailOk?.manifest?.summary).not.toContain('# Task (Node:')

      // Run 2: non-zero exit code -> Error with captured stderr/stdout + Spotlight command edit -> Retry -> Done.
      const failCmd = `node -e "console.error('CHECK_FAILED_42'); process.exit(2)"`
      const createdFail = await control.createRun({
        sessionId: 'sess_shell_fail_002',
        mode: 'dag_workflow',
        nodes: [
          {
            nodeId: 'n1_shell',
            title: 'Failing Check',
            cliId: 'shell',
            prompt: failCmd,
            workspacePolicy: 'none'
          }
        ],
        edges: []
      })
      expect(createdFail.ok).toBe(true)
      if (!createdFail.ok) {
        return
      }
      const runIdFail = createdFail.data.snapshot.run.runId
      await control.startRun({ runId: runIdFail, idempotencyKey: 'start_fail_002' })
      await waitForNodeStatus(control, runIdFail, 'n1_shell', ['Error'])

      const snapFail = control.readSnapshot(runIdFail)!
      expect(snapFail.nodes[0].lastError?.message).toContain('CHECK_FAILED_42')

      const updated = await control.updateNodeConfig({
        runId: runIdFail,
        nodeId: 'n1_shell',
        idempotencyKey: 'cfg_shell_fix_001',
        cliId: 'shell',
        model: null,
        effort: null,
        prompt: `node -e "console.log('FIXED_SHELL_OK')"`
      })
      expect(updated.ok).toBe(true)
      await control.retryNode({
        runId: runIdFail,
        nodeId: 'n1_shell',
        idempotencyKey: 'retry_shell_001'
      })
      await waitForNodeStatus(control, runIdFail, 'n1_shell', ['Done', 'Error'])
      const fixedDetail = await control.readNodeDetail({ runId: runIdFail, nodeId: 'n1_shell' })
      expect(fixedDetail?.node.status).toBe('Done')
      expect(fixedDetail?.manifest?.summary).toContain('FIXED_SHELL_OK')
    } finally {
      db.close()
    }
  })
})

describe('Phase 4A: workflow_templates CRUD & builtins', () => {
  it('returns 3 dynamic built-in templates and supports custom template save/list/delete', async () => {
    const root = makeTempDir('orca-wf-tpl-')
    const db = new WorkflowDb(join(root, 'workflow.sqlite'))
    const sandbox = new NodeSandboxManager({
      worktreeRoot: join(root, 'wt'),
      runDataRoot: join(root, 'runs'),
      db
    })
    const engine = new WorkflowEngine(db, sandbox, new CliAdapterRegistry())
    const control = new WorkflowControlService(engine, makeMockRadar())

    const initial = await control.listTemplates()
    expect(initial.templates.filter((t) => t.isBuiltin)).toHaveLength(3)
    expect(initial.templates.map((t) => t.templateId)).toEqual([
      'builtin_fast_single',
      'builtin_write_review',
      'builtin_write_verify_review'
    ])
    const verifyTpl = initial.templates[2]
    expect(verifyTpl.stages[1].nodes[0].cliId).toBe('shell')
    expect(verifyTpl.stages[1].edgeTransferMode).toBe('inherit_patch')

    // Reject deleting built-in template.
    const delBuiltin = control.deleteTemplate('builtin_fast_single')
    expect(delBuiltin.ok).toBe(false)

    // Save custom template.
    const saved = control.saveTemplate({
      name: '我的常用校验流',
      description: '实现 + 单测',
      stages: [
        {
          edgeTransferMode: 'summary_diff',
          nodes: [
            {
              title: '编写代码',
              cliId: 'codex',
              model: 'gpt-6-luna',
              effort: 'medium',
              role: 'executor',
              prompt: '',
              approvalPolicy: 'auto'
            }
          ]
        },
        {
          edgeTransferMode: 'inherit_patch',
          nodes: [
            {
              title: '跑单测',
              cliId: 'shell',
              model: null,
              effort: null,
              role: 'executor',
              prompt: 'pnpm test',
              workspacePolicy: 'readonly_base',
              approvalPolicy: 'auto'
            }
          ]
        }
      ]
    })
    expect(saved.ok).toBe(true)
    if (!saved.ok) {
      return
    }
    // Shell node readonly_base gets sanitized to isolated_worktree.
    expect(saved.data.template.stages[1].nodes[0].workspacePolicy).toBe('isolated_worktree')

    const afterSave = await control.listTemplates()
    expect(afterSave.templates).toHaveLength(4)

    const delCustom = control.deleteTemplate(saved.data.template.templateId)
    expect(delCustom.ok).toBe(true)
    const afterDelete = await control.listTemplates()
    expect(afterDelete.templates).toHaveLength(3)
    db.close()
  })
})

describe('Phase 4A: AI draft planner parser, sanitization & cancellation', () => {
  it('strips markdown fences/preamble, remaps offline CLIs/invalid models, and enforces non-Git & shell guardrails', () => {
    const noisyOutput = `好的，我为你规划了以下方案：
\`\`\`json
{
  "title": "重构鉴权并校验",
  "rationale": "先实现再跑 0 Token 单测最后审阅",
  "stages": [
    {
      "edgeTransferMode": "summary_diff",
      "nodes": [
        {
          "title": "主代码实现",
          "cliId": "agy",
          "model": "nonexistent-model",
          "effort": "max",
          "role": "executor",
          "prompt": "实现 refresh token",
          "workspacePolicy": "isolated_worktree",
          "approvalPolicy": "auto"
        }
      ]
    },
    {
      "edgeTransferMode": "inherit_patch",
      "nodes": [
        {
          "title": "运行测试",
          "cliId": "shell",
          "model": "should-be-cleared",
          "effort": "high",
          "role": "reviewer",
          "prompt": "pnpm test",
          "workspacePolicy": "readonly_base",
          "approvalPolicy": "auto"
        }
      ]
    },
    {
      "edgeTransferMode": "inherit_patch",
      "nodes": [
        {
          "title": "安全审阅",
          "cliId": "kiro",
          "model": "auto",
          "effort": "high",
          "role": "reviewer",
          "prompt": "检查并发安全",
          "workspacePolicy": "readonly_base",
          "approvalPolicy": "after_run"
        }
      ]
    }
  ]
}
\`\`\`
希望这个草案对你有帮助！`

    const onlineOnly = MOCK_CLIS.filter((c) => c.online)
    const gitParsed = parseAndSanitizePlannerOutput(noisyOutput, {
      workspacePolicy: 'isolated_worktree',
      onlineClis: onlineOnly,
      fallbackTitle: '默认标题'
    })
    expect(gitParsed.ok).toBe(true)
    if (!gitParsed.ok) {
      return
    }
    // Stage 1: offline agy remapped to online codex + valid model + clamped effort.
    expect(gitParsed.stages[0].nodes[0].cliId).toBe('codex')
    expect(gitParsed.stages[0].nodes[0].model).toBe('gpt-6-luna')
    expect(gitParsed.stages[0].nodes[0].effort).toBe('medium')
    // Stage 2: shell forced model=null, effort=null, workspacePolicy=isolated_worktree (never readonly_base), inherit_patch allowed.
    expect(gitParsed.stages[1].nodes[0].cliId).toBe('shell')
    expect(gitParsed.stages[1].nodes[0].model).toBeNull()
    expect(gitParsed.stages[1].nodes[0].effort).toBeNull()
    expect(gitParsed.stages[1].nodes[0].workspacePolicy).toBe('isolated_worktree')
    expect(gitParsed.stages[1].edgeTransferMode).toBe('inherit_patch')
    // Stage 3: kiro auto strips unsupported effort; readonly_base cannot inherit_patch.
    expect(gitParsed.stages[2].nodes[0].effort).toBeNull()
    expect(gitParsed.stages[2].edgeTransferMode).toBe('summary_diff')

    // Non-Git mode strips inherit_patch and readonly_base completely.
    const nonGitParsed = parseAndSanitizePlannerOutput(noisyOutput, {
      workspacePolicy: 'none',
      onlineClis: onlineOnly,
      fallbackTitle: '默认标题'
    })
    expect(nonGitParsed.ok).toBe(true)
    if (!nonGitParsed.ok) {
      return
    }
    expect(nonGitParsed.stages.every((s) => s.edgeTransferMode === 'summary_diff')).toBe(true)
    expect(
      nonGitParsed.stages.every((s) => s.nodes.every((n) => n.workspacePolicy === 'none'))
    ).toBe(true)
  })

  it('terminates in-flight planner process cleanly on cancel()', async () => {
    const adapters = new CliAdapterRegistry()
    let terminateCalled = false
    let resolveDone!: (val: unknown) => void
    const fakeDone = new Promise((r) => {
      resolveDone = r
    })
    adapters.spawnExecutionAsync = async (req) => ({
      executionId: req.executionId,
      pid: 99999,
      containment: 'best_effort',
      spawned: Promise.resolve(true),
      done: fakeDone as Promise<never>,
      terminate: async () => {
        terminateCalled = true
        resolveDone({
          exitCode: null,
          timedOut: false,
          cancelled: true,
          authBlocked: false,
          exitProof: 'verified_job',
          assistantSummary: '',
          rawStdoutTail: '',
          rawStderrTail: '',
          nativeSessionId: null,
          usedNativeSession: false,
          usage: { inputTokens: null, outputTokens: null, durationMs: 10 }
        })
        return 'verified_job'
      }
    })

    const planner = new WorkflowDraftPlanner(adapters, makeMockRadar())
    const pending = planner.generate({
      requestId: 'plan_cancel_test_01',
      prompt: '帮我规划一个三阶段重构流程',
      workspacePolicy: 'none'
    })
    await new Promise((r) => setTimeout(r, 25))
    const cancelled = await planner.cancel('plan_cancel_test_01')
    expect(cancelled).toBe(true)
    expect(terminateCalled).toBe(true)

    const result = await pending
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe('RUNTIME_RESTART_INTERRUPTED')
    }
  })

  it('reports PROCESS_TEARDOWN_TIMEOUT on timeout and honors cancel during radar wait', async () => {
    const adapters = new CliAdapterRegistry()
    let spawnCount = 0
    adapters.spawnExecutionAsync = async (req) => {
      spawnCount += 1
      return {
        executionId: req.executionId,
        pid: 99998,
        containment: 'best_effort',
        spawned: Promise.resolve(true),
        done: Promise.resolve({
          exitCode: null,
          timedOut: true,
          cancelled: true,
          authBlocked: false,
          exitProof: 'verified_job',
          assistantSummary: '',
          rawStdoutTail: '',
          rawStderrTail: '',
          nativeSessionId: null,
          usedNativeSession: false,
          usage: { inputTokens: null, outputTokens: null, durationMs: 55_000 }
        }),
        terminate: async () => 'verified_job'
      }
    }

    const plannerTimeout = new WorkflowDraftPlanner(adapters, makeMockRadar())
    const timedOutRes = await plannerTimeout.generate({
      requestId: 'plan_timeout_test_01',
      prompt: '规划超时测试',
      workspacePolicy: 'none'
    })
    expect(timedOutRes.ok).toBe(false)
    if (!timedOutRes.ok) {
      expect(timedOutRes.code).toBe('PROCESS_TEARDOWN_TIMEOUT')
    }

    // Cancel while radar.listClis is still pending -> must never spawn CLI.
    spawnCount = 0
    let releaseRadar!: () => void
    const slowRadar = {
      async listClis(): Promise<WorkflowCliListResult> {
        await new Promise<void>((r) => {
          releaseRadar = r
        })
        return {
          schemaVersion: '1.1.0',
          detectedAt: new Date().toISOString(),
          cached: false,
          platform: process.platform,
          clis: MOCK_CLIS
        }
      }
    } as unknown as CliRadarService

    const plannerSlow = new WorkflowDraftPlanner(adapters, slowRadar)
    const pendingSlow = plannerSlow.generate({
      requestId: 'plan_radar_cancel_01',
      prompt: '雷达等待期取消',
      workspacePolicy: 'none'
    })
    await new Promise((r) => setTimeout(r, 10))
    expect(await plannerSlow.cancel('plan_radar_cancel_01')).toBe(true)
    releaseRadar()
    const slowRes = await pendingSlow
    expect(slowRes.ok).toBe(false)
    if (!slowRes.ok) {
      expect(slowRes.code).toBe('RUNTIME_RESTART_INTERRUPTED')
    }
    expect(spawnCount).toBe(0)
  })
})
