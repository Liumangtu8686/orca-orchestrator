const PROTOCOL_EVENT_TYPES = new Set([
  'init',
  'step_update',
  'result',
  'status',
  'tool_use',
  'tool_result',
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

const PREAMBLE_LINE_RE =
  /^(?:好的[，,。！!]?\s*)?(?:我(?:会|将|先|会先|先按|按|会按|接下来会|来|马上|正在)|接下来(?:我|我们)?(?:会|将|先)|先(?:按|看|检查|调研|确认|扫描|阅读|梳理|分析|排查)|让我(?:先|来)|正在(?:扫描|调研|检查|分析|读取|查看)|i(?:'ll| will) (?:start by|first|now|begin by|inspect|check|read)|let me (?:first|start by|check|inspect|read))/i

const ZH_CONCLUSION_LABEL =
  '(?:最终结论|核心结论|调研结论|交付总结|最终结果|结果汇总|关键结论|核心发现|主要发现|实施建议|总结|结论|建议|摘要)'
const EN_CONCLUSION_LABEL =
  '(?:final\\s+answer|key\\s+findings|conclusions?|summary|results?|verdict|recommendations?)'

const CONCLUSION_HEADING_RE = new RegExp(
  `^(#{1,6})\\s*(?:\\d+[.、\\s]*)?(?:(?:${ZH_CONCLUSION_LABEL})(?=$|[\\s:：\\-—（(【\\[与及和/，,。])|(?:${EN_CONCLUSION_LABEL})(?=$|[^a-z0-9_]))`,
  'i'
)

const BOLD_CONCLUSION_HEADING_RE = new RegExp(
  `^\\*\\*(?:\\d+[.、\\s]*)?(?:(?:${ZH_CONCLUSION_LABEL})|(?:${EN_CONCLUSION_LABEL}))(?:[\\s:：\\-—（(【\\[与及和/][^\\n*]{0,20})?\\*\\*[:：]?\\s*(.*)$`,
  'i'
)

const APPENDIX_HEADING_RE =
  /^#{1,6}\s*(?:\d+[.、\s]*)?(?:附录|附注|参考|参考资料|相关文件|涉及文件|文件清单|变更文件|改动文件|备注|附表|明细清单|appendix|references?|files?\s+changed|changed\s+files|notes?)(?=$|[\s:：\-—（(【\[，,。])/i

const INLINE_CONCLUSION_PREFIX_RE =
  /^(?:最终结论|核心结论|调研结论|总结|结论|核心发现|最终结果|建议)[:：]\s*/i

const TRUNCATED_PROTOCOL_START_RE =
  /^\{\s*"(?:event|type)"\s*:\s*"(?:init|step_update|result|status|tool_use|tool_result|ping|heartbeat|thread\.started|turn\.started|turn\.completed|item\.started|item\.completed|runStarted|runCompleted|stepStarted|stepCompleted)"|^\{\s*"(?:conversation_id|conversationId|thread_id|step_update|denied_actions|sessionId)"\s*:/i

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

function asRecord(val: unknown): Record<string, unknown> | null {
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

function extractTextFromJsonEvent(evt: Record<string, unknown>): {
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
    return { isProtocol: true, text: resp.trim() || null, deniedNames, toolError }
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
      return { isProtocol: true, text: text.trim() || null, deniedNames, toolError }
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
      return { isProtocol: true, text: text.trim() || null, deniedNames, toolError }
    }
    return { isProtocol: true, text: null, deniedNames, toolError }
  }

  // kiro envelope: only treat data as protocol when accompanied by session/event metadata
  if (dataObj && (hasKiroEnvelope || hasKnownEventTag)) {
    const text = extractStringFromParts(dataObj.text) || extractStringFromParts(dataObj.content)
    return { isProtocol: true, text: text.trim() || null, deniedNames, toolError }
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

  return { isProtocol: true, text: flatText.trim() || null, deniedNames, toolError }
}

function matchCodeFenceToggle(
  trimmedLine: string,
  activeFence: { char: string; len: number } | null
): { toggled: boolean; nextFence: { char: string; len: number } | null } {
  const m = /^(`{3,}|~{3,})(.*)$/.exec(trimmedLine)
  if (!m) {
    return { toggled: false, nextFence: activeFence }
  }
  const marker = m[1]
  const rest = m[2].trim()
  if (!activeFence) {
    return { toggled: true, nextFence: { char: marker[0], len: marker.length } }
  }
  if (marker[0] === activeFence.char && marker.length >= activeFence.len && rest === '') {
    return { toggled: true, nextFence: null }
  }
  return { toggled: false, nextFence: activeFence }
}

/**
 * Cleans CLI JSONL protocol envelopes (such as agy `{"event":"init",...}` / `step_update` / `result`,
 * codex `thread.started` / `turn.completed`, kiro `runStarted`) and truncated protocol fragments,
 * preserving legitimate JSON prose, fenced code blocks, and sequential interleaving order.
 */
export function cleanStructuredStreamText(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) {
    return ''
  }
  const lines = trimmed.split(/\r?\n/)
  let jsonProtocolLines = 0
  const segments: string[] = []
  let pendingPlain: string[] = []
  let lastEventText: string | null = null
  const deniedActions: string[] = []
  let hadEmptyDeniedResult = false
  let lastToolError: string | null = null
  let activeFence: { char: string; len: number } | null = null

  const flushPlain = (): void => {
    const joined = pendingPlain.join('\n').trim()
    if (joined) {
      segments.push(joined)
    }
    pendingPlain = []
  }

  for (const rawLine of lines) {
    const line = rawLine.trim()
    const fenceCheck = matchCodeFenceToggle(line, activeFence)
    if (fenceCheck.toggled) {
      activeFence = fenceCheck.nextFence
      pendingPlain.push(rawLine)
      continue
    }
    if (activeFence) {
      pendingPlain.push(rawLine)
      continue
    }
    if (!line) {
      if (pendingPlain.length > 0) {
        pendingPlain.push('')
      }
      continue
    }
    if (line.startsWith('{') && line.endsWith('}')) {
      try {
        const parsed = JSON.parse(line) as unknown
        const rec = asRecord(parsed)
        if (rec) {
          const res = extractTextFromJsonEvent(rec)
          if (res.isProtocol) {
            jsonProtocolLines += 1
            for (const name of res.deniedNames) {
              if (!deniedActions.includes(name)) {
                deniedActions.push(name)
              }
            }
            if (res.deniedNames.length > 0 && !res.text) {
              hadEmptyDeniedResult = true
            }
            if (res.toolError) {
              lastToolError = res.toolError
            }
            if (res.text && res.text !== lastEventText) {
              flushPlain()
              segments.push(res.text)
              lastEventText = res.text
            }
            continue
          }
        }
      } catch {
        if (isTruncatedProtocolFragment(line)) {
          jsonProtocolLines += 1
          continue
        }
      }
    } else if (isTruncatedProtocolFragment(line)) {
      jsonProtocolLines += 1
      continue
    }
    pendingPlain.push(rawLine)
  }

  flushPlain()
  if (jsonProtocolLines === 0) {
    return trimmed
  }

  const combined = segments.join('\n\n').trim()
  if (combined) {
    return deniedActions.length > 0 && hadEmptyDeniedResult
      ? `${combined}\n\n受只读权限限制，部分操作被拦截：${deniedActions.join('、')}`
      : combined
  }
  if (deniedActions.length > 0) {
    return `未返回正文结论（受只读权限限制，部分操作被拦截：${deniedActions.join('、')}）`
  }
  if (lastToolError) {
    return `未返回正文结论（工具执行受限：${lastToolError.slice(0, 140)}）`
  }
  return '任务已结束，未输出正文结论。'
}

function stripMarkdownNoise(text: string): string {
  return text
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function isIgnorableProseBlock(block: string): boolean {
  const trimmed = block.trim()
  if (!trimmed || /^[-*_]{3,}$/.test(trimmed)) {
    return true
  }
  const nonEmptyLines = trimmed
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  return nonEmptyLines.every((l) => /^\|?[\s:-]+\|[\s|:-]*$/.test(l))
}

function isPreambleParagraph(block: string): boolean {
  const plain = stripMarkdownNoise(block)
  return !plain || PREAMBLE_LINE_RE.test(plain)
}

function removeCodeFences(text: string): string {
  return text.replace(/```[\s\S]*?```/g, '\n').trim()
}

function truncateClean(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (clean.length <= maxChars) {
    return clean
  }
  return `${clean.slice(0, Math.max(1, maxChars - 1))}…`
}

function extractExplicitConclusionSection(lines: string[], maxChars: number): string | null {
  let matchIdx = -1
  let matchLevel = 6
  let inlineAfterBold = ''

  for (let i = 0; i < lines.length; i += 1) {
    const t = lines[i].trim()
    const headingMatch = CONCLUSION_HEADING_RE.exec(t)
    if (headingMatch) {
      matchIdx = i
      matchLevel = headingMatch[1].length
      inlineAfterBold = ''
      continue
    }
    const boldMatch = BOLD_CONCLUSION_HEADING_RE.exec(t)
    if (boldMatch) {
      matchIdx = i
      matchLevel = 6
      inlineAfterBold = boldMatch[1]?.trim() ?? ''
    }
  }
  if (matchIdx < 0) {
    return null
  }

  const tailLines: string[] = inlineAfterBold ? [inlineAfterBold] : []
  for (let i = matchIdx + 1; i < lines.length; i += 1) {
    const t = lines[i].trim()
    const nextHeading = /^(#{1,6})\s+/.exec(t)
    if (nextHeading) {
      if (APPENDIX_HEADING_RE.test(t) || nextHeading[1].length <= matchLevel) {
        break
      }
      if (tailLines.length > 0) {
        break
      }
      continue
    }
    if (t && !/^\|?[\s:-]+\|[\s|:-]*$/.test(t)) {
      tailLines.push(t)
    }
  }
  const sectionText = stripMarkdownNoise(tailLines.join(' '))
  return sectionText ? truncateClean(sectionText, maxChars) : null
}

function stripTrailingAppendixSections(prose: string): string {
  const lines = prose.split(/\r?\n/)
  const kept: string[] = []
  let skippingAppendix = false
  let appendixLevel = 6

  for (const rawLine of lines) {
    const t = rawLine.trim()
    const heading = /^(#{1,6})\s+/.exec(t)
    if (heading) {
      const level = heading[1].length
      if (APPENDIX_HEADING_RE.test(t)) {
        skippingAppendix = true
        appendixLevel = level
        continue
      }
      if (skippingAppendix && level <= appendixLevel) {
        skippingAppendix = false
      }
    }
    if (!skippingAppendix) {
      kept.push(rawLine)
    }
  }
  const result = kept.join('\n').trim()
  return result || prose
}

/**
 * Extracts the most informative final conclusion preview for completed task cards & receipts,
 * skipping protocol metadata, opening process preambles, and trailing appendices.
 */
export function extractFinalConclusionPreview(raw: string, maxChars = 220): string {
  const cleaned = cleanStructuredStreamText(raw)
  if (!cleaned) {
    return ''
  }

  const proseOnly = removeCodeFences(cleaned) || cleaned
  // Exclude trailing appendices BEFORE explicit conclusion heading matching so subheadings inside
  // an appendix (e.g. `## 附录` -> `### 总结`) never override the real conclusion section.
  const withoutAppendix = stripTrailingAppendixSections(proseOnly)
  const lines = withoutAppendix.split(/\r?\n/)

  // 1. Prefer the last explicit conclusion/summary section heading (Chinese & English)
  const explicit = extractExplicitConclusionSection(lines, maxChars)
  if (explicit) {
    return explicit
  }

  // 2. Otherwise inspect paragraphs from the end, skipping preambles & markdown noise
  const blocks = withoutAppendix
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter((b) => !isIgnorableProseBlock(b))

  if (blocks.length === 0) {
    return truncateClean(stripMarkdownNoise(cleaned), maxChars)
  }

  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const plain = stripMarkdownNoise(blocks[i])
    if (INLINE_CONCLUSION_PREFIX_RE.test(plain)) {
      return truncateClean(plain, maxChars)
    }
  }

  const nonPreamble = blocks.filter((b) => !isPreambleParagraph(b))
  const candidates = nonPreamble.length > 0 ? nonPreamble : blocks
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const block = candidates[i]
    const nonTableLines = block
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !/^\|.*\|$/.test(l) && !/^#{1,6}\s+/.test(l))
    const text = stripMarkdownNoise(nonTableLines.join(' '))
    if (text.length >= 12) {
      return truncateClean(text, maxChars)
    }
  }

  const lastPlain = stripMarkdownNoise(candidates[candidates.length - 1])
  return truncateClean(lastPlain || stripMarkdownNoise(cleaned), maxChars)
}

const utf8Encoder = new TextEncoder()

function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).length
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

function sliceLeadingUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || !text) {
    return ''
  }
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (utf8ByteLength(text.slice(0, mid)) <= maxBytes) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  if (lo > 0 && lo < text.length && isHighSurrogate(text.charCodeAt(lo - 1))) {
    lo -= 1
  }
  return text.slice(0, lo)
}

function sliceTrailingUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || !text) {
    return ''
  }
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (utf8ByteLength(text.slice(mid)) <= maxBytes) {
      hi = mid
    } else {
      lo = mid + 1
    }
  }
  if (lo > 0 && lo < text.length && isLowSurrogate(text.charCodeAt(lo))) {
    lo += 1
  }
  const tail = text.slice(lo)
  const firstBreak = tail.indexOf('\n')
  if (firstBreak > 0 && firstBreak < tail.length * 0.35) {
    return tail.slice(firstBreak + 1).trimStart()
  }
  return tail
}

/**
 * Cleans JSONL protocol output and bounds summary size while preserving the trailing conclusion
 * (prioritizing tail budget) so long outputs never lose their final verdict.
 */
export function buildBoundedSummaryPreservingTail(raw: string, maxBytes = 4096): string {
  const cleaned = cleanStructuredStreamText(raw)
  if (!cleaned || utf8ByteLength(cleaned) <= maxBytes) {
    return cleaned
  }
  const divider = '\n\n…\n\n'
  const dividerBytes = utf8ByteLength(divider)
  if (maxBytes <= dividerBytes + 32) {
    return sliceTrailingUtf8(cleaned, maxBytes).trim()
  }
  const available = maxBytes - dividerBytes
  const headBudget = Math.floor(available * 0.35)
  const tailBudget = available - headBudget
  const head = sliceLeadingUtf8(cleaned, headBudget).trimEnd()
  const tail = sliceTrailingUtf8(cleaned, tailBudget).trimStart()
  return `${head}${divider}${tail}`
}
