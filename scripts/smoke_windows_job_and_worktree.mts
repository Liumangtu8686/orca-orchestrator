/**
 * Phase 2 Milestone 1 Smoke Test (Windows / PowerShell):
 * 1. Verifies WindowsKillOnCloseJob / process-tree containment & grandchild termination proof.
 * 2. Verifies NodeSandboxManager isolated worktree creation (no shared links) + single-entry
 *    verified admin removal (stageAndDisposeLinkedWorktreeAdminDir semantics) + zero leftover branches/dirs.
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkflowDb } from '../src/main/runtime/workflow/db/workflow-db.ts'
import { NodeSandboxManager } from '../src/main/runtime/workflow/sandbox/node-sandbox-manager.ts'
import { CliAdapterRegistry } from '../src/main/runtime/workflow/adapters/cli-adapter-registry.ts'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()
}

async function runSmoke(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'orca-p2-smoke-'))
  const repoPath = join(root, 'repo')
  const wtRoot = join(root, 'wt')
  const runDataRoot = join(root, 'runs')
  const dbPath = join(root, 'wf.sqlite')

  try {
    mkdirSync(repoPath, { recursive: true })
    git(repoPath, ['init', '-b', 'main'])
    git(repoPath, ['config', 'user.email', 'smoke@orca.local'])
    git(repoPath, ['config', 'user.name', 'Orca Smoke'])
    writeFileSync(join(repoPath, 'README.md'), '# Smoke Repo\n', 'utf8')
    git(repoPath, ['add', '.'])
    git(repoPath, ['commit', '-m', 'init'])
    const baseSha = git(repoPath, ['rev-parse', 'HEAD'])

    const db = new WorkflowDb(dbPath)
    const sandbox = new NodeSandboxManager({ worktreeRoot: wtRoot, runDataRoot, db })

    // 1. Test isolated worktree creation + single-entry admin staging removal
    const created = await sandbox.createIsolatedWorktree({
      repoPath,
      baseCommitSha: baseSha,
      runId: 'run_smoke0001',
      nodeId: 'node_a',
      attemptSeq: 1
    })
    writeFileSync(join(created.worktreePath, 'dirty.txt'), 'temp\n', 'utf8')
    const worktreesBefore = git(repoPath, ['worktree', 'list', '--porcelain'])
    if (!worktreesBefore.includes(created.worktreeBranch)) {
      throw new Error('Created worktree branch missing in git worktree list')
    }

    const teardown = await sandbox.teardownWorktreeSafely({
      repoPath,
      runId: 'run_smoke0001',
      nodeId: 'node_a',
      attemptSeq: 1,
      worktreePath: created.worktreePath,
      worktreeBranch: created.worktreeBranch
    })
    const worktreesAfter = git(repoPath, ['worktree', 'list', '--porcelain'])
    const adminDirEntries = existsSync(join(repoPath, '.git', 'worktrees'))
      ? readdirSync(join(repoPath, '.git', 'worktrees'))
      : []
    const branchesAfter = git(repoPath, ['branch', '--list', 'orca-wf/*'])

    // 2. Test process-tree termination via CliAdapterRegistry (spawns child + grandchild PowerShell sleeper)
    const adapters = new CliAdapterRegistry()
    const jobAddonAvailable = await adapters.warmupWindowsJobSupport()
    adapters.registerCustomAdapter('tree-sleeper', {
      supportsReadonly: true,
      supportsStructuredStream: false,
      buildCommand() {
        return {
          command: 'powershell.exe',
          args: [
            '-NoProfile',
            '-Command',
            '$p = Start-Process powershell.exe -ArgumentList "-NoProfile -Command Start-Sleep 30" -PassThru -WindowStyle Hidden; Write-Output "GRANDCHILD_PID=$($p.Id)"; Start-Sleep 30'
          ]
        }
      }
    })

    let grandchildPid: number | null = null
    const handle = adapters.spawnExecution({
      executionId: 'exec_smoke001',
      cliId: 'custom',
      customCommandRef: 'tree-sleeper',
      model: null,
      effort: null,
      workspacePolicy: 'readonly_base',
      cwd: repoPath,
      promptText: 'sleep',
      turnTimeoutMs: 20_000,
      hardDeadlineMs: Date.now() + 20_000,
      onLogChunk(_stream, chunk) {
        const m = /GRANDCHILD_PID=(\d+)/.exec(chunk)
        if (m) {
          grandchildPid = Number(m[1])
        }
      }
    })

    const waitStart = Date.now()
    while (grandchildPid === null && Date.now() - waitStart < 6000) {
      await new Promise((r) => setTimeout(r, 100))
    }
    const proof = await handle.terminate('cancel')
    const exit = await handle.done

    let grandchildAlive = false
    if (grandchildPid !== null) {
      await new Promise((r) => setTimeout(r, 300))
      const check = spawn('tasklist', ['/FI', `PID eq ${grandchildPid}`, '/NH'], { windowsHide: true })
      const out = await new Promise<string>((res) => {
        let s = ''
        check.stdout.on('data', (d) => (s += d.toString()))
        check.on('close', () => res(s))
      })
      grandchildAlive = out.includes(String(grandchildPid))
    }

    db.close()

    const report = {
      ok:
        teardown.cleaned &&
        !existsSync(created.worktreePath) &&
        adminDirEntries.length === 0 &&
        branchesAfter === '' &&
        grandchildPid !== null &&
        !grandchildAlive &&
        (proof === 'verified_job' || proof === 'verified_tree_taskkill') &&
        exit.cancelled,
      worktreeSmoke: {
        createdPath: created.worktreePath,
        teardownCleaned: teardown.cleaned,
        pathStillExists: existsSync(created.worktreePath),
        remainingAdminEntries: adminDirEntries.length,
        remainingTempBranches: branchesAfter,
        worktreeListClean: !worktreesAfter.includes(created.worktreeBranch)
      },
      processContainmentSmoke: {
        jobAddonAvailable,
        containmentMode: handle.containment,
        terminateProof: proof,
        exitProof: exit.exitProof,
        grandchildPid,
        grandchildAliveAfterTerminate: grandchildAlive
      }
    }
    console.log(JSON.stringify(report, null, 2))
    if (!report.ok) {
      process.exitCode = 1
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

void runSmoke()
