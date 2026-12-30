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
