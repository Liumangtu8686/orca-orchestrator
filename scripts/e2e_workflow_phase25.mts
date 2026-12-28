import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkflowOrchestratorPart } from '../src/main/runtime/workflow/workflow-orchestrator-part.ts'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'core.longpaths=true', ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true
  }).trim()
}

async function waitFor<T>(
  predicate: () => T | undefined | null | false,
  timeoutMs: number,
  label: string
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const val = predicate()
    if (val) {
      return val
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`Timeout waiting for: ${label}`)
}

async function main(): Promise<void> {
  const scratch = mkdtempSync(join(tmpdir(), 'orca-wf-p25-'))
  const dataRoot = join(scratch, 'data')
  const part = new WorkflowOrchestratorPart(
    { host: { runtimeId: 'e2e-phase25', ownStoreInstallationId: 'e2e-p25' } },
    {
      dbPath: join(dataRoot, 'workflow.sqlite'),
      worktreeRoot: join(dataRoot, 'wt'),
      runDataRoot: join(dataRoot, 'runs'),
      ownerLockPath: join(dataRoot, 'owner.lock')
    }
  )

  try {
    const control = await part.getWorkflowControl()
    const engine = await part.getWorkflowEngine()

    // Register deterministic script adapters for Scenarios 2 & 3
    engine.adapters.registerCustomAdapter('ephem_worker', {
      supportsReadonly: false,
      supportsStructuredStream: false,
      buildCommand() {
        const script = [
          "const fs = require('node:fs');",
          "const prev = fs.existsSync('notes.txt') ? fs.readFileSync('notes.txt', 'utf8').trim() : '';",
          "fs.writeFileSync('notes.txt', prev + '\\nEDITED_IN_EPHEMERAL\\n', 'utf8');",
          "fs.writeFileSync('summary.md', '# Summary\\nNon-git ephemeral output OK\\n', 'utf8');",
          "console.log('EPHEMERAL_DONE');"
        ].join(' ')
        return { command: process.execPath, args: ['-e', script] }
      }
    })

    engine.adapters.registerCustomAdapter('git_patch_worker', {
      supportsReadonly: false,
      supportsStructuredStream: false,
      buildCommand() {
        const script = [
          "const fs = require('node:fs');",
          "fs.writeFileSync('README.md', '# Demo Repo\\nUpdated by workflow node\\n', 'utf8');",
          "fs.writeFileSync('feature.txt', 'HELLO_FROM_WORKTREE\\n', 'utf8');",
          "console.log('PATCH_WORKER_DONE');"
        ].join(' ')
        return { command: process.execPath, args: ['-e', script] }
      }
    })

    // =========================================================================
    // Scenario 1: No-Git single_chat continuous 2-turn conversation (REAL codex)
    // =========================================================================
    const chatCreate = await control.createRun({
      sessionId: 'sess_p25_nogit_chat',
      title: 'No-Git Multi-Turn Chat',
      mode: 'single_chat',
      repoPath: null,
      baseRef: null,
      nodes: [
        {
          nodeId: 'chat',
          title: 'Codex Pure Chat',
          cliId: 'codex',
          workspacePolicy: 'none',
          prompt:
            'Remember the secret codeword ORCHESTRA_7742 for our next turn. Reply with ONLY: ACK_TURN_1'
        }
      ]
    })
    if (!chatCreate.ok) {
      throw new Error(`Scenario 1 createRun failed: ${chatCreate.message}`)
    }
    const chatRunId = chatCreate.data.snapshot.run.runId
    const startRes = await control.startRun({ runId: chatRunId, idempotencyKey: 'p25-chat-start' })
    if (!startRes.ok) {
      throw new Error(`Scenario 1 startRun failed: ${startRes.message}`)
    }

    const turn1Snap = await waitFor(
      () => {
        const s = control.readSnapshot(chatRunId)
        return s && s.nodes[0].status === 'Done' && s.nodes[0].subTurnSeq === 1 ? s : null
      },
      120_000,
      'Scenario 1 Turn 1 Done'
    )

    const sendTurn2 = await control.sendChatMessage({
      runId: chatRunId,
      idempotencyKey: 'p25-chat-turn2',
      message:
        'What was the exact secret codeword I gave you in turn 1? Reply with ONLY that codeword.'
    })
    if (!sendTurn2.ok) {
      throw new Error(`Scenario 1 sendChatMessage failed: ${sendTurn2.code} ${sendTurn2.message}`)
    }

    const turn2Snap = await waitFor(
      () => {
        const s = control.readSnapshot(chatRunId)
        return s && s.nodes[0].status === 'Done' && s.nodes[0].subTurnSeq === 2 ? s : null
      },
      120_000,
      'Scenario 1 Turn 2 Done'
    )

    const chatDetail = await control.readNodeDetail({ runId: chatRunId, nodeId: 'chat' })
    const turn2Summary = chatDetail?.chatTurns[1]?.assistantSummary ?? ''
    if (!turn2Summary.includes('ORCHESTRA_7742')) {
      throw new Error(`Scenario 1 Turn 2 did not recall codeword! Got: ${turn2Summary}`)
    }

    // =========================================================================
    // Scenario 2: Non-Git ephemeral_dir orchestration
    // =========================================================================
    const nonGitDir = join(scratch, 'plain-docs-dir')
    mkdirSync(nonGitDir, { recursive: true })
    writeFileSync(join(nonGitDir, 'notes.txt'), 'INITIAL_PLAIN_DOC\n', 'utf8')

    const ephemCreate = await control.createRun({
      sessionId: 'sess_p25_ephem_dir',
      title: 'Non-Git Docs Workflow',
      mode: 'dag_workflow',
      repoPath: nonGitDir,
      baseRef: null,
      nodes: [
        {
          nodeId: 'doc_edit',
          title: 'Edit Docs Isolated',
          cliId: 'custom',
          customCommandRef: 'ephem_worker',
          workspacePolicy: 'ephemeral_dir',
          prompt: 'Edit plain docs in ephemeral dir',
          expectedArtifacts: [{ name: 'summary_doc', path: 'summary.md', required: true }]
        }
      ]
    })
    if (!ephemCreate.ok) {
      throw new Error(`Scenario 2 createRun failed: ${ephemCreate.message}`)
    }
    const ephemRunId = ephemCreate.data.snapshot.run.runId
    await control.startRun({ runId: ephemRunId, idempotencyKey: 'p25-ephem-start' })
    await waitFor(
      () => {
        const s = control.readSnapshot(ephemRunId)
        return s && s.run.state === 'Completed' ? s : null
      },
      20_000,
      'Scenario 2 ephemeral_dir Completed'
    )
    const ephemDetail = await control.readNodeDetail({ runId: ephemRunId, nodeId: 'doc_edit' })
    const originalNotesUnchanged =
      readFileSync(join(nonGitDir, 'notes.txt'), 'utf8').trim() === 'INITIAL_PLAIN_DOC'
    if (!originalNotesUnchanged) {
      throw new Error('Scenario 2 leaked edits into original non-Git directory!')
    }
    const ephemHasRealModifiedDiff =
      Boolean(ephemDetail?.diff.content.includes('--- a/notes.txt')) &&
      Boolean(ephemDetail?.diff.content.includes('+++ b/notes.txt')) &&
      Boolean(ephemDetail?.diff.content.includes('+EDITED_IN_EPHEMERAL'))
    if (!ephemHasRealModifiedDiff) {
      throw new Error(
        `Scenario 2 expected real unified M patch for notes.txt, got:\n${ephemDetail?.diff.content}`
      )
    }

    // =========================================================================
    // Scenario 3: Git-backed run + readDetail + run.list + cli.list + applyResult
    // =========================================================================
    const repoDir = join(scratch, 'demo-repo')
    mkdirSync(repoDir, { recursive: true })
    git(repoDir, ['init', '-b', 'main'])
    git(repoDir, ['config', 'user.email', 'test@orca.local'])
    git(repoDir, ['config', 'user.name', 'Orca Test'])
    writeFileSync(join(repoDir, 'README.md'), '# Demo Repo\nInitial line\n', 'utf8')
    git(repoDir, ['add', '.'])
    git(repoDir, ['commit', '-m', 'init'])

    const gitCreate = await control.createRun({
      sessionId: 'sess_p25_apply_demo',
      title: 'Git Apply Result Demo',
      mode: 'dag_workflow',
      repoPath: repoDir,
      baseRef: 'main',
      nodes: [
        {
          nodeId: 'coder',
          title: 'Generate Feature Patch',
          cliId: 'custom',
          customCommandRef: 'git_patch_worker',
          workspacePolicy: 'isolated_worktree',
          prompt: 'Write feature.txt and update README.md',
          expectedArtifacts: [{ name: 'feature_out', path: 'feature.txt', required: true }]
        }
      ]
    })
    if (!gitCreate.ok) {
      throw new Error(`Scenario 3 createRun failed: ${gitCreate.message}`)
    }
    const gitRunId = gitCreate.data.snapshot.run.runId
    await control.startRun({ runId: gitRunId, idempotencyKey: 'p25-git-start' })
    await waitFor(
      () => {
        const s = control.readSnapshot(gitRunId)
        return s && s.run.state === 'Completed' ? s : null
      },
      20_000,
      'Scenario 3 Git Completed'
    )

    const gitDetail = await control.readNodeDetail({ runId: gitRunId, nodeId: 'coder' })
    const previewRes = await control.applyResult({
      runId: gitRunId,
      nodeId: 'coder',
      mode: 'preview'
    })
    if (!previewRes.ok || previewRes.data.mode !== 'preview' || !previewRes.data.canApplyCleanly) {
      throw new Error(`Scenario 3 preview failed: ${JSON.stringify(previewRes)}`)
    }

    const branchRes = await control.applyResult({
      runId: gitRunId,
      nodeId: 'coder',
      idempotencyKey: 'p25-branch-1',
      mode: 'create_branch',
      branchName: 'feat/applied-demo'
    })
    if (!branchRes.ok || branchRes.data.mode !== 'create_branch') {
      throw new Error(`Scenario 3 create_branch failed: ${JSON.stringify(branchRes)}`)
    }

    // Conflict guard check: dirty README.md with conflicting content
    writeFileSync(join(repoDir, 'README.md'), '# Conflicting Edit\nDifferent line\n', 'utf8')
    const conflictRes = await control.applyResult({
      runId: gitRunId,
      nodeId: 'coder',
      idempotencyKey: 'p25-apply-conflict',
      mode: 'apply_to_working_tree'
    })
    if (conflictRes.ok || conflictRes.code !== 'PATCH_APPLY_CONFLICT') {
      throw new Error(`Expected PATCH_APPLY_CONFLICT, got: ${JSON.stringify(conflictRes)}`)
    }
    const noConflictMarkers = !readFileSync(join(repoDir, 'README.md'), 'utf8').includes('<<<<<<<')

    // Restore clean working tree and apply cleanly
    git(repoDir, ['checkout', '--', 'README.md'])
    const cleanApplyRes = await control.applyResult({
      runId: gitRunId,
      nodeId: 'coder',
      idempotencyKey: 'p25-apply-clean',
      mode: 'apply_to_working_tree'
    })
    if (!cleanApplyRes.ok || cleanApplyRes.data.mode !== 'apply_to_working_tree') {
      throw new Error(`Scenario 3 clean apply failed: ${JSON.stringify(cleanApplyRes)}`)
    }
    const appliedFeatureExists = existsSync(join(repoDir, 'feature.txt'))

    // Read-only RPC checks: workflow.run.list & workflow.cli.list
    const runsList = control.listRuns({ limit: 10 })
    const cliListFresh = await control.listClis({ refresh: true })
    const cliListCached = await control.listClis({ refresh: false })

    const report = {
      ok: true,
      scenario1_single_chat_no_git: {
        runId: chatRunId,
        repoPath: turn2Snap.run.repoPath,
        turn1Status: turn1Snap.nodes[0].status,
        turn1SubTurnSeq: turn1Snap.nodes[0].subTurnSeq,
        turn2Status: turn2Snap.nodes[0].status,
        turn2SubTurnSeq: turn2Snap.nodes[0].subTurnSeq,
        nativeSessionId: turn2Snap.nodes[0].nativeSessionId,
        usage: turn2Snap.nodes[0].usage,
        chatTurns: chatDetail?.chatTurns.map((t) => ({
          subTurnSeq: t.subTurnSeq,
          assistantSummary: t.assistantSummary
        })),
        persistedLogCount: chatDetail?.logs.total ?? 0
      },
      scenario2_ephemeral_non_git: {
        runId: ephemRunId,
        originalDirUntouched: originalNotesUnchanged,
        realModifiedUnifiedDiff: ephemHasRealModifiedDiff,
        changedFiles: ephemDetail?.manifest?.changedFiles.map((f) => `${f.status}:${f.path}`),
        diffAvailable: ephemDetail?.diff.available,
        artifactPreviews: ephemDetail?.artifactPreviews.map((a) => ({
          name: a.name,
          sizeBytes: a.sizeBytes
        }))
      },
      scenario3_apply_and_queries: {
        runListTotal: runsList.total,
        runListItems: runsList.runs.map((r) => ({
          runId: r.runId,
          mode: r.mode,
          title: r.title,
          state: r.state,
          needsAttention: r.needsAttention,
          hasError: r.hasError
        })),
        cliRadarFresh: {
          cached: cliListFresh.cached,
          detectedAt: cliListFresh.detectedAt,
          clis: cliListFresh.clis
            .filter((c) => c.primary || c.installed)
            .map((c) => ({
              id: c.id,
              status: c.status,
              version: c.version,
              capabilitiesSource: c.capabilitiesSource,
              adapterRegistered: c.adapterRegistered
            }))
        },
        cliRadarCachedFlag: cliListCached.cached,
        gitNodeDetail: {
          usage: gitDetail?.node.usage,
          diffAvailable: gitDetail?.diff.available,
          diffTotalBytes: gitDetail?.diff.totalBytes,
          artifactCount: gitDetail?.artifactPreviews.length ?? 0,
          logCount: gitDetail?.logs.total ?? 0
        },
        applyPreview: previewRes.data,
        applyCreateBranch: branchRes.data,
        applyConflictRejected: { code: conflictRes.code, noConflictMarkers },
        applyClean: { ok: cleanApplyRes.ok, appliedFeatureExists }
      }
    }

    console.log(JSON.stringify(report, null, 2))
  } finally {
    part.disposeWorkflowOrchestrator()
    rmSync(scratch, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
