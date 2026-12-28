import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CliAdapterRegistry } from '../../adapters/cli-adapter-registry'
import { WorkflowDb } from '../../db/workflow-db'
import { NodeSandboxManager } from '../../sandbox/node-sandbox-manager'
import { WorkflowControlService } from '../workflow-control-service'
import { WorkflowEngine } from '../workflow-engine'

describe('WorkflowControlService multi-round threadId & roundIndex continuity', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // Ignore cleanup errors on temp dirs
      }
    }
  })

  it('defaults threadId=runId, roundIndex=1 and carries terminal summary into Round 2 first-stage nodes without mutating Round 1', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-wf-thread-'))
    tempDirs.push(root)
    const db = new WorkflowDb(join(root, 'workflow.sqlite'))
    try {
      const sandbox = new NodeSandboxManager({
        worktreeRoot: join(root, 'wt'),
        runDataRoot: join(root, 'runs'),
        db
      })
      const engine = new WorkflowEngine(db, sandbox, new CliAdapterRegistry())
      const control = new WorkflowControlService(engine)

      const round1Res = await control.createRun({
        sessionId: 'sess_threadtest01',
        title: '鉴权模块多轮编排',
        mode: 'dag_workflow',
        nodes: [
          {
            nodeId: 'n1_codex',
            title: '实现',
            cliId: 'codex',
            prompt: '第 1 轮实现任务',
            workspacePolicy: 'none'
          },
          {
            nodeId: 'n2_codex',
            title: '审阅',
            cliId: 'codex',
            prompt: '第 1 轮审阅任务',
            workspacePolicy: 'none'
          }
        ],
        edges: [
          {
            edgeId: 'edge_1_n1_n2',
            from: 'n1_codex',
            to: 'n2_codex',
            kind: 'data_and_order'
          }
        ]
      })
      expect(round1Res.ok).toBe(true)
      if (!round1Res.ok) {
        return
      }
      const r1Run = round1Res.data.snapshot.run
      expect(r1Run.threadId).toBe(r1Run.runId)
      expect(r1Run.roundIndex).toBe(1)

      // Simulate Round 1 terminal node finishing with a manifest summary
      const now = new Date().toISOString()
      const n2 = db.getNode(r1Run.runId, 'n2_codex')!
      n2.status = 'Done'
      n2.currentManifestId = 'man_r1_final'
      db.upsertNode(n2, now)
      db.saveManifest({
        manifestId: 'man_r1_final',
        runId: r1Run.runId,
        nodeId: 'n2_codex',
        attemptSeq: 1,
        baseCommitSha: null,
        summary: '已完成 Refresh Token 轮换并修复竞态锁。',
        changedFiles: [],
        patchFilePath: null,
        patchTruncated: false,
        patchBytes: 0,
        artifacts: [],
        superseded: false,
        createdAt: now
      })

      // Create Round 2 in the same threadId
      const round2Res = await control.createRun({
        sessionId: 'sess_threadtest02',
        threadId: r1Run.threadId,
        roundIndex: 2,
        title: '鉴权模块多轮编排',
        mode: 'dag_workflow',
        nodes: [
          {
            nodeId: 'n1_codex',
            title: '补充单测',
            cliId: 'codex',
            prompt: '第 2 轮补充边界单测',
            workspacePolicy: 'none'
          },
          {
            nodeId: 'n2_codex',
            title: '最终复核',
            cliId: 'codex',
            prompt: '第 2 轮最终复核',
            workspacePolicy: 'none'
          }
        ],
        edges: [
          {
            edgeId: 'edge_1_n1_n2',
            from: 'n1_codex',
            to: 'n2_codex',
            kind: 'data_and_order'
          }
        ]
      })
      expect(round2Res.ok).toBe(true)
      if (!round2Res.ok) {
        return
      }
      const r2Run = round2Res.data.snapshot.run
      expect(r2Run.runId).not.toBe(r1Run.runId)
      expect(r2Run.threadId).toBe(r1Run.threadId)
      expect(r2Run.roundIndex).toBe(2)

      // First-stage node receives previous round terminal summary; downstream stage does not
      expect(r2Run.spec.nodes[0].prompt).toContain('[上一轮（第 1 轮）最终结论参考]')
      expect(r2Run.spec.nodes[0].prompt).toContain('已完成 Refresh Token 轮换并修复竞态锁。')
      expect(r2Run.spec.nodes[1].prompt).not.toContain('[上一轮（第 1 轮）最终结论参考]')

      // Round 1 remains immutable in DB and listRuns reports both with threadId & roundIndex
      const r1Reloaded = db.getRun(r1Run.runId)!
      expect(r1Reloaded.spec.nodes[0].prompt).toBe('第 1 轮实现任务')
      const listed = control.listRuns({ limit: 20, offset: 0 })
      expect(listed.runs).toHaveLength(2)
      expect(listed.runs.every((r) => r.threadId === r1Run.threadId)).toBe(true)
      expect(listed.runs.map((r) => r.roundIndex).sort()).toEqual([1, 2])
    } finally {
      db.close()
    }
  })
})
