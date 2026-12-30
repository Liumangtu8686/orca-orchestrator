export type AssistantPiece = {
  text: string
  partial: boolean
}

function overlappingTail(current: string, next: string): number {
  const limit = Math.min(current.length, next.length, 8192)
  for (let size = limit; size >= 8; size -= 1) {
    if (current.endsWith(next.slice(0, size))) {
      return size
    }
  }
  return 0
}

/** Joins assistant deltas without inserted newlines, and keeps one copy of each whole message. */
export function foldAssistantPieces(pieces: readonly AssistantPiece[]): string {
  const segments: string[] = []
  let turn = ''
  let sealed = false
  let turnAt = -1
  const put = (value: string, fresh: boolean): void => {
    if (!fresh && turnAt === segments.length - 1 && turnAt >= 0) {
      segments[turnAt] = value
      return
    }
    segments.push(value)
    turnAt = segments.length - 1
  }
  for (const piece of pieces) {
    const text = piece.text
    if (!text) {
      continue
    }
    if (!turn) {
      turn = text
      sealed = !piece.partial
      put(turn, true)
      continue
    }
    if (text.startsWith(turn)) {
      turn = text
      sealed = true
      put(turn, false)
      continue
    }
    if (turn.startsWith(text)) {
      continue
    }
    if (sealed) {
      const tail = !piece.partial ? overlappingTail(turn, text) : 0
      if (tail > 0) {
        turn = turn.slice(0, -tail) + text
        sealed = true
        put(turn, false)
        continue
      }
      turn = text
      sealed = !piece.partial
      put(turn, true)
      continue
    }
    turn += text
    put(turn, false)
  }
  return segments.join('\n\n')
}

export function createStreamFold(): {
  pushPlain: (text: string) => void
  pushAssistant: (text: string, partial: boolean) => void
  text: () => string
} {
  const pieces: AssistantPiece[] = []
  const plainBefore: string[] = []
  let pendingPlain = ''
  return {
    pushPlain(text: string) {
      const joined = text.trim()
      if (!joined) {
        return
      }
      if (pieces.length === 0) {
        plainBefore.push(joined)
        return
      }
      pendingPlain = pendingPlain ? `${pendingPlain}\n\n${joined}` : joined
    },
    pushAssistant(text: string, partial: boolean) {
      if (!text) {
        return
      }
      pieces.push({ text, partial })
    },
    text() {
      const assistant = foldAssistantPieces(pieces).trim()
      return [plainBefore.join('\n\n'), assistant, pendingPlain].filter(Boolean).join('\n\n').trim()
    }
  }
}

export function isAssistantPartialEvent(evt: {
  type?: unknown
  event?: unknown
  subtype?: unknown
  timestamp_ms?: unknown
  model_call_id?: unknown
}): boolean {
  const tag = (
    typeof evt.type === 'string' ? evt.type : typeof evt.event === 'string' ? evt.event : ''
  ).toLowerCase()
  if (tag !== 'assistant') {
    return false
  }
  return (
    evt.subtype === 'delta' || (typeof evt.timestamp_ms === 'number' && evt.model_call_id == null)
  )
}

function looseText(value: string): string {
  return value.replace(/\s+/g, '')
}

/** Buffers assistant deltas, emits one copy, and drops a later protocol echo of the same text. */
export function createProtocolTextAssembler(): {
  accept: (evt: Record<string, unknown>, text: string) => string[]
  finish: () => string[]
} {
  const pieces: AssistantPiece[] = []
  let joined = ''
  let last = ''
  const takePieces = (): string => {
    const folded = foldAssistantPieces(pieces).trim()
    pieces.length = 0
    if (!folded) {
      return ''
    }
    joined = joined ? `${joined}\n\n${folded}` : folded
    return folded
  }
  const remember = (text: string, out: string[]): void => {
    if (!text || text === last) {
      return
    }
    out.push(text)
    last = text
  }
  return {
    accept(evt, text) {
      if (!text) {
        return []
      }
      if (isAssistantPartialEvent(evt) || eventTag(evt) === 'assistant') {
        pieces.push({ text, partial: isAssistantPartialEvent(evt) })
        return []
      }
      const folded = takePieces()
      const collapsed = looseText(text)
      const have = looseText(joined)
      const echo =
        Boolean(collapsed) && Boolean(have) && (collapsed === have || have.startsWith(collapsed))
      const out: string[] = []
      remember(folded, out)
      if (!echo) {
        remember(text, out)
      }
      return out
    },
    finish() {
      const out: string[] = []
      remember(takePieces(), out)
      return out
    }
  }
}

function eventTag(evt: Record<string, unknown>): string {
  return (
    typeof evt.type === 'string' ? evt.type : typeof evt.event === 'string' ? evt.event : ''
  ).toLowerCase()
}
