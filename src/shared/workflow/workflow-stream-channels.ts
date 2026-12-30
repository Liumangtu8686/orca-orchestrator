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

type StreamPiece = { body: string; thinking: string; tool: string | null; partial: boolean }

export type WorkflowChunkRead =
  | { kind: 'thinking'; text: string }
  | { kind: 'tool'; name: string }
  | { kind: 'text'; text: string; partial: boolean }
  | { kind: 'skip' }

function pieceFromJson(evt: Record<string, unknown>): StreamPiece | null {
  const tag = (
    typeof evt.event === 'string' ? evt.event : typeof evt.type === 'string' ? evt.type : ''
  ).toLowerCase()
  const sessionUpdate = typeof evt.sessionUpdate === 'string' ? evt.sessionUpdate : ''
  if (tag === 'thinking' || tag === 'reasoning' || sessionUpdate === 'agent_thought_chunk') {
    const thinking =
      textOf(evt.text) || textOf(evt.content) || textOf(evt.delta) || textOf(evt.message)
    return thinking.length > 0
      ? { body: '', thinking, tool: null, partial: true }
      : { body: '', thinking: '', tool: null, partial: true }
  }
  if (tag === 'tool_use' || tag === 'tool_call' || tag === 'tool_call_update') {
    const name =
      (typeof evt.name === 'string' && evt.name) || textOf(asRecord(evt.tool)?.name) || ''
    return { body: '', thinking: '', tool: normalizeToolChannelName(name), partial: true }
  }
  if (tag === 'assistant' || sessionUpdate === 'agent_message_chunk') {
    const msg = asRecord(evt.message)
    const body =
      textOf(msg?.content) || textOf(evt.text) || textOf(evt.delta) || textOf(evt.content)
    const partial = evt.partial !== false
    return { body, thinking: '', tool: null, partial }
  }
  const item = asRecord(evt.item)
  if (
    item &&
    typeof item.type === 'string' &&
    (tag === 'item.completed' || tag === 'item.started')
  ) {
    if (item.type === 'reasoning' || item.type === 'agent_thought') {
      return {
        body: '',
        thinking: textOf(item.text) || textOf(item.content),
        tool: null,
        partial: true
      }
    }
    if (item.type === 'agent_message' || item.type === 'message') {
      return {
        body: textOf(item.text) || textOf(item.content),
        thinking: '',
        tool: null,
        partial: evt.partial !== false
      }
    }
    if (item.type.includes('tool')) {
      const name = typeof item.name === 'string' ? item.name : item.type
      return { body: '', thinking: '', tool: normalizeToolChannelName(name), partial: true }
    }
  }
  return null
}

export function readWorkflowChunk(chunk: string): WorkflowChunkRead {
  if (!chunk) {
    return { kind: 'skip' }
  }
  const trimmed = chunk.trim()
  if (!trimmed) {
    return { kind: 'text', text: chunk, partial: true }
  }
  if (!trimmed.startsWith('{')) {
    return { kind: 'text', text: chunk, partial: true }
  }
  try {
    const rec = asRecord(JSON.parse(trimmed) as unknown)
    const parsed = rec ? pieceFromJson(rec) : null
    if (!parsed) {
      return { kind: 'text', text: chunk, partial: true }
    }
    if (parsed.thinking.length > 0) {
      return { kind: 'thinking', text: parsed.thinking }
    }
    if (parsed.tool) {
      return { kind: 'tool', name: parsed.tool }
    }
    if (parsed.body.length > 0) {
      return { kind: 'text', text: parsed.body, partial: parsed.partial }
    }
    return { kind: 'skip' }
  } catch {
    return { kind: 'text', text: chunk, partial: true }
  }
}

export function splitWorkflowStreamChannels(chunks: readonly string[]): WorkflowStreamChannels {
  const bodyParts: { text: string; partial: boolean }[] = []
  const thinkingParts: string[] = []
  let toolStatus: string | null = null
  let bodyEvents = 0
  for (const chunk of chunks) {
    const read = readWorkflowChunk(chunk)
    if (read.kind === 'skip') {
      continue
    }
    if (read.kind === 'thinking') {
      thinkingParts.push(read.text)
      continue
    }
    if (read.kind === 'tool') {
      toolStatus = read.name
      continue
    }
    bodyParts.push({ text: read.text, partial: read.partial })
    bodyEvents += 1
  }
  return {
    body: foldAssistantPieces(bodyParts),
    thinking: foldLiveStreamText(thinkingParts),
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
