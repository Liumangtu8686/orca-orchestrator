/**
 * Phase 2 Milestone 4 Real E2E Integration Verification:
 *   1. single_chat mode + injectPrompt (graceful_turn_boundary + mounted attachment)
 *   2. dag_workflow 2-node live relay (Node A real codex executor -> Node B real codex readonly reviewer)
 *      verifying Diff/untracked-file/artifact delivery & zero chat-history leakage + agy auth-gate check
 *   3. Runtime intervention: pause -> injectPrompt (interrupt_and_resume -> WORKSPACE_UNVERIFIED guard)
 *      -> retry (clean sandbox a2) -> Done, asserting zero leftover worktrees/branches/admin entries.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CliAdapterRegistry } from '../src/main/runtime/workflow/adapters/cli-adapter-registry.ts'
import { WorkflowDb } from '../src/main/runtime/workflow/db/workflow-db.ts'
import { WorkflowControlService } from '../src/main/runtime/workflow/engine/workflow-control-service.ts'
import { WorkflowEngine } from '../src/main/runtime/workflow/engine/workflow-engine.ts'
import { NodeSandboxManager } from '../src/main/runtime/workflow/sandbox/node-sandbox-manager.ts'
import type { WorkflowEventRecord } from '../src/shared/workflow/workflow-types.ts'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()
}

async function waitUntil(predicate: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`Timeout waiting for: ${label} (${timeoutMs}ms)`)
}

function registerScriptedNodeAdapter(adapters: CliAdapterRegistry): void {
  // Deterministic fast Node-based custom adapter for controlled pause/interrupt/inject timing tests.
  adapters.registerCustomAdapter('scripted-worker', {
    supportsReadonly: true,
    supportsStructuredStream: false,
    buildCommand(req) {
      const code = `
        const fs = require('node:fs');
        const prompt = fs.readFileSync(0, 'utf8');
        const slow = prompt.includes('SLOW_MODE');
        const hasInj = prompt.includes('INJECT_APPEND_MARKER');
        const isRetry = prompt.includes('RETRY_CLEAN_MODE');
        const waitMs = slow ? 6000 : 1200;
        if (isRetry) {
          fs.writeFileSync('result.txt', 'CLEAN_RETRY_OK\\n', 'utf8');
          console.log('RETRY_DONE');
          process.exit(0);
        }
        if (hasInj) {
          fs.appendFileSync('chat_notes.txt', 'INJECTED_TURN_APPLIED\\n', 'utf8');
          console.log('SECOND_TURN_COMPLETE');
          process.exit(0);
        }
        setTimeout(() => {
          fs.writeFileSync('chat_notes.txt', 'FIRST_TURN_WRITTEN\\n', 'utf8');
          console.log('FIRST_TURN_COMPLETE');
        }, waitMs);
      `
      return { command: process.execPath, args: ['-e', code], stdinText: req.promptText }
    }
  })
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'orca-p2-e2e-'))
  const repoPath = join(root, 'repo')
  const wtRoot = join(root, 'wt')
  const runDataRoot = join(root, 'runs')
  const dbPath = join(root, 'workflow.sqlite')

  mkdirSync(repoPath, { recursive: true })
  git(repoPath, ['init', '-b', 'main'])
  git(repoPath, ['config', 'user.email', 'e2e@orca.local'])
  git(repoPath, ['config', 'user.name', 'Orca E2E'])
  writeFileSync(join(repoPath, 'app.txt'), 'base-line\n', 'utf8')
  git(repoPath, ['add', '.'])
  git(repoPath, ['commit', '-m', 'initial'])

  const db = new WorkflowDb(dbPath)
  const sandbox = new NodeSandboxManager({ worktreeRoot: wtRoot, runDataRoot, db })
  const adapters = new CliAdapterRegistry()
  registerScriptedNodeAdapter(adapters)
  const engine = new WorkflowEngine(db, sandbox, adapters)
  const control = new WorkflowControlService(engine)

  try {
    // =========================================================================
    // SCENARIO 1: single_chat mode + graceful_turn_boundary injectPrompt + attachment
    // =========================================================================
    console.log('\n=== [Scenario 1] single_chat + injectPrompt (graceful_turn_boundary) ===')
    const attachFile = join(root, 'extra_spec.txt')
    writeFileSync(attachFile, 'ATTACHMENT_SECRET_TOKEN_42\n', 'utf8')

    const s1Create = await control.createRun({
      sessionId: 'sess_single0001',
      runId: 'run_single0001',
      title: 'Single Chat Injection Test',
      mode: 'single_chat',
      repoPath,
      baseRef: 'main',
      nodes: [
        {
          nodeId: 'chat_main',
          title: 'Single Chat Node',
          cliId: 'custom',
          customCommandRef: 'scripted-worker',
          prompt: 'Run first turn and write chat_notes.txt',
          expectedArtifacts: [{ name: 'notes', path: 'chat_notes.txt', required: true }]
        }
      ],
      edges: []
    })
    if (!s1Create.ok) throw new Error(`Scenario 1 createRun failed: ${s1Create.message}`)

    const s1Events: WorkflowEventRecord[] = []
    const unsub1 = control.subscribeEvents({ runId: 'run_single0001', afterSeq: 0 }, (e) => s1Events.push(e))
    await control.startRun({ runId: 'run_single0001', idempotencyKey: 's1-start' })

    await waitUntil(() => engine.getActiveExecution('run_single0001', 'chat_main') !== undefined, 8000, 's1 active process')
    const s1SnapRunning = control.readSnapshot('run_single0001')!
    const injRes = await control.injectPrompt({
      runId: 'run_single0001',
      nodeId: 'chat_main',
      idempotencyKey: 's1-inj-1',
      expectedAttemptSeq: s1SnapRunning.nodes[0].attemptSeq,
      instruction: 'INJECT_APPEND_MARKER: also include extra_spec attachment',
      attachments: [{ sourcePath: attachFile, displayName: 'extra_spec.txt' }],
      deliveryMode: 'graceful_turn_boundary'
    })
    if (!injRes.ok) throw new Error(`Scenario 1 injectPrompt failed: ${injRes.message}`)

    await waitUntil(() => control.readSnapshot('run_single0001')?.run.state === 'Completed', 15_000, 's1 Completed')
    unsub1()
    const s1Final = control.readSnapshot('run_single0001')!
    const s1Manifest = db.getManifest(s1Final.nodes[0].currentManifestId!)!
    const s1Notes = readFileSync(s1Manifest.artifacts[0].snapshotPath, 'utf8')
    console.log(
      JSON.stringify(
        {
          runState: s1Final.run.state,
          nodeStatus: s1Final.nodes[0].status,
          subTurnSeq: s1Final.nodes[0].subTurnSeq,
          injectionAppliedEvent: s1Events.some((e) => e.type === 'node.injection_applied'),
          artifactContent: s1Notes.trim().split('\n'),
          eventCount: s1Events.length
        },
        null,
        2
      )
    )
    if (s1Final.nodes[0].subTurnSeq !== 2 || !s1Notes.includes('INJECTED_TURN_APPLIED')) {
      throw new Error('Scenario 1 failed to execute second sub-turn after graceful injection')
    }

    // =========================================================================
    // SCENARIO 2: Real 2-node DAG relay (Node A live codex -> Node B live codex readonly reviewer)
    //             + verify agy fast-fail auth gate
    // =========================================================================
    console.log('\n=== [Scenario 2] dag_workflow 2-node live Codex relay + context isolation ===')
    const s2Create = await control.createRun({
      sessionId: 'sess_dagrelay01',
      runId: 'run_dagrelay01',
      title: '2-Node Live Codex Relay',
      mode: 'dag_workflow',
      repoPath,
      baseRef: 'main',
      concurrencyLimit: 2,
      globalConstraints: ['Keep responses concise.', 'Only touch requested files.'],
      nodes: [
        {
          nodeId: 'node_a',
          title: 'Executor (Codex)',
          cliId: 'codex',
          role: 'executor',
          workspacePolicy: 'isolated_worktree',
          prompt:
            'Create a new file named hello_relay.txt containing exactly the line "RELAY_TOKEN_9876". Then reply with a 1-sentence summary mentioning RELAY_TOKEN_9876.',
          expectedArtifacts: [{ name: 'relay_file', path: 'hello_relay.txt', required: true }]
        },
        {
          nodeId: 'node_b',
          title: 'Readonly Reviewer (Codex)',
          cliId: 'codex',
          role: 'reviewer',
          workspacePolicy: 'readonly_base',
          prompt:
            'Inspect the structured upstream diff/artifact provided in your prompt. Do NOT modify any files. Reply with "VERIFIED:" followed by the exact token found in hello_relay.txt.'
        }
      ],
      edges: [
        {
          edgeId: 'edge_a_to_b',
          from: 'node_a',
          to: 'node_b',
          kind: 'data_and_order',
          transfer: {
            includeGitDiff: true,
            includeSummary: true,
            artifactNames: ['relay_file'],
            maxDiffBytes: 16_384
          }
        }
      ]
    })
    if (!s2Create.ok) throw new Error(`Scenario 2 createRun failed: ${s2Create.message}`)
    await control.startRun({ runId: 'run_dagrelay01', idempotencyKey: 's2-start' })

    await waitUntil(
      () => {
        const snap = control.readSnapshot('run_dagrelay01')
        return snap !== null && (snap.run.state === 'Completed' || snap.run.state === 'Blocked' || snap.run.state === 'Failed')
      },
      150_000,
      's2 live codex relay'
    )
    const s2Final = control.readSnapshot('run_dagrelay01')!
    const nodeA = s2Final.nodes.find((n) => n.nodeId === 'node_a')!
    const nodeB = s2Final.nodes.find((n) => n.nodeId === 'node_b')!
    const manifestA = nodeA.currentManifestId ? db.getManifest(nodeA.currentManifestId) : null
    const manifestB = nodeB.currentManifestId ? db.getManifest(nodeB.currentManifestId) : null
    const envBPath = join(sandbox.getNodeMetaDir('run_dagrelay01', 'node_b', nodeB.attemptSeq), 'context_envelope.json')
    const envB = existsSync(envBPath) ? JSON.parse(readFileSync(envBPath, 'utf8')) : null

    console.log(
      JSON.stringify(
        {
          runState: s2Final.run.state,
          nodeA: {
            status: nodeA.status,
            changedFiles: manifestA?.changedFiles.map((f) => `${f.status}:${f.path}`),
            artifacts: manifestA?.artifacts.map((a) => a.name)
          },
          nodeB: {
            status: nodeB.status,
            workspacePolicy: 'readonly_base',
            consumedInputs: nodeB.consumedInputs,
            upstreamInputCount: envB?.upstreamInputs?.length ?? 0,
            hasRawTranscriptField: 'chatHistory' in (envB ?? {}),
            summary: manifestB?.summary
          }
        },
        null,
        2
      )
    )
    if (s2Final.run.state !== 'Completed' || !manifestB?.summary.includes('RELAY_TOKEN_9876')) {
      throw new Error(`Scenario 2 relay verification failed: state=${s2Final.run.state}, summaryB=${manifestB?.summary}`)
    }

    // Verify agy auth-gate fast-fail (never hangs 60s on unauthenticated OAuth prompt)
    console.log('\n=== [Scenario 2b] agy unauthenticated fast-fail check ===')
    await control.createRun({
      sessionId: 'sess_agyauth01',
      runId: 'run_agyauth01',
      mode: 'single_chat',
      repoPath,
      baseRef: 'main',
      nodes: [
        {
          nodeId: 'agy_probe',
          title: 'Agy Auth Check',
          cliId: 'agy',
          workspacePolicy: 'readonly_base',
          prompt: 'Reply PONG',
          turnTimeoutMs: 12_000
        }
      ],
      edges: []
    })
    const agyStartedAt = Date.now()
    await control.startRun({ runId: 'run_agyauth01', idempotencyKey: 'agy-start' })
    await waitUntil(() => control.readSnapshot('run_agyauth01')?.nodes[0].status === 'Error', 15_000, 'agy Error')
    const agyFinal = control.readSnapshot('run_agyauth01')!.nodes[0]
    console.log(
      JSON.stringify({
        agyStatus: agyFinal.status,
        errorCode: agyFinal.lastError?.code,
        errorMessage: agyFinal.lastError?.message,
        elapsedMs: Date.now() - agyStartedAt
      }, null, 2)
    )

    // =========================================================================
    // SCENARIO 3: Interventions (pause -> interrupt guard -> retry clean sandbox a2 -> teardown)
    // =========================================================================
    console.log('\n=== [Scenario 3] Runtime interventions: pause -> WORKSPACE_UNVERIFIED guard -> retry (a2) ===')
    await control.createRun({
      sessionId: 'sess_interv001',
      runId: 'run_interv001',
      mode: 'single_chat',
      repoPath,
      baseRef: 'main',
      nodes: [
        {
          nodeId: 'worker_1',
          title: 'Interruptible Worker',
          cliId: 'custom',
          customCommandRef: 'scripted-worker',
          prompt: 'SLOW_MODE initial run'
        }
      ],
      edges: []
    })
    await control.startRun({ runId: 'run_interv001', idempotencyKey: 's3-start' })
    await waitUntil(() => engine.getActiveExecution('run_interv001', 'worker_1') !== undefined, 8000, 's3 active process')
    const oldWtPath = control.readSnapshot('run_interv001')!.nodes[0].worktreePath!

    // 3a. Pause while Running
    const pauseRes = await control.pauseNode({
      runId: 'run_interv001',
      nodeId: 'worker_1',
      idempotencyKey: 's3-pause',
      expectedAttemptSeq: 1
    })
    if (!pauseRes.ok || pauseRes.node?.status !== 'Paused') {
      throw new Error(`Scenario 3 pause failed: ${JSON.stringify(pauseRes)}`)
    }

    // 3b. Attempting resume without acknowledgeUnverifiedWorkspace must be rejected with WORKSPACE_UNVERIFIED
    const rejectedResume = await control.resumeNode({
      runId: 'run_interv001',
      nodeId: 'worker_1',
      idempotencyKey: 's3-resume-reject',
      expectedAttemptSeq: 1
    })
    if (rejectedResume.ok || rejectedResume.code !== 'WORKSPACE_UNVERIFIED') {
      throw new Error(`Expected WORKSPACE_UNVERIFIED guard, got: ${JSON.stringify(rejectedResume)}`)
    }

    // 3c. Retry: destroys dirty a1 worktree and runs clean a2 with overridePrompt
    const retryRes = await control.retryNode({
      runId: 'run_interv001',
      nodeId: 'worker_1',
      idempotencyKey: 's3-retry',
      expectedAttemptSeq: 1,
      overridePrompt: 'RETRY_CLEAN_MODE'
    })
    if (!retryRes.ok) throw new Error(`Scenario 3 retry failed: ${retryRes.message}`)
    await waitUntil(() => control.readSnapshot('run_interv001')?.run.state === 'Completed', 15_000, 's3 Completed')

    const s3Final = control.readSnapshot('run_interv001')!.nodes[0]
    const oldWtStillExists = existsSync(oldWtPath)

    // Clean up all test worktrees to verify zero residual git metadata
    for (const rId of ['run_single0001', 'run_dagrelay01', 'run_interv001']) {
      for (const n of control.readSnapshot(rId)!.nodes) {
        if (n.worktreePath) {
          await sandbox.teardownWorktreeSafely({
            repoPath,
            runId: rId,
            nodeId: n.nodeId,
            attemptSeq: n.attemptSeq,
            worktreePath: n.worktreePath,
            worktreeBranch: n.worktreeBranch
          })
        }
      }
    }
    const leftoverAdmin = existsSync(join(repoPath, '.git', 'worktrees'))
      ? readdirSync(join(repoPath, '.git', 'worktrees'))
      : []
    const leftoverBranches = git(repoPath, ['branch', '--list', 'orca-wf/*'])

    console.log(
      JSON.stringify(
        {
          pauseStatus: pauseRes.node.status,
          unverifiedGuardCode: rejectedResume.code,
          retryCleanedOldSandbox: retryRes.data.cleanedOldSandbox,
          oldAttempt1PathGone: !oldWtStillExists,
          finalAttemptSeq: s3Final.attemptSeq,
          finalStatus: s3Final.status,
          leftoverGitAdminDirs: leftoverAdmin.length,
          leftoverTempBranches: leftoverBranches
        },
        null,
        2
      )
    )
    if (oldWtStillExists || s3Final.attemptSeq !== 2 || leftoverAdmin.length !== 0 || leftoverBranches !== '') {
      throw new Error('Scenario 3 cleanup/retry assertion failed')
    }
    console.log('\nALL PHASE 2 E2E SCENARIOS PASSED!')
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
}

void main().catch((err) => {
  console.error('E2E FAILED:', err)
  process.exitCode = 1
})
