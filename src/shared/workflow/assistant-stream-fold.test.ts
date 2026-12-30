import { describe, expect, it } from 'vitest'
import { foldAssistantPieces } from './assistant-stream-fold'
import { splitWorkflowStreamChannels } from './workflow-stream-channels'
import { cleanStructuredStreamText } from './workflow-output-sanitizer'

const TOKENS = [
  '先',
  '看',
  ' `',
  'bubble',
  '_',
  'sort.py',
  '` ',
  '创建',
  '+',
  '跳转',
  ' 0',
  '-',
  '9A',
  '-',
  'Za',
  '-',
  'z'
]
const FULL = TOKENS.join('')

describe('assistant stream fold', () => {
  it('joins token deltas without inserted breaks and keeps a single whole message', () => {
    const pieces = [
      ...TOKENS.map((text) => ({ text, partial: true })),
      { text: FULL, partial: false }
    ]
    expect(foldAssistantPieces(pieces)).toBe(FULL)
    expect(FULL).toBe('先看 `bubble_sort.py` 创建+跳转 0-9A-Za-z')
    expect(foldAssistantPieces(pieces)).not.toContain('\n')
    expect(
      foldAssistantPieces([
        { text: 'Hello', partial: false },
        { text: 'World', partial: false }
      ])
    ).toBe('Hello\n\nWorld')
    expect(
      foldAssistantPieces([
        { text: 'Hello world', partial: false },
        { text: 'Hello', partial: false }
      ])
    ).toBe('Hello world')
  })

  it('keeps the next message when its first token prefixes the sealed message', () => {
    const first = '先读视频生成相关技能。'
    const second = '先生成窗沿画面。'
    const third = '起始帧已生成，接着核对。'
    const fourth = '两帧姿势衔接明确，正在生成 6 秒视频。'
    const pieces = [
      { text: '先', partial: true },
      { text: '读视频生成相关技能。', partial: true },
      { text: first, partial: true },
      { text: '先', partial: true },
      { text: '生成窗沿画面。', partial: true },
      { text: second, partial: true },
      { text: '起始帧已', partial: true },
      { text: '生成', partial: true },
      { text: '，接着核对。', partial: true },
      { text: third, partial: true },
      { text: '两帧姿势衔接明确，正在', partial: true },
      { text: '生成', partial: true },
      { text: ' 6 秒视频。', partial: true },
      { text: fourth, partial: true }
    ]
    expect(foldAssistantPieces(pieces)).toBe([first, second, third, fourth].join('\n\n'))
    expect(foldAssistantPieces(pieces)).not.toContain('生成窗沿画面。先生成')
    expect(foldAssistantPieces(pieces)).not.toContain('起始帧已，接着')
    expect(foldAssistantPieces(pieces)).not.toContain('正在 6 秒视频')
  })

  it('keeps a later token that repeats the opening of the same message', () => {
    const full = '视频生成被拦住。要出 6 秒视频。'
    const pieces = [
      { text: '视频', partial: true },
      { text: '生成被拦住。要出 6 秒', partial: true },
      { text: '视频', partial: true },
      { text: '。', partial: true },
      { text: full, partial: true }
    ]
    expect(foldAssistantPieces(pieces)).toBe(full)
  })

  it('keeps spaces on partial deltas and replaces them with the segment final', () => {
    expect(
      foldAssistantPieces([
        { text: 'Hello', partial: true },
        { text: ' ', partial: true },
        { text: 'world', partial: true },
        { text: 'Hello world', partial: false }
      ])
    ).toBe('Hello world')
    expect(
      foldAssistantPieces([
        { text: 'Hello', partial: true },
        { text: ' ', partial: true },
        { text: 'world', partial: true }
      ])
    ).toBe('Hello world')
  })

  it('keeps one copy when a later final is a full-round snapshot', () => {
    const folded = foldAssistantPieces([
      { text: '先读技能。', partial: false },
      { text: 'VERDICT: PASS', partial: false },
      { text: '先读技能。\n\nVERDICT: PASS\n\n再核对了一眼。', partial: false }
    ])
    expect(folded).toBe('先读技能。\n\nVERDICT: PASS\n\n再核对了一眼。')
    expect(folded.match(/VERDICT: PASS/g)).toHaveLength(1)
    expect(folded.match(/先读技能。/g)).toHaveLength(1)
  })

  it('keeps an earlier verdict when a later partial opens the next segment', () => {
    const folded = foldAssistantPieces([
      { text: '检查完成。', partial: true },
      { text: '检查完成。\nVERDICT: REJECT: 太暗', partial: false },
      { text: '再读', partial: true },
      { text: '了一眼。', partial: true }
    ])
    expect(folded).toContain('VERDICT: REJECT: 太暗')
    expect(folded).toContain('再读了一眼。')
    expect(folded.indexOf('VERDICT')).toBeLessThan(folded.indexOf('再读'))
  })

  it('stores one copy when partial assistant events are followed by the full message', () => {
    const lines = [
      ...TOKENS.map((text) =>
        JSON.stringify({
          type: 'assistant',
          timestamp_ms: 1,
          message: { content: [{ type: 'text', text }] }
        })
      ),
      JSON.stringify({
        type: 'assistant',
        timestamp_ms: 2,
        message: { content: [{ type: 'text', text: FULL }] }
      })
    ]
    const cleaned = cleanStructuredStreamText(lines.join('\n'))
    expect(cleaned).toBe(FULL)
    expect(cleaned.split(FULL)).toHaveLength(2)
    const channels = splitWorkflowStreamChannels([...TOKENS, FULL])
    expect(channels.body).toBe(FULL)
  })
})
