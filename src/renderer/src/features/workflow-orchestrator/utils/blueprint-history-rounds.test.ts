import { describe, expect, it } from 'vitest'
import { mergeHistoryRounds } from './blueprint-history-rounds'

describe('mergeHistoryRounds', () => {
  it('pairs a reject reason with that round’s output in one block', () => {
    const rounds = mergeHistoryRounds(
      [
        {
          attemptSeq: 1,
          durationMs: 1200,
          summary: '计字完成：128',
          createdAt: '1'
        }
      ],
      [
        {
          loopIndex: 1,
          fromNodeId: 'review',
          toNodeId: 'draft',
          reason: '请补充空输入边界单测',
          createdAt: '2'
        }
      ],
      (nodeId) => (nodeId === 'review' ? '复审' : '起草')
    )
    expect(rounds).toHaveLength(1)
    expect(rounds[0]).toMatchObject({
      index: 1,
      reason: '请补充空输入边界单测',
      routeLabel: '复审 → 起草',
      summary: '计字完成：128',
      durationMs: 1200
    })
  })
})
