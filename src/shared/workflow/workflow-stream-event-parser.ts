const PROTOCOL_EVENT_TYPES = new Set([
  'init',
  'system',
  'user',
  'thinking',
  'assistant',
  'step_update',
  'result',
  'status',
  'tool_use',
  'tool_result',
  'tool_call',
  'tool_call_update',
  'error',
  'ping',
  'heartbeat',
  'thread.started',
  'turn.started',
  'turn.completed',
  'item.started',
  'item.completed',
  'runstarted',
  'runcompleted',
  'stepstarted',
  'stepcompleted',
  'content_block_delta',
  'message_start',
  'message_stop'
])

const TRUNCATED_PROTOCOL_START_RE =
  /^\{\s*"(?:event|type)"\s*:\s*"(?:init|system|user|thinking|assistant|step_update|result|status|tool_use|tool_result|ping|heartbeat|thread\.started|turn\.started|turn\.completed|item\.started|item\.completed|runStarted|runCompleted|stepStarted|stepCompleted)"|^\{\s*"(?:conversation_id|conversationId|thread_id|step_update|denied_actions|sessionId|session_id)"\s*:/i

const TRUNCATED_PROTOCOL_TAIL_RE =
  /"(?:conversation_id|conversationId|step_update|step_type|denied_actions|tool_info|cache_read_tokens|cached_input_tokens|thread_id|turn\.completed|item\.completed)"\s*[:}]|"init"\s*:\s*\{|(?:versation_id|p_update|p_type|ied_actions|ol_info|read_tokens|ead_id)"\s*:/i

function extractStringFromParts(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }
  if (!Array.isArray(value)) {
    return ''
  }
  const pieces: string[] = []
  for (const part of value) {
    if (typeof part === 'string') {
      pieces.push(part)
    } else if (part && typeof part === 'object') {
      const rec = part as Record<string, unknown>
      if (typeof rec.text === 'string') {
        pieces.push(rec.text)
      } else if (typeof rec.content === 'string') {
        pieces.push(rec.content)
      }
    }
  }
  return pieces.join('')
}

export function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null
}

function isProtocolResultObject(
  evt: Record<string, unknown>,
  eventTag: string,
  resultObj: Record<string, unknown>
): boolean {
  if (eventTag === 'result') {
    return true
  }
  return (
    'conversation_id' in evt ||
    'conversationId' in evt ||
    'conversation_id' in resultObj ||
    'conversationId' in resultObj ||
    'denied_actions' in resultObj
  )
}

