import { mkdir, open, readFile, rm, unlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type {
  SoloJournalTurnRecord,
  SoloThreadSegmentRecord
} from '../../../../shared/workflow/workflow-phase6d-types'

const SOLO_JOURNALS_DIRNAME = 'solo-journals'
const WINDOWS_RETRYABLE_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])

type JournalLineRecord =
  | { kind: 'turn_open'; turn: SoloJournalTurnRecord }
  | { kind: 'turn_settled'; turn: SoloJournalTurnRecord }

function sanitizeFileToken(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'session'
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms))
}

async function unlinkWithWindowsRetry(filePath: string, attempts = 5): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    try {
      await unlink(filePath)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT') {
        return
      }
      if (code && WINDOWS_RETRYABLE_CODES.has(code) && i < attempts - 1) {
        await sleep(60 * (i + 1))
        continue
      }
      throw err
    }
  }
}

async function removeDirWithWindowsRetry(dirPath: string, attempts = 5): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    try {
      await rm(dirPath, { recursive: true, force: true })
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT') {
        return
      }
      if (code && WINDOWS_RETRYABLE_CODES.has(code) && i < attempts - 1) {
        await sleep(80 * (i + 1))
        continue
      }
      throw err
    }
  }
}

/**
 * Orchestrator-exclusive append-only JSONL journal store for native ACP solo chats.
 * Strictly isolated from classic Orca's `agent-session-domain.db` and `workflow.sqlite` bodies.
 */
export class SoloJournalStore {
  private readonly rootDir: string

  constructor(workflowDataRoot: string) {
    this.rootDir = join(workflowDataRoot, SOLO_JOURNALS_DIRNAME)
  }

  getRootDir(): string {
    return this.rootDir
  }

  buildSegmentRelPath(threadId: string, seq: number, nativeSessionId: string): string {
    const safeThread = sanitizeFileToken(threadId)
    const safeSession = sanitizeFileToken(nativeSessionId)
    return `${safeThread}/seg_${String(seq).padStart(3, '0')}_${safeSession}.jsonl`
  }

  resolveJournalPath(relPath: string): string {
    const resolved = resolve(this.rootDir, relPath)
    const rootResolved = resolve(this.rootDir)
    if (!resolved.startsWith(rootResolved)) {
      throw new Error(`Invalid solo journal relative path: ${relPath}`)
    }
    return resolved
  }

  /** Appends and syncs a turn record to disk so crash recovery never loses the user's prompt. */
  async appendTurnRecord(
    relPath: string,
    kind: JournalLineRecord['kind'],
    turn: SoloJournalTurnRecord
  ): Promise<void> {
    const filePath = this.resolveJournalPath(relPath)
    await mkdir(dirname(filePath), { recursive: true })
    const line = `${JSON.stringify({ kind, turn } satisfies JournalLineRecord)}\n`
    const fh = await open(filePath, 'a')
    try {
      await fh.writeFile(line, 'utf8')
      await fh.sync()
    } finally {
      await fh.close()
    }
  }

  async readSegmentTurns(relPath: string): Promise<SoloJournalTurnRecord[]> {
    const filePath = this.resolveJournalPath(relPath)
    let raw: string
    try {
      raw = await readFile(filePath, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return []
      }
      throw err
    }
    const byTurnId = new Map<string, SoloJournalTurnRecord>()
    const order: string[] = []
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) {
        continue
      }
      try {
        const parsed = JSON.parse(trimmed) as Partial<JournalLineRecord>
        if (parsed.turn && typeof parsed.turn.turnId === 'string') {
          if (!byTurnId.has(parsed.turn.turnId)) {
            order.push(parsed.turn.turnId)
          }
          byTurnId.set(parsed.turn.turnId, parsed.turn)
        }
      } catch {
        // Ignore truncated last line after an abrupt crash
      }
    }
    return order.map((id) => byTurnId.get(id)!).filter(Boolean)
  }

  /** Reads all turns across ordered segments without spawning any CLI process. */
  async readThreadTurns(
    segments: readonly SoloThreadSegmentRecord[]
  ): Promise<SoloJournalTurnRecord[]> {
    const sorted = [...segments].sort((a, b) => a.seq - b.seq)
    const all: SoloJournalTurnRecord[] = []
    for (const seg of sorted) {
      if (seg.journalRelPath.startsWith('native:')) {
        continue
      }
      const segTurns = await this.readSegmentTurns(seg.journalRelPath)
      all.push(...segTurns)
    }
    return all
  }

  /** Deletes all segment journal files and the thread directory safely on Windows. */
  async deleteThreadJournals(
    threadId: string,
    segments: readonly SoloThreadSegmentRecord[]
  ): Promise<void> {
    for (const seg of segments) {
      if (seg.journalRelPath.startsWith('native:')) {
        continue
      }
      const filePath = this.resolveJournalPath(seg.journalRelPath)
      await unlinkWithWindowsRetry(filePath)
    }
    const threadDir = this.resolveJournalPath(sanitizeFileToken(threadId))
    await removeDirWithWindowsRetry(threadDir)
  }
}

/** Builds a compact plain-text handoff summary when switching CLIs or cold-restarting non-resumable CLIs. */
export function buildCompactHandoffSummary(
  turns: readonly SoloJournalTurnRecord[],
  maxChars = 4800
): string | null {
  const usable = turns.filter((t) => t.userMessage.trim() || t.assistantText.trim())
  if (usable.length === 0) {
    return null
  }
  const chunks: string[] = []
  let total = 0
  const recent = usable.slice(-8)
  for (const t of recent) {
    const userSnippet = t.userMessage.trim().slice(0, 600)
    const assistantSnippet = t.assistantText.trim().slice(0, 900)
    const toolNotes =
      t.toolActions.length > 0
        ? `\n[工具动作] ${t.toolActions
            .slice(0, 5)
            .map((a) => a.label)
            .join('；')}`
        : ''
    const block = `用户：${userSnippet}\n助手（${t.cliId}${t.model ? ` / ${t.model}` : ''}）：${
      assistantSnippet || '（本轮未完成输出）'
    }${toolNotes}`
    if (total + block.length > maxChars && chunks.length > 0) {
      break
    }
    chunks.push(block)
    total += block.length + 2
  }
  if (chunks.length === 0) {
    return null
  }
  return `[前序对话上下文摘要，请无缝延续以下上下文回答用户最新消息]\n\n${chunks.join('\n\n---\n\n')}`
}
