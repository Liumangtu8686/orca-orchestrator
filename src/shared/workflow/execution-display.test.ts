import { describe, expect, it } from 'vitest'
import { projectExecutionView } from './execution-display'
import { extractVerdict } from './typed-artifacts'

const chunks = [
  '{"event":"thinking","text":"先核对"}',
  '{"event":"tool_call","name":"reference_to_video"}',
  '先生成。',
  '先生成。\n\nVERDICT: PASS\n画面可以。',
  '再读'
]

describe('execution display', () => {
  it('keeps the verdict in the full text and shows only the latest sealed paragraph while running', () => {
    const view = projectExecutionView({ chunks, phase: 'running' })
    expect(view.fullText).toContain('VERDICT: PASS')
    expect(view.fullText).toContain('再读')
    expect(extractVerdict(view.fullText)).toBe('PASS')
    expect(view.summary).toBe('VERDICT: PASS\n画面可以。')
    expect(view.summary).not.toContain('再读')
    expect(view.pendingPartial).toBe('再读')
    expect(view.timeline.map((item) => item.kind)).toEqual(['thinking', 'tool', 'note', 'note'])
    expect(view.timeline[0]).toMatchObject({ kind: 'thinking', text: '先核对' })
    expect(view.timeline[1]).toMatchObject({ kind: 'tool', name: 'reference_to_video' })
    expect(view.timeline[2]).toMatchObject({ kind: 'note', text: '先生成。' })
    expect(view.timeline[3]).toMatchObject({ kind: 'note', text: '再读' })
  })

  it('shows the last paragraph after settle and the last paragraph plus the error after abort', () => {
    const settled = projectExecutionView({ chunks, phase: 'settled' })
    expect(settled.summary).toBe('再读')
    expect(settled.fullText).toContain('VERDICT: PASS')
    expect(extractVerdict(settled.fullText)).toBe('PASS')
    expect(
      settled.timeline.some((item) => item.kind === 'note' && item.text.includes('VERDICT'))
    ).toBe(true)
    const failed = projectExecutionView({
      chunks,
      phase: 'error',
      errorMessage: '进程已退出'
    })
    expect(failed.summary).toBe('再读\n\n进程已退出')
    expect(failed.fullText).toContain('VERDICT: PASS')
  })

  it('keeps the stored summary on screen while a new partial is still open', () => {
    const view = projectExecutionView({
      chunks: ['{"event":"thinking","text":"先核对"}', '正在写'],
      phase: 'running',
      settledText: '上一轮结论。\n\n画面已经定稿。'
    })
    expect(view.summary).toBe('画面已经定稿。')
    expect(view.fullText).toBe('正在写')
    expect(view.pendingPartial).toBe('正在写')
    expect(view.timeline.map((item) => item.kind)).toEqual(['thinking', 'note'])
    const thinkingOnly = projectExecutionView({
      chunks: ['{"event":"thinking","text":"先核对"}'],
      phase: 'settled',
      settledText: 'VERDICT: PASS\n画面可以。'
    })
    expect(thinkingOnly.summary).toBe('VERDICT: PASS\n画面可以。')
    expect(extractVerdict(`${thinkingOnly.summary}\n${thinkingOnly.fullText}`)).toBe('PASS')
    const aborted = projectExecutionView({
      chunks: ['{"event":"thinking","text":"先核对"}'],
      phase: 'error',
      settledText: '写到这里。',
      errorMessage: '进程已退出'
    })
    expect(aborted.summary).toBe('写到这里。\n\n进程已退出')
    expect(aborted.fullText).toBe('')
  })

  it('falls back to the last stored paragraph when the live log is empty', () => {
    const view = projectExecutionView({
      phase: 'settled',
      settledText: '先看目录。\n\n最终只留这一段。'
    })
    expect(view.summary).toBe('最终只留这一段。')
    expect(view.fullText).toContain('先看目录。')
    expect(view.committedBlocks).toEqual(['先看目录。', '最终只留这一段。'])
  })
})