export function isTruncatedProtocolFragment(line: string): boolean {
  if (TRUNCATED_PROTOCOL_START_RE.test(line)) {
    return true
  }
  if (
    !line.startsWith('{') &&
    line.endsWith('}') &&
    TRUNCATED_PROTOCOL_TAIL_RE.test(line) &&
    (/^[",:\]}]/.test(line) || /^[a-z0-9_]+":/.test(line))
  ) {
    return true
  }
  return false
}

export function extractTextFromJsonEvent(evt: Record<string, unknown>): {
  isProtocol: boolean
  text: string | null
  deniedNames: string[]
  toolError: string | null
} {
  const deniedNames: string[] = []
  let toolError: string | null = null

  const eventTag =
    typeof evt.event === 'string'
      ? evt.event.toLowerCase()
      : typeof evt.type === 'string'
        ? evt.type.toLowerCase()
        : ''
  const hasKnownEventTag = PROTOCOL_EVENT_TYPES.has(eventTag)
  const stepUpdate = asRecord(evt.step_update)
  const resultObj = asRecord(evt.result)
  const itemObj = asRecord(evt.item)
  const dataObj = asRecord(evt.data)
  const hasConvMeta =
    ('conversation_id' in evt || 'conversationId' in evt || 'thread_id' in evt) &&
    ('event' in evt ||
      'type' in evt ||
      'init' in evt ||
      'result' in evt ||
      'step_update' in evt ||
      'usage' in evt ||
      'denied_actions' in evt)
  const hasKiroEnvelope =
    ('sessionId' in evt || 'session_id' in evt) &&
    Boolean(dataObj || asRecord(evt.usage) || typeof evt.type === 'string')

  // cursor/grok stream-json non-assistant envelopes must never leak thinking, tool calls, or echoed user prompts
  if (
    eventTag === 'system' ||
    eventTag === 'user' ||
    eventTag === 'thinking' ||
    eventTag === 'tool_call' ||
    eventTag === 'tool_call_update' ||
    eventTag === 'tool_use' ||
    eventTag === 'tool_result'
  ) {
    return { isProtocol: true, text: null, deniedNames, toolError }
  }
  if (eventTag === 'assistant') {
    const msgObj = asRecord(evt.message)
    const text =
      extractStringFromParts(msgObj?.content) ||
      extractStringFromParts(msgObj?.text) ||
      extractStringFromParts(evt.text) ||
      extractStringFromParts(evt.content)
    return { isProtocol: true, text: text.length > 0 ? text : null, deniedNames, toolError }
  }

  // agy result event: {"event":"result","result":{"response":"...","denied_actions":[...]}}
  if (resultObj && isProtocolResultObject(evt, eventTag, resultObj)) {
    if (Array.isArray(resultObj.denied_actions)) {
      for (const item of resultObj.denied_actions) {
        const rec = asRecord(item)
        const label =
          (typeof rec?.display_name === 'string' && rec.display_name) ||
          (typeof rec?.action === 'string' && rec.action) ||
          ''
        if (label && !deniedNames.includes(label)) {
          deniedNames.push(label)
        }
      }
    }
    const resp =
      extractStringFromParts(resultObj.response) ||
      extractStringFromParts(resultObj.text) ||
      extractStringFromParts(resultObj.content)
    return { isProtocol: true, text: resp.length > 0 ? resp : null, deniedNames, toolError }
  }

  // agy step_update event (requires explicit event tag or agy envelope metadata)
  if (
    stepUpdate &&
    (eventTag === 'step_update' ||
      (typeof stepUpdate.step_type === 'string' &&
        ('conversation_id' in stepUpdate ||
          'conversation_id' in evt ||
          'step_index' in stepUpdate)))
  ) {
    const stepType = typeof stepUpdate.step_type === 'string' ? stepUpdate.step_type : ''
    const toolInfo = asRecord(stepUpdate.tool_info)
    const errObj = asRecord(toolInfo?.error)
    if (typeof errObj?.message === 'string' && errObj.message.trim()) {
      toolError = errObj.message.trim()
    }
    if (stepType === 'agent_response' || stepType === 'assistant' || stepType === 'message') {
      const msgObj = asRecord(stepUpdate.message)
      const text =
        extractStringFromParts(stepUpdate.response) ||
        extractStringFromParts(stepUpdate.text) ||
        extractStringFromParts(stepUpdate.content) ||
        extractStringFromParts(msgObj?.content) ||
        extractStringFromParts(msgObj?.text)
      return { isProtocol: true, text: text.length > 0 ? text : null, deniedNames, toolError }
    }
    return { isProtocol: true, text: null, deniedNames, toolError }
  }

  // codex item.completed / item.started event (requires explicit codex item event tag)
  if (
    itemObj &&
    typeof itemObj.type === 'string' &&
    (eventTag === 'item.completed' || eventTag === 'item.started')
  ) {
    if (itemObj.type === 'agent_message' || itemObj.type === 'message') {
      const text = extractStringFromParts(itemObj.text) || extractStringFromParts(itemObj.content)
      return { isProtocol: true, text: text.length > 0 ? text : null, deniedNames, toolError }
    }
    return { isProtocol: true, text: null, deniedNames, toolError }
  }

  // kiro envelope: only treat data as protocol when accompanied by session/event metadata
  if (dataObj && (hasKiroEnvelope || hasKnownEventTag)) {
    const text = extractStringFromParts(dataObj.text) || extractStringFromParts(dataObj.content)
    return { isProtocol: true, text: text.length > 0 ? text : null, deniedNames, toolError }
  }

  const isProtocol = hasKnownEventTag || hasConvMeta || hasKiroEnvelope || 'denied_actions' in evt
  if (!isProtocol) {
    return { isProtocol: false, text: null, deniedNames, toolError }
  }

  const msgObj = asRecord(evt.message)
  const flatText =
    (typeof evt.result === 'string' ? evt.result : '') ||
    (typeof evt.response === 'string' ? evt.response : '') ||
    (typeof evt.delta === 'string' ? evt.delta : '') ||
    extractStringFromParts(evt.text) ||
    extractStringFromParts(evt.content) ||
    extractStringFromParts(msgObj?.content)

  return { isProtocol: true, text: flatText.length > 0 ? flatText : null, deniedNames, toolError }
}
