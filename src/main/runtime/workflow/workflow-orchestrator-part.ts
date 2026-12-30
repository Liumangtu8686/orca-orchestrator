import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeSync
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { CliAdapterRegistry } from './adapters/cli-adapter-registry'
import { WorkflowDb } from './db/workflow-db'
import {
  defaultWorkflowRootDir,
  mergeLegacyWorkflowDatabases,
  resolveStableProfileKey
} from './db/workflow-db-legacy-merge'
import { WorkflowControlService } from './engine/workflow-control-service'
import { WorkflowEngine } from './engine/workflow-engine'
import { NodeSandboxManager } from './sandbox/node-sandbox-manager'
import { reclaimWorkflowSandboxes } from './sandbox/sandbox-gc'
import type {
  WorkflowOrchestrator,
  WorkflowOrchestratorDeps
} from './workflow-orchestrator-contract'

export type WorkflowRuntimePaths = {
  dbPath: string
  worktreeRoot: string
  runDataRoot: string
  ownerLockPath?: string
}

async function resolveScopedWorkflowPaths(
  deps: WorkflowOrchestratorDeps
): Promise<WorkflowRuntimePaths> {
  const envOverride = process.env.ORCA_WORKFLOW_DATA_DIR?.trim()
  const root = envOverride
    ? envOverride
    : join(defaultWorkflowRootDir(), await resolveStableProfileKey(deps))
  return {
    dbPath: join(root, 'workflow.sqlite'),
    worktreeRoot: join(root, 'wt'),
    runDataRoot: join(root, 'runs'),
    ownerLockPath: join(root, 'owner.lock')
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM'
  }
}

/** Acquires an exclusive single-owner lockfile for this SQLite database; reclaims stale locks only when owner PID is dead. */
function acquireDbOwnerLock(lockPath: string, runtimeId: string): void {
  mkdirSync(join(lockPath, '..'), { recursive: true })
  const payload = JSON.stringify({
    pid: process.pid,
    runtimeId,
    acquiredAt: new Date().toISOString()
  })
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockPath, 'wx')
      try {
        writeSync(fd, payload)
      } finally {
        closeSync(fd)
      }
      return
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') {
        throw err
      }
      if (attempt === 0 && existsSync(lockPath)) {
        try {
          const existing = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: number }
          if (typeof existing.pid === 'number' && !isPidAlive(existing.pid)) {
            unlinkSync(lockPath)
            continue
          }
        } catch {
          // Corrupted lock file; fail closed unless removed manually
        }
      }
      throw new Error(`Workflow DB already owned by another live Orca runtime (${lockPath})`)
    }
  }
}

export class WorkflowOrchestratorPart implements WorkflowOrchestrator {
  private readonly deps: WorkflowOrchestratorDeps
  private readonly customPaths?: WorkflowRuntimePaths
  private db: WorkflowDb | null = null
  private engine: WorkflowEngine | null = null
  private control: WorkflowControlService | null = null
  private ownerLockPath: string | null = null
  private cleanupTimer: ReturnType<typeof setInterval> | null = null
  private initPromise: Promise<void> | null = null

  constructor(deps: WorkflowOrchestratorDeps, customPaths?: WorkflowRuntimePaths) {
    this.deps = deps
    this.customPaths = customPaths
  }

  private async ensureInitialized(): Promise<void> {
    if (this.control && this.engine) {
      return
    }
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const paths = this.customPaths ?? (await resolveScopedWorkflowPaths(this.deps))
        if (paths.ownerLockPath) {
          acquireDbOwnerLock(paths.ownerLockPath, this.deps.host.runtimeId)
          this.ownerLockPath = paths.ownerLockPath
        }
        const db = new WorkflowDb(paths.dbPath)
        if (!this.customPaths && !process.env.ORCA_WORKFLOW_DATA_DIR?.trim()) {
          try {
            mergeLegacyWorkflowDatabases(db, {
              wfRootDir: defaultWorkflowRootDir(),
              currentDirName: basename(dirname(paths.dbPath)),
              respectEnvOverride: true
            })
          } catch (err) {
            console.warn('[workflow] Legacy workflow DB merge skipped due to error:', err)
          }
        }
        const sandbox = new NodeSandboxManager({
          worktreeRoot: paths.worktreeRoot,
          runDataRoot: paths.runDataRoot,
          db
        })
        const adapters = new CliAdapterRegistry()
        await adapters.warmupWindowsJobSupport()
        const engine = new WorkflowEngine(db, sandbox, adapters, { host: this.deps.host })
        await engine.recoverOnStartup()
        const control = new WorkflowControlService(engine)
        control.solo.recoverOnStartup()
        this.db = db
        this.engine = engine
        this.control = control
        // Periodic background sweep for deferred Windows sandbox cleanups.
        this.cleanupTimer = setInterval(() => {
          void sandbox.drainPendingCleanups().catch(() => {})
          void reclaimWorkflowSandboxes({
            runDataRoot: sandbox.getRunDataRoot(),
            runs: db.listRuns()
          }).catch(() => {})
        }, 60_000)
        this.cleanupTimer.unref?.()
      })().catch((err) => {
        this.initPromise = null
        throw err
      })
    }
    await this.initPromise
  }

  async getWorkflowControl(): Promise<WorkflowControlService> {
    await this.ensureInitialized()
    return this.control!
  }

  async getWorkflowEngine(): Promise<WorkflowEngine> {
    await this.ensureInitialized()
    return this.engine!
  }

  disposeWorkflowOrchestrator(): void {
    if (this.control) {
      void this.control.solo.dispose().catch(() => {})
    }
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer)
      this.cleanupTimer = null
    }
    if (this.db) {
      this.db.close()
      this.db = null
    }
    if (this.ownerLockPath) {
      try {
        unlinkSync(this.ownerLockPath)
      } catch {
        // Ignore missing lock
      }
      this.ownerLockPath = null
    }
    this.engine = null
    this.control = null
    this.initPromise = null
  }
}
