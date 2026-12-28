import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  WorkflowCliListResult,
  WorkflowEventRecord
} from '../../../../../shared/workflow/workflow-types'
import { CliAdapterRegistry } from '../../adapters/cli-adapter-registry'
import type { CliAdapterRunRequest, CliExecutionHandle } from '../../adapters/cli-adapter-types'
import type { CliRadarService } from '../../adapters/cli-radar-service'
import { WorkflowDb } from '../../db/workflow-db'
import { NodeSandboxManager } from '../../sandbox/node-sandbox-manager'
import { WorkflowControlService } from '../workflow-control-service'
import { WorkflowEngine } from '../workflow-engine'

function makeStubRadar(): CliRadarService {
  const catalog: WorkflowCliListResult = {
    schemaVersion: '1.1.0',
    detectedAt: '2026-12-27T00:00:00.000Z',
    cached: true,
    platform: process.platform,
    clis: [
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
        authDetail: 'ok',
        capabilitiesSource: 'live_verified',
        capabilities: {
          nonInteractive: true,
          streamingJson: true,
          readonlySupported: true,
          interruptVerified: true
        },
        adapterRegistered: true,
        latencyMs: 1,
        availableModels: [
          {
            id: 'gpt-6-luna',
            label: 'gpt-6-luna',
            defaultEffort: 'medium',
            supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max']
          },
          {
            id: 'gpt-5.6-lite',
            label: 'gpt-5.6-lite',
            defaultEffort: 'medium',
            supportedEfforts: ['low', 'medium']
          }
        ],
        defaultModel: 'gpt-6-luna',
        supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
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
        authDetail: 'ok',
        capabilitiesSource: 'live_verified',
        capabilities: {
          nonInteractive: true,
          streamingJson: true,
          readonlySupported: true,
          interruptVerified: true
        },
        adapterRegistered: true,
        latencyMs: 1,
        availableModels: [
          { id: 'auto', label: 'auto', supportedEfforts: [] },
          { id: 'claude-sonnet-4.5', label: 'claude-sonnet-4.5' }
        ],
        defaultModel: 'auto',
        supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        effortSupport: 'model_dependent'
      },
      {
        id: 'gemini',
        name: 'Google Gemini CLI',
        primary: true,
        installed: false,
        online: false,
        status: 'offline',
        command: null,
        executable: null,
        version: null,
        authDetail: null,
        capabilitiesSource: 'declared_profile',
        capabilities: {
          nonInteractive: true,
          streamingJson: true,
          readonlySupported: false,
          interruptVerified: false
        },
        adapterRegistered: false,
        latencyMs: 1,
        availableModels: [{ id: 'gemini-2.5-pro', label: 'gemini-2.5-pro' }],
        defaultModel: 'gemini-2.5-pro',
        supportedEfforts: [],
        effortSupport: 'none'
      }
    ]
  }
  return {
    listClis: async () => catalog
  } as unknown as CliRadarService
}

function makeFakeExecutionHandle(executionId: string): CliExecutionHandle {
  return {
    executionId,
    pid: 12345,
    containment: 'best_effort',
    spawned: Promise.resolve(true),
    done: Promise.resolve({
      exitCode: 0,
      timedOut: false,
      cancelled: false,
      authBlocked: false,
      exitProof: 'verified_root_only',
      assistantSummary: 'mock ok',
      rawStdoutTail: 'mock ok',
      rawStderrTail: '',
      nativeSessionId: null,
      usedNativeSession: false,
      usage: { inputTokens: 10, outputTokens: 5, durationMs: 50 }
    }),
    terminate: async () => 'verified_tree_taskkill'
  }
}

async function waitForNodeStatus(
  db: WorkflowDb,
  runId: string,
  nodeId: string,
  expected: string
): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    if (db.getNode(runId, nodeId)?.status === expected) {
      return
    }
    await new Promise((r) => setTimeout(r, 15))
  }
}

