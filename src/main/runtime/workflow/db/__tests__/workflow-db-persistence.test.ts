import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import type { WorkflowOrchestratorDeps } from '../../workflow-orchestrator-contract'
import { WorkflowDb } from '../workflow-db'
import {
  LEGACY_MERGE_META_KEY,
  mergeLegacyWorkflowDatabases,
  resolveStableProfileKey
} from '../workflow-db-legacy-merge'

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

function makeMockDeps(overrides: {
  runtimeId: string
  ownStoreInstallationId?: string
  readStoreInstallationId?: () => Promise<string | undefined>
}): WorkflowOrchestratorDeps {
  return {
    host: {
      runtimeId: overrides.runtimeId,
      ownStoreInstallationId: overrides.ownStoreInstallationId,
      readStoreInstallationId: overrides.readStoreInstallationId ?? (async () => undefined)
    } as unknown as WorkflowOrchestratorDeps['host']
  }
}

describe('Phase 4A stable profileKey & legacy DB merge', () => {
  it('resolves stable profile key from async host.readStoreInstallationId instead of random runtimeId', async () => {
    const depsA = makeMockDeps({
      runtimeId: '11111111-aaaa-4bbb-8ccc-111111111111',
      ownStoreInstallationId: undefined,
      readStoreInstallationId: async () => '9f8e7d6c-5b4a-4321-9876-abcdef012345'
    })
    const depsB = makeMockDeps({
      runtimeId: '22222222-dddd-4eee-8fff-222222222222',
      ownStoreInstallationId: undefined,
      readStoreInstallationId: async () => '9f8e7d6c-5b4a-4321-9876-abcdef012345'
    })
    const keyA = await resolveStableProfileKey(depsA)
    const keyB = await resolveStableProfileKey(depsB)
    expect(keyA).toBe('9f8e7d6c-5b4a-43')
    expect(keyB).toBe(keyA)
    expect(keyA).not.toContain('11111111')
    expect(keyB).not.toContain('22222222')
  })

  it('falls back deterministically to userDataPath hash when installation id is unavailable, never runtimeId', async () => {
    const fakeUserData = makeTempDir('orca-ud-')
    const key1 = await resolveStableProfileKey(
      makeMockDeps({ runtimeId: 'aaaa1111-0000-4000-8000-000000000001' }),
      {
        readUserDataPath: () => fakeUserData,
        loadOrCreateId: async () => {
          throw new Error('disk unavailable')
        }
      }
    )
    const key2 = await resolveStableProfileKey(
      makeMockDeps({ runtimeId: 'bbbb2222-0000-4000-8000-000000000002' }),
      {
        readUserDataPath: () => fakeUserData,
        loadOrCreateId: async () => {
          throw new Error('disk unavailable')
        }
      }
    )
    expect(key1).toBe(key2)
    expect(key1).toMatch(/^[a-f0-9]{16}$/)
  })

  it('idempotently merges legacy pre-3.5.1 and 3.5.1 SQLite DBs without deleting source dirs', () => {
    const wfRoot = makeTempDir('orca-wf-root-')
    const legacyDirOld = join(wfRoot, 'old-uuid-1111')
    const legacyDirNew = join(wfRoot, 'new-uuid-2222')
    const targetDir = join(wfRoot, 'stable-profile')
    mkdirSync(legacyDirOld, { recursive: true })
    mkdirSync(legacyDirNew, { recursive: true })
    mkdirSync(targetDir, { recursive: true })

    // Create an older pre-3.5.1 DB (no thread_id / round_index columns).
    const oldSql = new DatabaseSync(join(legacyDirOld, 'workflow.sqlite'))
    oldSql.exec(`
      CREATE TABLE workflow_runs (
        run_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, title TEXT NOT NULL, mode TEXT NOT NULL,
        repo_path TEXT NOT NULL, base_ref TEXT NOT NULL, base_commit_sha TEXT NOT NULL,
        concurrency_limit INTEGER NOT NULL, state TEXT NOT NULL, spec_json TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE workflow_nodes (
        run_id TEXT NOT NULL, node_id TEXT NOT NULL, record_json TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (run_id, node_id)
      );
      CREATE TABLE workflow_chat_turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, node_id TEXT NOT NULL,
        attempt_seq INTEGER NOT NULL, sub_turn_seq INTEGER NOT NULL,
        user_message TEXT NOT NULL, assistant_summary TEXT NOT NULL, created_at TEXT NOT NULL
      );
    `)
    oldSql
      .prepare(`INSERT INTO workflow_runs VALUES (?, ?, ?, ?, '', '', '', 1, 'Completed', ?, ?, ?)`)
      .run(
        'run_legacyold001',
        'sess_legacyold001',
        'Old Single Chat',
        'single_chat',
        JSON.stringify({ schemaVersion: '1.1.0', mode: 'single_chat', nodes: [], edges: [] }),
        '2026-12-20T00:00:00.000Z',
        '2026-12-20T00:01:00.000Z'
      )
    oldSql
      .prepare(`INSERT INTO workflow_nodes VALUES (?, ?, ?, ?)`)
      .run(
        'run_legacyold001',
        'chat_main',
        JSON.stringify({ runId: 'run_legacyold001', nodeId: 'chat_main', status: 'Done' }),
        '2026-12-20T00:01:00.000Z'
      )
    oldSql
      .prepare(
        `INSERT INTO workflow_chat_turns (run_id, node_id, attempt_seq, sub_turn_seq, user_message, assistant_summary, created_at)
         VALUES (?, ?, 1, 1, 'hello', 'world', ?)`
      )
      .run('run_legacyold001', 'chat_main', '2026-12-20T00:01:00.000Z')
    oldSql.close()

    // Create a newer 3.5.1 DB using WorkflowDb.
    const newLegacyDb = new WorkflowDb(join(legacyDirNew, 'workflow.sqlite'))
    newLegacyDb.insertRun({
      runId: 'run_legacynew002',
      sessionId: 'sess_legacynew002',
      threadId: 'thr_shared001',
      roundIndex: 2,
      title: 'DAG Round 2',
      mode: 'dag_workflow',
      repoPath: null,
      baseRef: null,
      baseCommitSha: null,
      concurrencyLimit: 2,
      state: 'Completed',
      spec: {
        schemaVersion: '1.1.0',
        sessionId: 'sess_legacynew002',
        runId: 'run_legacynew002',
        threadId: 'thr_shared001',
        roundIndex: 2,
        title: 'DAG Round 2',
        mode: 'dag_workflow',
        repoPath: null,
        baseRef: null,
        concurrencyLimit: 2,
        globalConstraints: [],
        nodes: [],
        edges: []
      },
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:05:00.000Z'
    })
    newLegacyDb.close()

    // Merge into target stable DB.
    const targetDb = new WorkflowDb(join(targetDir, 'workflow.sqlite'))
    const firstReport = mergeLegacyWorkflowDatabases(targetDb, {
      wfRootDir: wfRoot,
      currentDirName: 'stable-profile',
      respectEnvOverride: false
    })
    expect(firstReport.skipped).toBe(false)
    expect(firstReport.scannedDirs).toBe(2)
    expect(firstReport.mergedRuns).toBe(2)
    expect(targetDb.getMeta(LEGACY_MERGE_META_KEY)).not.toBeNull()

    const oldRun = targetDb.getRun('run_legacyold001')
    expect(oldRun?.threadId).toBe('run_legacyold001')
    expect(oldRun?.roundIndex).toBe(1)
    expect(targetDb.listChatTurns('run_legacyold001', 'chat_main')).toHaveLength(1)

    const newRun = targetDb.getRun('run_legacynew002')
    expect(newRun?.threadId).toBe('thr_shared001')
    expect(newRun?.roundIndex).toBe(2)

    // Source legacy directories must remain untouched as read-only backups.
    expect(existsSync(join(legacyDirOld, 'workflow.sqlite'))).toBe(true)
    expect(existsSync(join(legacyDirNew, 'workflow.sqlite'))).toBe(true)

    // Second run is strictly skipped (idempotent).
    const secondReport = mergeLegacyWorkflowDatabases(targetDb, {
      wfRootDir: wfRoot,
      currentDirName: 'stable-profile',
      respectEnvOverride: false
    })
    expect(secondReport.skipped).toBe(true)
    expect(targetDb.listChatTurns('run_legacyold001', 'chat_main')).toHaveLength(1)
    targetDb.close()
  })

  it('retries failed/corrupt legacy DB on subsequent startup instead of permanently skipping it', () => {
    const wfRoot = makeTempDir('orca-wf-retry-')
    const brokenDir = join(wfRoot, 'locked-uuid-3333')
    const targetDir = join(wfRoot, 'stable-profile')
    mkdirSync(brokenDir, { recursive: true })
    mkdirSync(targetDir, { recursive: true })
    // Create a directory at workflow.sqlite path to simulate an unreadable/locked file.
    mkdirSync(join(brokenDir, 'workflow.sqlite'), { recursive: true })

    const targetDb = new WorkflowDb(join(targetDir, 'workflow.sqlite'))
    try {
      const first = mergeLegacyWorkflowDatabases(targetDb, {
        wfRootDir: wfRoot,
        currentDirName: 'stable-profile',
        respectEnvOverride: false
      })
      expect(first.skipped).toBe(false)
      const meta1 = JSON.parse(targetDb.getMeta(LEGACY_MERGE_META_KEY) ?? '{}') as {
        allCompleted?: boolean
      }
      expect(meta1.allCompleted).toBe(false)

      // Replace the simulated failure with a valid legacy DB and re-run merge.
      rmSync(join(brokenDir, 'workflow.sqlite'), { recursive: true, force: true })
      const validLegacy = new WorkflowDb(join(brokenDir, 'workflow.sqlite'))
      validLegacy.insertRun({
        runId: 'run_recovered003',
        sessionId: 'sess_recovered003',
        threadId: 'run_recovered003',
        roundIndex: 1,
        title: 'Recovered After Lock',
        mode: 'single_chat',
        repoPath: null,
        baseRef: null,
        baseCommitSha: null,
        concurrencyLimit: 1,
        state: 'Completed',
        spec: {
          schemaVersion: '1.1.0',
          sessionId: 'sess_recovered003',
          runId: 'run_recovered003',
          title: 'Recovered After Lock',
          mode: 'single_chat',
          repoPath: null,
          baseRef: null,
          concurrencyLimit: 1,
          globalConstraints: [],
          nodes: [],
          edges: []
        },
        createdAt: '2026-12-22T00:00:00.000Z',
        updatedAt: '2026-12-22T00:01:00.000Z'
      })
      validLegacy.close()

      const second = mergeLegacyWorkflowDatabases(targetDb, {
        wfRootDir: wfRoot,
        currentDirName: 'stable-profile',
        respectEnvOverride: false
      })
      expect(second.skipped).toBe(false)
      expect(second.mergedRuns).toBe(1)
      expect(targetDb.getRun('run_recovered003')?.title).toBe('Recovered After Lock')
    } finally {
      targetDb.close()
    }
  })
})
