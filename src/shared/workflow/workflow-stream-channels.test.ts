import { describe, expect, it } from 'vitest'
import { executionPulseLabel, splitWorkflowStreamChannels } from './workflow-stream-channels'

describe('workflow stream channels', () => {
  it('keeps real text, thinking, and tool deltas without smoothing them', () => {
    const channels = splitWorkflowStreamChannels([
      '{"sessionUpdate":"agent_thought_chunk","text":""}',
      '{"sessionUpdate":"agent_thought_chunk","text":"先想"}',
      '{"event":"tool_call","name":"read_file"}',
      '{"sessionUpdate":"agent_message_chunk","text":"你好"}',
      '{"sessionUpdate":"agent_message_chunk","text":"你好！"}'
    ])
    expect(channels.thinking).toBe('先想')
    expect(channels.body).toBe('你好！')
    expect(channels.toolStatus).toBe('read_file')
    expect(channels.incrementalBody).toBe(true)
    expect(executionPulseLabel(true, { ...channels, body: '', toolStatus: null })).toBe('思考中')
    expect(executionPulseLabel(false, channels)).toBeNull()
  })

  it('uses a waiting pulse when a block-only CLI has not returned text yet', () => {
    const channels = splitWorkflowStreamChannels([])
    expect(channels.body).toBe('')
    expect(channels.thinking).toBe('')
    expect(executionPulseLabel(true, channels)).toBe('等待执行器返回')
    expect(executionPulseLabel(true, { ...channels, toolStatus: 'shell' })).toBe('工具 · shell')
  })

  it('concatenates partial tokens and drops the repeated whole assistant message', () => {
    const tokens = [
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
    const full = tokens.join('')
    const channels = splitWorkflowStreamChannels([...tokens, full])
    expect(channels.body).toBe(full)
    expect(channels.body).not.toContain('\n')
    expect(channels.body).toContain('`bubble_sort.py`')
    expect(channels.body).toContain('创建+跳转')
    expect(channels.body).toContain('0-9A-Za-z')
  })
})