describe('workflow.node.updateConfig backend guards, persistence, and execution dispatch', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of tempDirs.splice(0)) {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // Ignore cleanup errors
      }
    }
  })

  function setupHarness() {
    const root = mkdtempSync(join(tmpdir(), 'orca-wf-nodecfg-'))
    tempDirs.push(root)
    const db = new WorkflowDb(join(root, 'workflow.sqlite'))
    const sandbox = new NodeSandboxManager({
      worktreeRoot: join(root, 'wt'),
      runDataRoot: join(root, 'runs'),
      db
    })
    const adapters = new CliAdapterRegistry()
    const engine = new WorkflowEngine(db, sandbox, adapters)
    const control = new WorkflowControlService(engine, makeStubRadar())
    return { db, adapters, engine, control }
  }

  it('persists Idle node CLI/model/effort changes, broadcasts event, and launches with new config', async () => {
    const { db, adapters, control } = setupHarness()
    try {
      const created = await control.createRun({
        sessionId: 'sess_nodecfg01',
        title: 'Idle 动态切换测试',
        mode: 'dag_workflow',
        nodes: [
          {
            nodeId: 'n1_main',
            title: '主实现',
            cliId: 'codex',
            model: 'gpt-6-luna',
            effort: 'medium',
            prompt: '执行任务',
            workspacePolicy: 'none'
          }
        ]
      })
      expect(created.ok).toBe(true)
      if (!created.ok) {
        return
      }
      const runId = created.data.snapshot.run.runId
      const initialRevision = created.data.snapshot.nodes[0].revision
      const events: WorkflowEventRecord[] = []
      const unsub = control.subscribeEvents({ runId, afterSeq: 0 }, (evt) => events.push(evt))

      // Stale expectedRevision must fail with REVISION_CONFLICT
      const stale = await control.updateNodeConfig({
        runId,
        nodeId: 'n1_main',
        idempotencyKey: 'cfg_idle_stale',
        expectedRevision: initialRevision + 99,
        cliId: 'kiro',
        model: 'claude-sonnet-4.5',
        effort: 'high'
      })
      expect(stale.ok).toBe(false)
      if (!stale.ok) {
        expect(stale.code).toBe('REVISION_CONFLICT')
      }

      const updated = await control.updateNodeConfig({
        runId,
        nodeId: 'n1_main',
        idempotencyKey: 'cfg_idle_01',
        expectedRevision: initialRevision,
        cliId: 'kiro',
        model: 'claude-sonnet-4.5',
        effort: 'high'
      })
      expect(updated.ok).toBe(true)
      if (!updated.ok) {
        return
      }
      expect(updated.data.effortAdjusted).toBe(false)
      expect(updated.data.nodeSpec.cliId).toBe('kiro')
      expect(updated.data.nodeSpec.model).toBe('claude-sonnet-4.5')
      expect(updated.data.nodeSpec.effort).toBe('high')

      // Verify persisted in SQLite & event emitted
      const reloaded = db.getRun(runId)!
      expect(reloaded.spec.nodes[0].cliId).toBe('kiro')
      expect(reloaded.spec.nodes[0].model).toBe('claude-sonnet-4.5')
      expect(reloaded.spec.nodes[0].effort).toBe('high')
      expect(events.some((e) => e.type === 'node.config_updated')).toBe(true)
      unsub()

      // Verify scheduler dispatches using updated CLI, model & effort
      const capturedReqs: CliAdapterRunRequest[] = []
      vi.spyOn(adapters, 'spawnExecution').mockImplementation((req) => {
        capturedReqs.push(req)
        return makeFakeExecutionHandle(req.executionId)
      })
      const started = await control.startRun({ runId, idempotencyKey: 'start_idle_01' })
      expect(started.ok).toBe(true)
      await waitForNodeStatus(db, runId, 'n1_main', 'Done')

      expect(capturedReqs).toHaveLength(1)
      expect(capturedReqs[0].cliId).toBe('kiro')
      expect(capturedReqs[0].model).toBe('claude-sonnet-4.5')
      expect(capturedReqs[0].effort).toBe('high')
    } finally {
      db.close()
    }
  })

  it('allows Error node config update and uses new config on retry', async () => {
    const { db, adapters, control } = setupHarness()
    try {
      const created = await control.createRun({
        sessionId: 'sess_nodecfg02',
        title: 'Error 重跑换模型测试',
        mode: 'dag_workflow',
        nodes: [
          {
            nodeId: 'n1_err',
            title: '报错节点',
            cliId: 'kiro',
            model: 'claude-sonnet-4.5',
            effort: 'low',
            prompt: '执行任务',
            workspacePolicy: 'none'
          }
        ]
      })
      expect(created.ok).toBe(true)
      if (!created.ok) {
        return
      }
      const runId = created.data.snapshot.run.runId
      const now = new Date().toISOString()
      db.updateRunState(runId, 'Failed', now)
      const node = db.getNode(runId, 'n1_err')!
      node.status = 'Error'
      node.attemptSeq = 1
      node.nativeSessionId = 'kiro_old_sess'
      db.upsertNode(node, now)

      const updated = await control.updateNodeConfig({
        runId,
        nodeId: 'n1_err',
        idempotencyKey: 'cfg_err_01',
        cliId: 'codex',
        model: 'gpt-6-luna',
        effort: 'xhigh'
      })
      expect(updated.ok).toBe(true)
      expect(db.getNode(runId, 'n1_err')?.nativeSessionId).toBeNull()

      const capturedReqs: CliAdapterRunRequest[] = []
      vi.spyOn(adapters, 'spawnExecution').mockImplementation((req) => {
        capturedReqs.push(req)
        return makeFakeExecutionHandle(req.executionId)
      })
      const retried = await control.retryNode({
        runId,
        nodeId: 'n1_err',
        idempotencyKey: 'retry_err_01',
        abortIfRunning: false
      })
      expect(retried.ok).toBe(true)
      await waitForNodeStatus(db, runId, 'n1_err', 'Done')

      expect(capturedReqs).toHaveLength(1)
      expect(capturedReqs[0].cliId).toBe('codex')
      expect(capturedReqs[0].model).toBe('gpt-6-luna')
      expect(capturedReqs[0].effort).toBe('xhigh')
    } finally {
      db.close()
    }
  })

  it('atomically rejects Running, WaitingApproval, Done, and Skipped nodes', async () => {
    const { db, control } = setupHarness()
    try {
      const created = await control.createRun({
        sessionId: 'sess_nodecfg03',
        title: '锁定态拒绝测试',
        mode: 'dag_workflow',
        nodes: [
          {
            nodeId: 'n1_lock',
            title: '锁定节点',
            cliId: 'codex',
            model: 'gpt-6-luna',
            effort: 'medium',
            prompt: '执行任务',
            workspacePolicy: 'none'
          }
        ]
      })
      expect(created.ok).toBe(true)
      if (!created.ok) {
        return
      }
      const runId = created.data.snapshot.run.runId
      const lockedStatuses = ['Running', 'WaitingApproval', 'Done', 'Skipped'] as const

      for (const status of lockedStatuses) {
        const node = db.getNode(runId, 'n1_lock')!
        node.status = status
        db.upsertNode(node, new Date().toISOString())

        const res = await control.updateNodeConfig({
          runId,
          nodeId: 'n1_lock',
          idempotencyKey: `cfg_locked_${status}`,
          cliId: 'kiro',
          model: 'claude-sonnet-4.5',
          effort: 'high'
        })
        expect(res.ok).toBe(false)
        if (!res.ok) {
          expect(res.code).toBe('INVALID_STATE_TRANSITION')
        }
        expect(db.getRun(runId)!.spec.nodes[0].cliId).toBe('codex')
      }
    } finally {
      db.close()
    }
  })

  it('blocks cross-CLI switch on Paused node with suspended session while allowing same-CLI model/effort change', async () => {
    const { db, control } = setupHarness()
    try {
      const created = await control.createRun({
        sessionId: 'sess_nodecfg04',
        title: 'Paused 挂起会话门禁测试',
        mode: 'dag_workflow',
        nodes: [
          {
            nodeId: 'n1_pause',
            title: '暂停节点',
            cliId: 'codex',
            model: 'gpt-6-luna',
            effort: 'medium',
            prompt: '执行任务',
            workspacePolicy: 'none'
          }
        ]
      })
      expect(created.ok).toBe(true)
      if (!created.ok) {
        return
      }
      const runId = created.data.snapshot.run.runId
      const node = db.getNode(runId, 'n1_pause')!
      node.status = 'Paused'
      node.nativeSessionId = 'thr_codex_active_01'
      db.upsertNode(node, new Date().toISOString())

      // Cross-CLI switch must be rejected
      const crossCli = await control.updateNodeConfig({
        runId,
        nodeId: 'n1_pause',
        idempotencyKey: 'cfg_pause_cross',
        cliId: 'kiro',
        model: 'claude-sonnet-4.5',
        effort: 'high'
      })
      expect(crossCli.ok).toBe(false)
      if (!crossCli.ok) {
        expect(crossCli.code).toBe('INVALID_STATE_TRANSITION')
        expect(crossCli.message).toContain('retry')
      }
      expect(db.getRun(runId)!.spec.nodes[0].cliId).toBe('codex')

      // Same-CLI model & effort update succeeds and keeps nativeSessionId intact
      const sameCli = await control.updateNodeConfig({
        runId,
        nodeId: 'n1_pause',
        idempotencyKey: 'cfg_pause_same',
        cliId: 'codex',
        model: 'gpt-6-luna',
        effort: 'high'
      })
      expect(sameCli.ok).toBe(true)
      expect(db.getRun(runId)!.spec.nodes[0].effort).toBe('high')
      expect(db.getNode(runId, 'n1_pause')?.nativeSessionId).toBe('thr_codex_active_01')
    } finally {
      db.close()
    }
  })

  it('auto-converges incompatible effort (Kiro auto -> null, limited model -> default) and rejects unregistered CLI', async () => {
    const { db, control } = setupHarness()
    try {
      const created = await control.createRun({
        sessionId: 'sess_nodecfg05',
        title: '档位收敛与合法性校验',
        mode: 'dag_workflow',
        nodes: [
          {
            nodeId: 'n1_conv',
            title: '收敛测试',
            cliId: 'codex',
            model: 'gpt-6-luna',
            effort: 'high',
            prompt: '执行任务',
            workspacePolicy: 'none'
          }
        ]
      })
      expect(created.ok).toBe(true)
      if (!created.ok) {
        return
      }
      const runId = created.data.snapshot.run.runId

      // Kiro auto clears effort to null
      const kiroAuto = await control.updateNodeConfig({
        runId,
        nodeId: 'n1_conv',
        idempotencyKey: 'cfg_kiro_auto',
        cliId: 'kiro',
        model: 'auto',
        effort: 'high'
      })
      expect(kiroAuto.ok).toBe(true)
      if (kiroAuto.ok) {
        expect(kiroAuto.data.effortAdjusted).toBe(true)
        expect(kiroAuto.data.nodeSpec.effort).toBeNull()
      }

      // Model with supportedEfforts ['low', 'medium'] converges 'xhigh' -> defaultEffort 'medium'
      const limitedModel = await control.updateNodeConfig({
        runId,
        nodeId: 'n1_conv',
        idempotencyKey: 'cfg_limited_effort',
        cliId: 'codex',
        model: 'gpt-5.6-lite',
        effort: 'xhigh'
      })
      expect(limitedModel.ok).toBe(true)
      if (limitedModel.ok) {
        expect(limitedModel.data.effortAdjusted).toBe(true)
        expect(limitedModel.data.nodeSpec.effort).toBe('medium')
      }

      // Unregistered CLI rejected
      const unregistered = await control.updateNodeConfig({
        runId,
        nodeId: 'n1_conv',
        idempotencyKey: 'cfg_unreg_cli',
        cliId: 'gemini',
        model: 'gemini-2.5-pro',
        effort: null
      })
      expect(unregistered.ok).toBe(false)
      if (!unregistered.ok) {
        expect(unregistered.code).toBe('CLI_UNAVAILABLE')
      }

      // Unknown model rejected
      const unknownModel = await control.updateNodeConfig({
        runId,
        nodeId: 'n1_conv',
        idempotencyKey: 'cfg_unknown_model',
        cliId: 'codex',
        model: 'non-existent-model',
        effort: 'medium'
      })
      expect(unknownModel.ok).toBe(false)
      if (!unknownModel.ok) {
        expect(unknownModel.code).toBe('SCHEMA_VALIDATION_FAILED')
      }
    } finally {
      db.close()
    }
  })
})
