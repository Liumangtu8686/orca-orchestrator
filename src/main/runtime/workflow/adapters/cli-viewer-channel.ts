import { normalizeToolChannelName } from '../../../../shared/workflow/tool-display-name'
import { emitLogText } from './cli-process-helpers'

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function thinkingChunk(text: string): string | null {
  const trimmed = text.trim()
  if (!trimmed) {
    return null
  }
  return `${JSON.stringify({ event: 'thinking', text: trimmed })}\n`
}

function toolChunk(name: string): string {
  return `${JSON.stringify({ event: 'tool_call', name: normalizeToolChannelName(name) })}\n`
}

function nestedName(value: unknown): string {
  const rec = asRecord(value)
  return rec ? textOf(rec.name).trim() : ''
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function toolCallName(evt: Record<string, unknown>): string {
  const envelope = asRecord(evt.tool_call)
  if (envelope) {
    for (const key of ['function', 'customToolCall', 'mcpToolCall']) {
      const inner = nestedName(envelope[key])
      if (inner) {
        return inner
      }
    }
    for (const key of Object.keys(envelope)) {
      if (!key.endsWith('ToolCall')) {
        continue
      }
      const stripped = key.slice(0, -'ToolCall'.length)
      if (!stripped || stripped === 'function' || stripped === 'custom' || stripped === 'mcp') {
        return nestedName(envelope[key])
      }
      return stripped
    }
  }
  return textOf(evt.name).trim()
}

export function emitViewerChannel(
  onLogChunk: (stream: 'stdout' | 'stderr' | 'structured', chunk: string) => void,
  rawLine: string
): void {
  const channel = viewerChannelChunk(rawLine)
  if (channel) {
    emitLogText(onLogChunk, 'stdout', channel)
  }
}

export function viewerChannelChunk(rawLine: string): string | null {
  const trimmed = rawLine.trim()
  if (!trimmed.startsWith('{')) {
    return null
  }
  let evt: Record<string, unknown> | null
  try {
    evt = asRecord(JSON.parse(trimmed) as unknown)
  } catch {
    return null
  }
  if (!evt) {
    return null
  }
  const type = textOf(evt.type).toLowerCase()
  const event = textOf(evt.event).toLowerCase()
  if (type === 'thinking' || type === 'reasoning') {
    return thinkingChunk(textOf(evt.text))
  }
  if (type === 'tool_call' || type === 'tool_use' || type === 'tool_call_update') {
    return toolChunk(toolCallName(evt))
  }
  const item = asRecord(evt.item)
  if (item && (type.startsWith('item.') || event.startsWith('item.'))) {
    const itemType = textOf(item.type)
    if (itemType === 'reasoning' || itemType === 'agent_thought') {
      return thinkingChunk(textOf(item.text) || textOf(item.content))
    }
    if (itemType.includes('tool')) {
      return toolChunk(textOf(item.name) || itemType)
    }
  }
  const step = asRecord(evt.step_update)
  if (!step) {
    return null
  }
  const stepType = textOf(step.step_type)
  if (stepType === 'tool' || stepType.includes('tool')) {
    const info = asRecord(step.tool_info)
    const name = textOf(info?.name) || textOf(info?.display_name)
    return toolChunk(name)
  }
  if (stepType === 'thinking' || stepType === 'reasoning' || stepType.includes('thought')) {
    return thinkingChunk(textOf(step.text) || textOf(step.response) || textOf(step.content))
  }
  return null
}
