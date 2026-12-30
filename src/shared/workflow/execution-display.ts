import { foldLiveStreamText } from './blueprint-live-attempt'
import {
  createAssistantFold,
  pushAssistantPiece,
  renderAssistantFold,
  type AssistantFoldState
} from './assistant-stream-fold'
import { readWorkflowChunk } from './workflow-stream-channels'

export type ExecutionPhase = 'running' | 'settled' | 'error'

export type ExecutionTimelineItem =
  | { kind: 'thinking'; text: string }
  | { kind: 'tool'; name: string }
  | { kind: 'note'; text: string }

export type ExecutionView = {
  committedBlocks: readonly string[]
  pendingPartial: string
  fullText: string
  summary: string
  timeline: readonly ExecutionTimelineItem[]
}

function splitParagraphs(text: string): string[] {
  return text.split(/\n\n+/).filter((part) => part.trim().length > 0)
}

function paragraphsOf(blocks: readonly string[]): string[] {
  return blocks.flatMap((block) => splitParagraphs(block))
}

function pushThinking(items: ExecutionTimelineItem[], text: string): void {
  const last = items.at(-1)
  if (last?.kind === 'thinking') {
    last.text = foldLiveStreamText([last.text, text])
    return
  }
  items.push({ kind: 'thinking', text })
}

function withError(summary: string, errorMessage: string | null | undefined): string {
  const error = errorMessage?.trim() ?? ''
  if (!error || summary.includes(error)) {
    return summary
  }
  return summary ? `${summary}\n\n${error}` : error
}

function viewFromParagraphs(args: {
  paragraphs: readonly string[]
  pending: string
  timeline: ExecutionTimelineItem[]
  phase: ExecutionPhase
  errorMessage?: string | null
  fullText: string
  committedBlocks: readonly string[]
}): ExecutionView {
  const summarySource = args.paragraphs.at(-1) ?? ''
  const summary =
    args.phase === 'error' ? withError(summarySource, args.errorMessage) : summarySource
  const timeline = args.timeline.filter((item, index, all) => {
    if (item.kind !== 'note' || item.text !== summarySource) {
      return true
    }
    return all.slice(index + 1).some((later) => later.kind === 'note')
  })
  if (args.phase === 'running' && args.pending.length > 0) {
    timeline.push({ kind: 'note', text: args.pending })
  }
  return {
    committedBlocks: args.committedBlocks,
    pendingPartial: args.pending,
    fullText: args.fullText,
    summary,
    timeline
  }
}

function projectChunks(args: {
  chunks: readonly string[]
  phase: ExecutionPhase
  errorMessage?: string | null
}): ExecutionView {
  const state: AssistantFoldState = createAssistantFold()
  const timeline: ExecutionTimelineItem[] = []
  let noted = 0
  for (const chunk of args.chunks) {
    const read = readWorkflowChunk(chunk)
    if (read.kind === 'skip') {
      continue
    }
    if (read.kind === 'thinking') {
      pushThinking(timeline, read.text)
      continue
    }
    if (read.kind === 'tool') {
      timeline.push({ kind: 'tool', name: read.name })
      continue
    }
    pushAssistantPiece(state, { text: read.text, partial: read.partial })
    while (noted < state.committedBlocks.length) {
      for (const paragraph of splitParagraphs(state.committedBlocks[noted] ?? '')) {
        timeline.push({ kind: 'note', text: paragraph })
      }
      noted += 1
    }
  }
  const flush = args.phase !== 'running'
  if (flush && state.pendingPartial.length > 0) {
    state.committedBlocks.push(state.pendingPartial)
    for (const paragraph of splitParagraphs(state.pendingPartial)) {
      timeline.push({ kind: 'note', text: paragraph })
    }
    state.pendingPartial = ''
  }
  const paragraphs = paragraphsOf(state.committedBlocks)
  return viewFromParagraphs({
    paragraphs,
    pending: state.pendingPartial,
    timeline,
    phase: args.phase,
    errorMessage: args.errorMessage,
    fullText: renderAssistantFold(state),
    committedBlocks: state.committedBlocks
  })
}

function projectSettledText(
  text: string,
  phase: ExecutionPhase,
  errorMessage?: string | null
): ExecutionView {
  const paragraphs = splitParagraphs(text)
  const timeline: ExecutionTimelineItem[] = paragraphs.slice(0, -1).map((note) => ({
    kind: 'note' as const,
    text: note
  }))
  return viewFromParagraphs({
    paragraphs,
    pending: '',
    timeline,
    phase,
    errorMessage,
    fullText: text,
    committedBlocks: paragraphs
  })
}

/** Full sealed text stays in `fullText`. The drawer summary is only the last paragraph. */
export function projectExecutionView(args: {
  chunks?: readonly string[]
  phase: ExecutionPhase
  settledText?: string | null
  errorMessage?: string | null
}): ExecutionView {
  const chunks = args.chunks ?? []
  const fromChunks = projectChunks({
    chunks,
    phase: args.phase,
    errorMessage: args.errorMessage
  })
  const settled = projectSettledText(args.settledText ?? '', args.phase, args.errorMessage)
  if (fromChunks.fullText.length === 0 && fromChunks.timeline.length === 0) {
    return settled
  }
  const errorOnly = (args.errorMessage?.trim() ?? '') || ''
  const summaryMissing =
    fromChunks.summary.length === 0 ||
    (args.phase === 'error' && fromChunks.fullText.length === 0 && fromChunks.summary === errorOnly)
  // Thinking and tools alone are not a summary. An open partial must not wipe the last sealed paragraph.
  if (summaryMissing && settled.summary.length > 0) {
    return { ...fromChunks, summary: settled.summary }
  }
  return fromChunks
}
