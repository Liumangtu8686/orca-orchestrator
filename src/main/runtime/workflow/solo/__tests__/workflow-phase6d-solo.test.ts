import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  WORKFLOW_SCHEMA_VERSION,
  type WorkflowSessionSpec
} from '../../../../../shared/workflow/workflow-types'
import { CliAdapterRegistry } from '../../adapters/cli-adapter-registry'
import { createGrokAdapter } from '../../adapters/cli-grok-cursor-adapters'
import { CliRadarService } from '../../adapters/cli-radar-service'
import { acpSessionOpenFields } from '../../../../acp/launch/acp-session-meta'
import { AUTONOMOUS_RESUME_DIRECTIVE } from '../../autonomous/autonomous-follow-up'
import { buildCoordinatorDecisionPrompt } from '../../autonomous/autonomous-context-firewall'
import {
  inferAutonomousOptionIntent,
  resolveAutonomousReply,
  resolveTaskWorkspacePolicy
} from '../../autonomous/autonomous-types-and-schema'
import { autonomousSidebarFlags } from '../solo-thread-queries'
import { createCodexAdapter } from '../../adapters/cli-builtin-adapters'
import {
  firstNonBlank,
  foldLiveStreamText,
  preferAttemptList,
  resolveAttemptDurationMs
} from '../../../../../shared/workflow/blueprint-live-attempt'
import { WorkflowDb } from '../../db/workflow-db'
import { WorkflowControlService } from '../../engine/workflow-control-service'
import { WorkflowEngine } from '../../engine/workflow-engine'
import { NodeSandboxManager } from '../../sandbox/node-sandbox-manager'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-phase6d-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe('Phase 6D kept pause interception and node-stream denoising', () => {
  it('hard-intercepts autonomous pause/cancel with 0 runDecisionCycle calls and supports resume', async () => {
    const root = await makeTempDir()
    const db = new WorkflowDb(join(root, 'workflow.sqlite'))
    const sandbox = new NodeSandboxManager({
      worktreeRoot: join(root, 'wt'),
      runDataRoot: join(root, 'runs'),
      db
    })
    const adapters = new CliAdapterRegistry()
    const engine = new WorkflowEngine(db, sandbox, adapters)
    const radar = new CliRadarService(adapters)
    const control = new WorkflowControlService(engine, radar)

    expect(inferAutonomousOptionIntent('先暂停，待账号可用后再继续', null)).toBe('pause')
    expect(inferAutonomousOptionIntent('基于当前成果直接结束', null)).toBe('cancel')
    expect(inferAutonomousOptionIntent('继续下一步分析', null)).toBe('continue')
    expect(inferAutonomousOptionIntent('不要结束本轮，继续做', null)).toBe('continue')
    expect(inferAutonomousOptionIntent('待接口恢复后继续推进', null)).toBe('continue')

    const now = new Date().toISOString()
    const runId = 'run_autopause01'
    const spec: WorkflowSessionSpec = {
      schemaVersion: WORKFLOW_SCHEMA_VERSION,
      sessionId: 'sess_autopause01',
      runId,
      threadId: runId,
      roundIndex: 1,
      title: '测试暂停不死循环',
      mode: 'dag_workflow',
      orchestrationMode: 'autonomous',
      autonomousConfig: {
        cliId: 'grok',
        model: 'grok-4.5',
        effort: 'low',
        goal: '测试主控暂停',
        workspacePolicy: 'none'
      },
      repoPath: null,
      baseRef: null,
      concurrencyLimit: 2,
      globalConstraints: [],
      nodes: [],
      edges: []
    }
    db.insertRun({
      runId,
      sessionId: spec.sessionId,
      threadId: runId,
      roundIndex: 1,
      title: spec.title,
      mode: 'dag_workflow',
      repoPath: null,
      baseRef: null,
      baseCommitSha: null,
      concurrencyLimit: 2,
      state: 'WaitingUserReply',
      spec,
      createdAt: now,
      updatedAt: now
    })
    db.upsertAutonomousState({
      runId,
      status: 'waiting_user_reply',
      currentStepIndex: 2,
      steps: [
        {
          stepIndex: 2,
          kind: 'ask_user',
          title: '账号暂时不可用',
          rationale: '请选择下一步',
          nodeIds: [],
          askPrompt: {
            stepIndex: 2,
            title: '账号暂时不可用',
            question: '请选择下一步',
            options: ['切换模型继续', '先暂停，待账号可用后再继续'],
            optionIntents: ['continue', 'pause'],
            recommendedIndex: 1,
            breakerReason: null,
            createdAt: now
          },
          userReply: null,
          createdAt: now,
          completedAt: null
        }
      ],
      pendingQuestion: {
        stepIndex: 2,
        title: '账号暂时不可用',
        question: '请选择下一步',
        options: ['切换模型继续', '先暂停，待账号可用后再继续'],
        optionIntents: ['continue', 'pause'],
        recommendedIndex: 1,
        breakerReason: null,
        createdAt: now
      },
      finalSummary: null,
      failureReason: null,
      consecutiveErrorSignature: null,
      consecutiveErrorCount: 0,
      consecutiveStagnantSteps: 0,
      lastKnownDiffFingerprint: null,
      lastKnownConclusionHash: null,
      safetyValveLimit: 25,
      updatedAt: now
    })

    const decisionSpy = vi
      .spyOn(
        control.autonomous as unknown as { runDecisionCycle: (id: string) => Promise<void> },
        'runDecisionCycle'
      )
      .mockResolvedValue(undefined)

    const pauseRes = await control.replyAutonomous({
      runId,
      idempotencyKey: 'reply_pause_1',
      selectedOption: '先暂停，待账号可用后再继续',
      optionIntent: 'pause',
      freeText: null
    })
    expect(pauseRes.ok).toBe(true)
    if (pauseRes.ok) {
      expect(pauseRes.data.resumed).toBe(false)
    }
    expect(decisionSpy).toHaveBeenCalledTimes(0)
    expect(db.getRun(runId)?.state).toBe('Paused')
    expect(db.getAutonomousState(runId)?.status).toBe('paused')

    const resumeRes = await control.resumeAutonomous({
      runId,
      idempotencyKey: 'resume_pause_1',
      cliId: 'cursor',
      model: 'auto',
      effort: null
    })
    expect(resumeRes.ok).toBe(true)
    expect(decisionSpy).toHaveBeenCalledTimes(1)
    expect(db.getRun(runId)?.state).toBe('Running')
    expect(db.getRun(runId)?.spec.autonomousConfig?.cliId).toBe('cursor')
    const resumed = db.getAutonomousState(runId)
    const resumedRun = db.getRun(runId)
    expect(resumed?.coordinatorDirective).toBe(AUTONOMOUS_RESUME_DIRECTIVE)
    if (resumed && resumedRun) {
      const prompt = buildCoordinatorDecisionPrompt({
        db,
        runDataRoot: sandbox.getRunDataRoot(),
        run: resumedRun,
        state: resumed,
        coordinatorProfile: { cliId: 'cursor', model: 'auto', effort: 'low' },
        availableSkills: []
      })
      expect(prompt).toContain('已取消此前的暂停要求')
      expect(prompt.indexOf('已取消此前的暂停要求')).toBeLessThan(
        prompt.indexOf('请输出下一步唯一 JSON 决策')
      )
    }

    const stepCount = resumed?.steps.length ?? 0
    if (resumed) {
      resumed.status = 'finished'
      resumed.finalSummary = '第一轮交付'
      db.upsertAutonomousState(resumed)
      db.updateRunState(runId, 'Completed', new Date().toISOString())
    }
    const followRes = await control.resumeAutonomous({
      runId,
      idempotencyKey: 'follow_after_finish',
      followUp: '请再补一份回归清单'
    })
    expect(followRes.ok).toBe(true)
    expect(decisionSpy).toHaveBeenCalledTimes(2)
    expect(db.getRun(runId)?.state).toBe('Running')
    expect(db.getAutonomousState(runId)?.status).toBe('deciding')
    expect(db.getAutonomousState(runId)?.steps).toHaveLength(stepCount)
    expect(db.getRun(runId)?.spec.autonomousConfig?.goal).toContain('【用户续聊】')
    expect(db.getRun(runId)?.spec.autonomousConfig?.goal).toContain('请再补一份回归清单')

    const hanging = db.getAutonomousState(runId)
    const askedAt = new Date().toISOString()
    if (hanging) {
      hanging.status = 'waiting_user_reply'
      hanging.pendingQuestion = {
        stepIndex: 4,
        title: '还要继续吗',
        question: '请选择',
        options: ['继续', '先暂停'],
        optionIntents: ['continue', 'pause'],
        recommendedIndex: 0,
        breakerReason: null,
        createdAt: askedAt
      }
      hanging.steps.push({
        stepIndex: 4,
        kind: 'ask_user',
        title: '还要继续吗',
        rationale: '请选择',
        nodeIds: [],
        askPrompt: hanging.pendingQuestion,
        userReply: null,
        createdAt: askedAt,
        completedAt: null
      })
      db.upsertAutonomousState(hanging)
      db.updateRunState(runId, 'WaitingUserReply', askedAt)
    }
    const freePause = await control.replyAutonomous({
      runId,
      idempotencyKey: 'reply_freetext_pause',
      selectedOption: '继续',
      optionIntent: 'continue',
      freeText: '先暂停'
    })
    expect(freePause.ok).toBe(true)
    if (freePause.ok) {
      expect(freePause.data.resumed).toBe(false)
    }
    expect(decisionSpy).toHaveBeenCalledTimes(2)
    expect(db.getRun(runId)?.state).toBe('Paused')
    expect(db.getAutonomousState(runId)?.status).toBe('paused')

    await control.solo.dispose()
    db.close()
  })

  it('treats free-text pause as a 0-token suspend and ignores the default option', () => {
    const paused = resolveAutonomousReply({
      selectedOption: '切换模型继续',
      freeText: '先暂停',
      optionIntent: 'continue'
    })
    expect(paused.intent).toBe('pause')
    expect(paused.summaryOption).toBeNull()
    expect(paused.freeText).toBe('先暂停')

    const typed = resolveAutonomousReply({
      selectedOption: null,
      freeText: '改用备用账号继续',
      optionIntent: null
    })
    expect(typed.intent).toBe('continue')
    expect(typed.summaryOption).toBeNull()

    const chosen = resolveAutonomousReply({
      selectedOption: '使用 Bearer Token',
      freeText: '顺便加单元测试',
      optionIntent: 'continue'
    })
    expect(chosen.summaryOption).toBe('使用 Bearer Token')
    expect(chosen.freeText).toBe('顺便加单元测试')

    const labeledPause = resolveAutonomousReply({
      selectedOption: '先暂停',
      freeText: null,
      optionIntent: 'continue'
    })
    expect(labeledPause.intent).toBe('pause')
    expect(labeledPause.summaryOption).toBe('先暂停')
  })

  it('clears the sidebar error dot after an autonomous run settles', () => {
    expect(
      autonomousSidebarFlags({
        orchestrationMode: 'autonomous',
        state: 'Completed',
        hasError: true,
        needsAttention: true,
        waitingUserReply: false
      })
    ).toEqual({
      hasError: false,
      needsAttention: false,
      isPaused: false,
      waitingUserReply: false
    })
    expect(
      autonomousSidebarFlags({
        orchestrationMode: 'autonomous',
        state: 'Failed',
        hasError: true,
        needsAttention: true,
        waitingUserReply: false
      }).hasError
    ).toBe(true)
    expect(resolveTaskWorkspacePolicy('grok', 'isolated_worktree', 'isolated_worktree')).toBe(
      'none'
    )
    expect(resolveTaskWorkspacePolicy('codex', 'none', 'isolated_worktree')).toBe('none')
    expect(resolveTaskWorkspacePolicy('codex', 'isolated_worktree', 'readonly_base')).toBe(
      'readonly_base'
    )
    const grokOpen = acpSessionOpenFields(
      {
        spec: { sessionMeta: {} },
        agent: 'grok',
        additionalDirectories: ['D:\\tmp\\main-repo']
      },
      undefined,
      false,
      false
    )
    expect(grokOpen.additionalDirectories).toBeUndefined()
    const agyOpen = acpSessionOpenFields(
      {
        spec: { sessionMeta: {} },
        agent: 'antigravity',
        additionalDirectories: ['D:\\tmp\\main-repo']
      },
      undefined,
      false,
      false
    )
    expect(agyOpen.additionalDirectories).toEqual(['D:\\tmp\\main-repo'])
  })

  it('prefers the fresher snapshot attempt list over an empty detail cache', () => {
    const detail = [{ attemptSeq: 1 }]
    const snapshot = [{ attemptSeq: 2 }, { attemptSeq: 2 }]
    expect(preferAttemptList([], snapshot)).toBe(snapshot)
    expect(preferAttemptList(detail, [])).toBe(detail)
    expect(preferAttemptList(detail, snapshot)).toBe(snapshot)
    expect(preferAttemptList([{ attemptSeq: 3 }, { attemptSeq: 3 }], snapshot)).toEqual([
      { attemptSeq: 3 },
      { attemptSeq: 3 }
    ])
    expect(firstNonBlank('', '  ', '方案正文')).toBe('方案正文')
    expect(firstNonBlank('', null)).toBe('')
  })

  it('keeps the current attempt clock and folds cumulative CLI chunks', () => {
    const now = Date.parse('2026-12-29T00:00:10.000Z')
    expect(
      resolveAttemptDurationMs({
        status: 'Running',
        attemptStartedAt: '2026-12-29T00:00:08.000Z',
        usageDurationMs: 0,
        previousDurationMs: 42_000,
        nowMs: now
      })
    ).toBe(2_000)
    expect(
      resolveAttemptDurationMs({
        status: 'Done',
        attemptStartedAt: '2026-12-29T00:00:08.000Z',
        usageDurationMs: 0,
        previousDurationMs: 42_000,
        nowMs: now
      })
    ).toBe(42_000)
    expect(foldLiveStreamText(['你', '好'])).toBe('你好')
    expect(foldLiveStreamText(['你好', '你好，世界'])).toBe('你好，世界')
    const partial = createCodexAdapter().parseLine?.(
      'stdout',
      JSON.stringify({ type: 'item.updated', item: { type: 'agent_message', text: '增量正文' } })
    )
    expect(partial?.assistantText).toBe('增量正文')
  })

  it('strips session_id and protocol JSON from live stdout onLogChunk in cli-adapter-registry', async () => {
    const registry = new CliAdapterRegistry()
    const baseGrok = createGrokAdapter()
    const script = [
      'console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "leak_secret_123" }));',
      'console.log(JSON.stringify({ type: "thinking", session_id: "leak_secret_123", text: "secret thought" }));',
      'console.log(JSON.stringify({ session_id: "leak_unknown_456", event: "heartbeat" }));',
      'console.log(JSON.stringify({ type: "assistant", session_id: "leak_secret_123", message: { content: [{ type: "text", text: "干净的正文回答" }] } }));',
      'console.log(JSON.stringify({ type: "result", session_id: "leak_secret_123", is_error: false, result: "干净的正文回答" }));'
    ].join(' ')
    registry.registerCustomAdapter('grok_mock_stream', {
      supportsReadonly: baseGrok.supportsReadonly,
      supportsStructuredStream: baseGrok.supportsStructuredStream,
      parseLine: baseGrok.parseLine,
      buildCommand: () => ({
        command: process.execPath,
        args: ['-e', script]
      })
    })

    const receivedChunks: string[] = []
    const handle = await registry.spawnExecutionAsync({
      executionId: 'exec_stream_clean',
      mode: 'dag_workflow',
      cliId: 'custom',
      customCommandRef: 'grok_mock_stream',
      model: 'grok-4.5',
      effort: 'low',
      workspacePolicy: 'none',
      cwd: process.cwd(),
      promptText: 'hi',
      turnTimeoutMs: 15_000,
      hardDeadlineMs: Date.now() + 15_000,
      onLogChunk: (stream, chunk) => {
        if (stream === 'stdout') {
          receivedChunks.push(chunk)
        }
      }
    })
    const exit = await handle.done
    expect(exit.exitCode).toBe(0)
    const combinedLive = receivedChunks.join('')
    expect(combinedLive).toContain('干净的正文回答')
    expect(combinedLive).toContain('{"event":"thinking","text":"secret thought"}')
    expect(combinedLive).not.toContain('session_id')
    expect(combinedLive).not.toContain('leak_secret_123')
    expect(combinedLive).not.toContain('leak_unknown_456')
  })
})
