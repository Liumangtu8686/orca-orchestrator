import { describe, expect, it } from 'vitest'
import {
  aggregateSessions,
  appendNodeProtocol,
  assembleRollingContext,
  coerceSessionTurn,
  deriveSessionPhase,
  parseReviewVerdict,
  renderRollingContext,
  SESSION_PHASE_LABEL,
  sessionAcceptsNextTurn,
  sessionCanvasMode,
  sessionCommandModel
} from './session-model'
import type { WorkflowRunListItem } from './workflow-query-types'

function item(overrides: Partial<WorkflowRunListItem>): WorkflowRunListItem {
  return {
    runId: 'run_legacy0001',
    sessionId: 'sess_legacy01',
    threadId: 'run_legacy0001',
    roundIndex: 1,
    title: '旧任务',
    mode: 'dag_workflow',
    repoPath: 'D:\\target',
    state: 'Completed',
    nodeCount: 1,
    doneNodeCount: 1,
    runningNodeCount: 0,
    errorNodeCount: 0,
    waitingApprovalCount: 0,
    pausedNodeCount: 0,
    needsAttention: false,
    hasError: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    summaryPreview: '第一轮摘要',
    ...overrides
  }
}

describe('session model', () => {
  it('parses the last explicit three-way verdict and ignores a bare REJECT word', () => {
    expect(parseReviewVerdict('Example REJECT word is not a verdict.\nVERDICT: PASS')).toEqual({
      kind: 'PASS',
      detail: ''
    })
    expect(parseReviewVerdict('VERDICT: NEEDS_INPUT: 需要主体颜色')).toEqual({
      kind: 'NEEDS_INPUT',
      detail: '需要主体颜色'
    })
    expect(parseReviewVerdict('VERDICT: REJECT: 画面不合规')).toEqual({
      kind: 'REJECT',
      detail: '画面不合规'
    })
    expect(parseReviewVerdict('VERDICT: REJECT')).toEqual({ kind: 'REJECT', detail: '' })
  })

  it('maps a legacy single run to a one-turn session and keeps older turns read-only', () => {
    expect(coerceSessionTurn({ runId: 'run_legacy0001', threadId: '', roundIndex: null })).toEqual({
      runId: 'run_legacy0001',
      roundIndex: 1
    })
    const blank = item({ runId: 'run_blank00001', threadId: '  ', roundIndex: 0 })
    expect(aggregateSessions([blank])[0]).toMatchObject({
      sessionId: 'run_blank00001',
      turnCount: 1
    })
    const legacy = item({})
    const cards = aggregateSessions([legacy])
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({
      sessionId: 'run_legacy0001',
      turnCount: 1,
      phase: 'COMPLETED',
      targetDir: 'D:\\target'
    })
    const turns = [
      { runId: 'run_legacy0001', roundIndex: 1 },
      { runId: 'run_next000002', roundIndex: 2 }
    ]
    expect(sessionCanvasMode({ selectedRunId: 'run_legacy0001', turns })).toBe('snapshot')
    expect(sessionCanvasMode({ selectedRunId: 'run_next000002', turns })).toBe('live')
    expect(
      sessionCommandModel({
        phase: 'COMPLETED',
        viewingSnapshot: true,
        roundIndex: 1,
        prompt: null
      })
    ).toMatchObject({
      mode: 'snapshot',
      prompt: '正在查看第 1 轮快照',
      primaryLabel: '回到最新轮继续',
      primaryAction: 'return_latest'
    })
  })

  it('drops a blocked intent from the next turn and keeps the latest instruction', () => {
    const context = assembleRollingContext({
      instruction: '改成风景海报',
      artifacts: ['poster.png'],
      turns: [
        {
          roundIndex: 1,
          decisions: ['保留安全边界', 'OLD_FORBIDDEN_INTENT_TOKEN 不能做'],
          constraints: ['不得输出违规内容'],
          blockedIntent: 'OLD_FORBIDDEN_INTENT_TOKEN'
        }
      ]
    })
    const rendered = renderRollingContext(context)
    expect(rendered).toContain('最新指令：改成风景海报')
    expect(rendered).toContain('poster.png')
    expect(rendered).toContain('保留安全边界')
    expect(rendered).toContain('下游审核节点必须执行，不得跳过。')
    expect(rendered).toContain('上一轮已拦截停住，触发拦截的旧意图已剥离，不得延续。')
    expect(rendered).not.toContain('OLD_FORBIDDEN_INTENT_TOKEN')
    expect(context.omittedIntent).toBe('OLD_FORBIDDEN_INTENT_TOKEN')
  })

  it('wraps prompts by node role and graph position', () => {
    const writable = appendNodeProtocol('画一张图', { nodeKind: 'ai', readonly: false }, 0)
    expect(writable).toContain('当前工作目录')
    expect(writable).not.toContain('VERDICT:')
    const review = appendNodeProtocol('检查上一阶段', { nodeKind: 'ai', readonly: true }, 1)
    expect(review).toContain('VERDICT: NEEDS_INPUT')
    expect(review).not.toContain('当前工作目录')
    const firstReadonly = appendNodeProtocol('调研', { nodeKind: 'ai', readonly: true }, 0)
    expect(firstReadonly).toBe('调研')
    const rejecting = appendNodeProtocol(
      '复核',
      { nodeKind: 'ai', readonly: false, rejectPolicy: { targetNodeId: 'draft' } },
      0
    )
    expect(rejecting).toContain('当前工作目录')
    expect(rejecting.indexOf('VERDICT:')).toBeGreaterThan(rejecting.indexOf('当前工作目录'))
    expect(appendNodeProtocol('echo ok', { nodeKind: 'shell' }, 1)).toBe('echo ok')
  })

  it('keeps needs-input and blocked turns off the completed phase', () => {
    expect(deriveSessionPhase({ state: 'WaitingUserReply' })).toBe('WAITING_INPUT')
    expect(deriveSessionPhase({ state: 'Blocked' })).toBe('BLOCKED')
    expect(deriveSessionPhase({ state: 'Failed' })).toBe('FAILED')
    expect(deriveSessionPhase({ state: 'Cancelled' })).toBe('STOPPED')
    expect(SESSION_PHASE_LABEL.FAILED).toBe('已失败')
    expect(SESSION_PHASE_LABEL.BLOCKED).toBe('已拦截')
    expect(SESSION_PHASE_LABEL.STOPPED).toBe('已停止')
    expect(
      sessionCommandModel({
        phase: 'FAILED',
        viewingSnapshot: false,
        roundIndex: 1,
        prompt: null
      })
    ).toMatchObject({
      phaseLabel: '已失败',
      inputEnabled: true,
      submitAction: 'next_turn'
    })
    expect(sessionAcceptsNextTurn('FAILED')).toBe(true)
    expect(deriveSessionPhase({ state: 'Running', waitingGateCount: 1 })).toBe('WAITING_GATE')
    expect(deriveSessionPhase({ state: 'Completed' })).toBe('COMPLETED')
    expect(
      sessionCommandModel({
        phase: 'WAITING_INPUT',
        viewingSnapshot: false,
        roundIndex: 1,
        prompt: '可以改成安全替代吗？'
      }).submitAction
    ).toBe('reply')
    expect(
      sessionCommandModel({
        phase: 'WAITING_GATE',
        viewingSnapshot: false,
        roundIndex: 1,
        prompt: null
      })
    ).toMatchObject({ primaryAction: 'approve', submitAction: 'gate_reject' })
  })
})
