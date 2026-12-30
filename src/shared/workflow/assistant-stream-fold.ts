export type AssistantPiece = {
  text: string
  partial: boolean
}

export type AssistantFoldState = {
  committedBlocks: string[]
  pendingPartial: string
  sealed: boolean
}

export function createAssistantFold(): AssistantFoldState {
  return { committedBlocks: [], pendingPartial: '', sealed: false }
}

function committedText(blocks: readonly string[]): string {
  return blocks.join('\n\n')
}

function stripBreakPrefix(value: string): string {
  let index = 0
  while (value.charCodeAt(index) === 10) {
    index += 1
  }
  return index > 0 ? value.slice(index) : value
}

function commitPending(state: AssistantFoldState, text: string): void {
  if (text.length > 0) {
    state.committedBlocks.push(text)
  }
  state.pendingPartial = ''
  state.sealed = true
}

/** Partial deltas append raw. A snapshot that already contains the buffer replaces it. */
export function pushAssistantPiece(state: AssistantFoldState, piece: AssistantPiece): void {
  const text = piece.text
  if (!text) {
    return
  }
  if (piece.partial) {
    absorbPartial(state, text)
    return
  }
  absorbFinal(state, text)
}

function absorbPartial(state: AssistantFoldState, text: string): void {
  const pending = state.pendingPartial
  const head = committedText(state.committedBlocks)
  if (!pending) {
    if (head && (text === head || text.startsWith(head))) {
      state.pendingPartial = stripBreakPrefix(text.slice(head.length))
      state.sealed = false
      return
    }
    state.pendingPartial = text
    state.sealed = false
    return
  }
  if (text.startsWith(pending)) {
    state.pendingPartial = text
    state.sealed = true
    return
  }
  const visible = head ? `${head}\n\n${pending}` : pending
  if (head && (text === visible || text.startsWith(visible) || text.startsWith(head))) {
    const base = text.startsWith(visible) ? visible : head
    const rest = stripBreakPrefix(text.slice(base.length))
    if (text.startsWith(visible)) {
      state.pendingPartial = rest || pending
      state.sealed = true
      return
    }
    commitPending(state, pending)
    state.pendingPartial = rest
    state.sealed = false
    return
  }
  if (state.sealed) {
    commitPending(state, pending)
    state.pendingPartial = text
    state.sealed = false
    return
  }
  state.pendingPartial += text
}

function absorbFinal(state: AssistantFoldState, text: string): void {
  const head = committedText(state.committedBlocks)
  if (head && (text === head || text.startsWith(head))) {
    const rest = stripBreakPrefix(text.slice(head.length))
    state.pendingPartial = ''
    if (rest) {
      state.committedBlocks.push(rest)
    }
    state.sealed = true
    return
  }
  if (head && !state.pendingPartial && head.startsWith(text) && text.length < head.length) {
    state.sealed = true
    return
  }
  commitPending(state, text)
}

/** Sealed paragraphs plus the open partial, with one copy of each segment. */
export function renderAssistantFold(state: AssistantFoldState): string {
  const head = committedText(state.committedBlocks)
  if (!state.pendingPartial) {
    return head
  }
  if (!head) {
    return state.pendingPartial
  }
  return `${head}\n\n${state.pendingPartial}`
}

export function foldAssistantPieces(pieces: readonly AssistantPiece[]): string {
  const state = createAssistantFold()
  for (const piece of pieces) {
    pushAssistantPiece(state, piece)
  }
  return renderAssistantFold(state)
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
      const assistant = foldAssistantPieces(pieces)
      return [plainBefore.join('\n\n'), assistant, pendingPlain]
        .filter((part) => part.length > 0)
        .join('\n\n')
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
    const folded = foldAssistantPieces(pieces)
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
