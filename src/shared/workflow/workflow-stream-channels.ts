import { foldAssistantPieces } from './assistant-stream-fold'
import { foldLiveStreamText } from './blueprint-live-attempt'
import { normalizeToolChannelName } from './tool-display-name'

export type WorkflowStreamChannels = {
  body: string
  thinking: string
  toolStatus: string | null
  incrementalBody: boolean
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function textOf(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const part of value) {
      if (typeof part === 'string') {
        parts.push(part)
        continue
      }
      const rec = asRecord(part)
      if (typeof rec?.text === 'string') {
        parts.push(rec.text)
      }
    }
    return parts.join('')
  }
  const rec = asRecord(value)
  if (!rec) {
    return ''
  }
  if (typeof rec.text === 'string') {
    return rec.text
  }
  if (typeof rec.content === 'string') {
    return rec.content
  }
  return ''
}

type StreamPiece = { body: string; thinking: string; tool: string | null }

function pieceFromJson(evt: Record<string, unknown>): StreamPiece | null {
  const tag = (
    typeof evt.event === 'string' ? evt.event : typeof evt.type === 'string' ? evt.type : ''
  ).toLowerCase()
  const sessionUpdate = typeof evt.sessionUpdate === 'string' ? evt.sessionUpdate : ''
  if (tag === 'thinking' || tag === 'reasoning' || sessionUpdate === 'agent_thought_chunk') {
    const thinking =
      textOf(evt.text) || textOf(evt.content) || textOf(evt.delta) || textOf(evt.message)
    return thinking.trim()
      ? { body: '', thinking, tool: null }
      : { body: '', thinking: '', tool: null }
  }
  if (tag === 'tool_use' || tag === 'tool_call' || tag === 'tool_call_update') {
    const name =
      (typeof evt.name === 'string' && evt.name) || textOf(asRecord(evt.tool)?.name) || ''
    return { body: '', thinking: '', tool: normalizeToolChannelName(name) }
  }
  if (tag === 'assistant' || sessionUpdate === 'agent_message_chunk') {
    const msg = asRecord(evt.message)
    const body =
      textOf(msg?.content) || textOf(evt.text) || textOf(evt.delta) || textOf(evt.content)
    return { body, thinking: '', tool: null }
  }
  const item = asRecord(evt.item)
  if (
    item &&
    typeof item.type === 'string' &&
    (tag === 'item.completed' || tag === 'item.started')
  ) {
    if (item.type === 'reasoning' || item.type === 'agent_thought') {
      return { body: '', thinking: textOf(item.text) || textOf(item.content), tool: null }
    }
    if (item.type === 'agent_message' || item.type === 'message') {
      return { body: textOf(item.text) || textOf(item.content), thinking: '', tool: null }
    }
    if (item.type.includes('tool')) {
      const name = typeof item.name === 'string' ? item.name : item.type
      return { body: '', thinking: '', tool: normalizeToolChannelName(name) }
    }
  }
  return null
}

export function splitWorkflowStreamChannels(chunks: readonly string[]): WorkflowStreamChannels {
  const bodyParts: string[] = []
  const thinkingParts: string[] = []
  let toolStatus: string | null = null
  let bodyEvents = 0
  for (const chunk of chunks) {
    if (!chunk) {
      continue
    }
    const trimmed = chunk.trim()
    if (!trimmed) {
      bodyParts.push(chunk)
      bodyEvents += 1
      continue
    }
    let parsed: StreamPiece | null = null
    if (trimmed.startsWith('{')) {
      try {
        const rec = asRecord(JSON.parse(trimmed) as unknown)
        parsed = rec ? pieceFromJson(rec) : null
      } catch {
        parsed = null
      }
    }
    if (!parsed) {
      bodyParts.push(chunk)
      bodyEvents += 1
      continue
    }
    if (parsed.thinking.trim()) {
      thinkingParts.push(parsed.thinking)
    }
    if (parsed.body.length > 0) {
      bodyParts.push(parsed.body)
      bodyEvents += 1
    }
    if (parsed.tool) {
      toolStatus = parsed.tool
    }
  }
  return {
    body: foldAssistantPieces(bodyParts.map((text) => ({ text, partial: true }))).trim(),
    thinking: foldLiveStreamText(thinkingParts).trim(),
    toolStatus,
    incrementalBody: bodyEvents > 1
  }
}

/** Real phase line for block-only CLIs. Empty when the body is already on screen. */
export function executionPulseLabel(
  live: boolean,
  channels: WorkflowStreamChannels
): string | null {
  if (!live) {
    return null
  }
  if (channels.toolStatus) {
    return `工具 · ${channels.toolStatus}`
  }
  if (channels.thinking && !channels.body) {
    return '思考中'
  }
  if (!channels.body) {
    return '等待执行器返回'
  }
  return null
}
