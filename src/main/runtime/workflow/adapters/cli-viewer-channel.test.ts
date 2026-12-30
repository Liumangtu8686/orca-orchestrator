import { describe, expect, it } from 'vitest'
import { viewerChannelChunk } from './cli-viewer-channel'

describe('viewerChannelChunk', () => {
  it('forwards thinking and tool status without session ids or user prompts', () => {
    expect(
      viewerChannelChunk(
        JSON.stringify({ type: 'thinking', session_id: 'leak_secret_123', text: 'secret thought' })
      )
    ).toBe('{"event":"thinking","text":"secret thought"}\n')
    expect(
      viewerChannelChunk(
        JSON.stringify({ type: 'tool_call', name: 'Read', session_id: 'leak_secret_123' })
      )
    ).toBe('{"event":"tool_call","name":"Read"}\n')
    expect(
      viewerChannelChunk(
        JSON.stringify({
          type: 'user',
          session_id: 'leak_secret_123',
          message: { content: [{ type: 'text', text: 'hidden prompt' }] }
        })
      )
    ).toBeNull()
    expect(
      viewerChannelChunk(
        JSON.stringify({
          type: 'item.completed',
          item: { type: 'reasoning', text: '先核对' }
        })
      )
    ).toBe('{"event":"thinking","text":"先核对"}\n')
    expect(
      viewerChannelChunk(
        JSON.stringify({
          event: 'step_update',
          step_update: { step_type: 'tool', tool_info: { name: 'shell' }, conversation_id: 'x' }
        })
      )
    ).toBe('{"event":"tool_call","name":"shell"}\n')
    expect(viewerChannelChunk('{"session_id":"leak_unknown_456","event":"heartbeat"}')).toBeNull()
    const nested = viewerChannelChunk(
      JSON.stringify({
        type: 'tool_call',
        subtype: 'started',
        session_id: 'leak_secret_123',
        tool_call: {
          shellToolCall: { args: { command: 'node -e "console.log(7+1)"', description: 'count' } }
        }
      })
    )
    expect(nested).toBe('{"event":"tool_call","name":"shell"}\n')
    expect(nested).not.toContain('console.log')
    expect(nested).not.toContain('session_id')
    expect(
      viewerChannelChunk(
        JSON.stringify({ type: 'thinking', subtype: 'completed', session_id: 'leak_secret_123' })
      )
    ).toBeNull()
    const grepCall = viewerChannelChunk(
      JSON.stringify({
        type: 'tool_call',
        tool_call: { function: { name: 'grep', arguments: { pattern: 'secret' } } }
      })
    )
    expect(grepCall).toBe('{"event":"tool_call","name":"grep"}\n')
    expect(grepCall).not.toContain('secret')
    expect(
      viewerChannelChunk(
        JSON.stringify({
          type: 'tool_call',
          tool_call: { readToolCall: { args: { path: 'a.ts' } } }
        })
      )
    ).toBe('{"event":"tool_call","name":"read"}\n')
    expect(
      viewerChannelChunk(JSON.stringify({ type: 'tool_call', tool_call: { function: {} } }))
    ).toBe('{"event":"tool_call","name":"调用中"}\n')
  })
})
