import { randomUUID } from 'node:crypto'
import { mkdir, open, rename, unlink } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import type {
  ArtifactManifest,
  RunBoardEntry,
  RunBoardEntryKind,
  WorkflowEventRecord,
  WorkflowMutationResult,
  WorkflowNodeSpec,
  WorkflowRunBoardResult,
  WorkflowRunRecord
} from '../../../../shared/workflow/workflow-types'
import { extractFinalConclusionPreview } from '../../../../shared/workflow/workflow-output-sanitizer'
import { generateLowercaseId } from '../../../../shared/workflow/workflow-validation'
import type { WorkflowDb } from '../db/workflow-db'
import type { WorkflowEngine } from './workflow-engine'
import { failMutation } from './workflow-interventions'

const DEFAULT_BOARD_CONTEXT_BYTES = 2048
const MAX_AUTO_TAKEAWAY_CHARS = 240
const BOARD_MARKER_RE = /^\[BOARD:(decision|contract|risk|note)\]\s*(.+)$/i

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.patch': 'text/x-diff',
  '.diff': 'text/x-diff',
  '.json': 'application/json',
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.js': 'text/javascript',
  '.jsx': 'text/javascript',
  '.py': 'text/x-python',
  '.html': 'text/html',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav'
}

export function inferArtifactMime(filePath: string): string {
  const ext = extname(filePath).toLowerCase()
  return MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

export function getRunBoardPaths(
  runDataRoot: string,
  runId: string
): { runDir: string; boardPath: string; artifactsDir: string } {
  const runDir = join(runDataRoot, runId.toLowerCase())
  return {
    runDir,
    boardPath: join(runDir, 'board.md'),
    artifactsDir: join(runDir, 'artifacts')
  }
}

async function writeTextAtomically(targetPath: string, content: string): Promise<void> {
  await mkdir(dirname(targetPath), { recursive: true })
  const tmpPath = `${targetPath}.${randomUUID().slice(0, 8)}.tmp`
  try {
    const fh = await open(tmpPath, 'w')
    try {
      await fh.writeFile(content, 'utf8')
      await fh.sync()
    } finally {
      await fh.close()
    }
    await rename(tmpPath, targetPath)
  } catch (err) {
    await unlink(tmpPath).catch(() => {})
    throw err
  }
}

function kindLabelZh(kind: RunBoardEntryKind): string {
  switch (kind) {
    case 'decision':
      return '决策'
    case 'contract':
      return '约定'
    case 'risk':
      return '风险'
    case 'artifact':
      return '产物'
    case 'note':
      return '记录'
  }
}

function renderBoardMarkdown(run: WorkflowRunRecord | null, entries: RunBoardEntry[]): string {
  const title = run?.title || run?.runId || 'Workflow Run'
  const lines: string[] = [
    `# 共享黑板 · ${title}`,
    '',
    `- Run ID: \`${run?.runId ?? ''}\``,
    `- 更新时间: ${new Date().toISOString()}`,
    ''
  ]
  const notes = entries.filter((e) => e.kind !== 'artifact')
  const artifacts = entries.filter((e) => e.kind === 'artifact')

  lines.push('## 共享约定与结论', '')
  if (notes.length === 0) {
    lines.push('_（暂无条目）_', '')
  } else {
    for (const e of notes) {
      const pinTag = e.pinned ? ' [置顶]' : ''
      lines.push(`- **[${kindLabelZh(e.kind)}]${pinTag}** (${e.authorLabel}): ${e.content}`)
    }
    lines.push('')
  }

  lines.push('## 本轮产物清单', '')
  if (artifacts.length === 0) {
    lines.push('_（暂无登记产物）_', '')
  } else {
    for (const a of artifacts) {
      const mimeTag = a.artifactMime ? ` \`${a.artifactMime}\`` : ''
      const pathPart = a.artifactPath ? ` -> \`${a.artifactPath}\`` : ''
      lines.push(`- **${a.authorLabel}**: ${a.content}${mimeTag}${pathPart}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

const boardSyncChains = new Map<string, Promise<string>>()

/** Serializes per-run board.md writes so an older DB snapshot can never overwrite a newer board.md. */
export function syncBoardMarkdownFile(
  db: WorkflowDb,
  runDataRoot: string,
  runId: string
): Promise<string> {
  const key = `${runDataRoot}::${runId.toLowerCase()}`
  const prev = boardSyncChains.get(key) ?? Promise.resolve('')
  const next = prev
    .catch(() => '')
    .then(async () => {
      const { boardPath } = getRunBoardPaths(runDataRoot, runId)
      try {
        if (!db.isOpen()) {
          return boardPath
        }
        const run = db.getRun(runId)
        const entries = db.listBoardEntries(runId)
        await writeTextAtomically(boardPath, renderBoardMarkdown(run, entries))
      } catch {
        // Safe degradation: filesystem issues never interrupt scheduler state transitions
      }
      return boardPath
    })
  const tracked = next.finally(() => {
    if (boardSyncChains.get(key) === tracked) {
      boardSyncChains.delete(key)
    }
  })
  boardSyncChains.set(key, tracked)
  return tracked
}

/** Renders a bounded <= 2KB board context section for AI node prompts, prioritizing pinned then latest entries. */
export function renderBoundedBoardContext(
  db: WorkflowDb,
  runDataRoot: string,
  runId: string,
  maxBytes = DEFAULT_BOARD_CONTEXT_BYTES
): string | null {
  const entries = db.listBoardEntries(runId)
  if (entries.length === 0) {
    return null
  }
  const { boardPath } = getRunBoardPaths(runDataRoot, runId)
  const pinned = entries.filter((e) => e.pinned)
  const unpinnedLatestFirst = entries.filter((e) => !e.pinned).reverse()
  const ordered = [...pinned, ...unpinnedLatestFirst]

  const header = '【本轮共享黑板】'
  const footer = `（完整共享黑板路径：${boardPath}）`
  let usedBytes = Buffer.byteLength(`${header}\n${footer}\n`, 'utf8')
  const selected: string[] = []
  let omitted = 0

  for (const e of ordered) {
    const pinPrefix = e.pinned ? '[置顶]' : ''
    const pathSuffix = e.artifactPath ? ` (${e.artifactPath})` : ''
    const line = `- [${kindLabelZh(e.kind)}]${pinPrefix} ${e.authorLabel}: ${e.content.replace(/\s+/g, ' ').trim()}${pathSuffix}`
    const lineBytes = Buffer.byteLength(`${line}\n`, 'utf8')
    if (usedBytes + lineBytes <= maxBytes) {
      selected.push(line)
      usedBytes += lineBytes
    } else {
      omitted += 1
    }
  }
  if (selected.length === 0) {
    return `${header}\n${footer}`
  }
  const omitLine = omitted > 0 ? `（其余 ${omitted} 条已省略，按需查阅完整黑板）` : null
  return [header, ...selected, ...(omitLine ? [omitLine] : []), footer].join('\n')
}

export function parseBoardMarkersFromOutput(
  text: string
): { kind: Exclude<RunBoardEntryKind, 'artifact'>; content: string }[] {
  const results: { kind: Exclude<RunBoardEntryKind, 'artifact'>; content: string }[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const match = BOARD_MARKER_RE.exec(rawLine.trim())
    if (match) {
      const kind = match[1].toLowerCase() as Exclude<RunBoardEntryKind, 'artifact'>
      const content = match[2].trim().slice(0, 600)
      if (content) {
        results.push({ kind, content })
      }
    }
  }
  return results.slice(0, 8)
}

function extractConciseTakeaway(summary: string): string | null {
  const withoutMarkers = summary
    .split(/\r?\n/)
    .filter((l) => !BOARD_MARKER_RE.test(l.trim()))
    .join('\n')
  const preview = extractFinalConclusionPreview(withoutMarkers, MAX_AUTO_TAKEAWAY_CHARS)
  if (!preview || preview === '(命令执行成功，无输出)') {
    return null
  }
  return preview
}

/** Writes full untruncated handoff content to `<runDir>/artifacts/` and idempotently registers it on the board. */
export async function writeRunHandoffArtifact(args: {
  db: WorkflowDb
  runDataRoot: string
  runId: string
  nodeId: string
  authorLabel: string
  filename: string
  content: string
  mime?: string
  description: string
  now?: string
}): Promise<{ filePath: string; bytes: number }> {
  const { artifactsDir } = getRunBoardPaths(args.runDataRoot, args.runId)
  const safeName = args.filename.replace(/[^a-zA-Z0-9._-]/g, '_')
  const filePath = join(artifactsDir, safeName)
  const bytes = Buffer.byteLength(args.content, 'utf8')
  await writeTextAtomically(filePath, args.content)

  const existing = args.db
    .listBoardEntries(args.runId)
    .find((e) => e.kind === 'artifact' && e.artifactPath === filePath)
  if (!existing) {
    args.db.insertBoardEntry({
      id: generateLowercaseId('brd'),
      runId: args.runId,
      kind: 'artifact',
      authorNodeId: args.nodeId,
      authorLabel: args.authorLabel,
      content: args.description,
      artifactPath: filePath,
      artifactMime: args.mime ?? inferArtifactMime(filePath),
      pinned: false,
      createdAt: args.now ?? new Date().toISOString()
    })
  }
  await syncBoardMarkdownFile(args.db, args.runDataRoot, args.runId)
  return { filePath, bytes }
}

/** Records a completed node's markers/takeaway & produced files to the Run Board safely. */
export async function recordNodeCompletionToBoard(args: {
  db: WorkflowDb
  runDataRoot: string
  run: WorkflowRunRecord
  spec: WorkflowNodeSpec
  manifest: ArtifactManifest
  fullAssistantText: string
  now: string
}): Promise<WorkflowEventRecord | null> {
  try {
    const { db, runDataRoot, run, spec, manifest, fullAssistantText, now } = args
    const authorLabel = spec.title || spec.nodeId
    const existing = db.listBoardEntries(run.runId)
    const existingPaths = new Set(existing.map((e) => e.artifactPath).filter(Boolean))
    let added = 0

    const markers = parseBoardMarkersFromOutput(fullAssistantText || manifest.summary)
    if (markers.length > 0) {
      for (const m of markers) {
        db.insertBoardEntry({
          id: generateLowercaseId('brd'),
          runId: run.runId,
          kind: m.kind,
          authorNodeId: spec.nodeId,
          authorLabel,
          content: m.content,
          artifactPath: null,
          artifactMime: null,
          pinned: m.kind === 'contract',
          createdAt: now
        })
        added += 1
      }
    } else {
      const takeaway = extractConciseTakeaway(manifest.summary)
      if (takeaway) {
        db.insertBoardEntry({
          id: generateLowercaseId('brd'),
          runId: run.runId,
          kind: 'note',
          authorNodeId: spec.nodeId,
          authorLabel,
          content: takeaway,
          artifactPath: null,
          artifactMime: null,
          pinned: false,
          createdAt: now
        })
        added += 1
      }
    }

    if (manifest.patchFilePath && manifest.changedFiles.length > 0) {
      if (!existingPaths.has(manifest.patchFilePath)) {
        db.insertBoardEntry({
          id: generateLowercaseId('brd'),
          runId: run.runId,
          kind: 'artifact',
          authorNodeId: spec.nodeId,
          authorLabel,
          content: `代码变更补丁（${manifest.changedFiles.length} 个文件）`,
          artifactPath: manifest.patchFilePath,
          artifactMime: 'text/x-diff',
          pinned: false,
          createdAt: now
        })
        existingPaths.add(manifest.patchFilePath)
        added += 1
      }
    }

    for (const art of manifest.artifacts) {
      if (existingPaths.has(art.snapshotPath)) {
        continue
      }
      db.insertBoardEntry({
        id: generateLowercaseId('brd'),
        runId: run.runId,
        kind: 'artifact',
        authorNodeId: spec.nodeId,
        authorLabel,
        content: `${art.name} (${art.relativePath})`,
        artifactPath: art.snapshotPath,
        artifactMime: inferArtifactMime(art.relativePath),
        pinned: false,
        createdAt: now
      })
      existingPaths.add(art.snapshotPath)
      added += 1
    }

    if (added === 0) {
      return null
    }
    await syncBoardMarkdownFile(db, runDataRoot, run.runId)
    return db.appendEvent(
      run.runId,
      'run.board_updated',
      { count: db.listBoardEntries(run.runId).length, nodeId: spec.nodeId },
      now
    )
  } catch {
    return null
  }
}

/** Inherits pinned decision/contract entries and final summary from previous round in the same threadId. */
export function inheritBoardFromPreviousRoundInTx(args: {
  db: WorkflowDb
  prevRun: WorkflowRunRecord
  newRunId: string
  now: string
}): number {
  const { db, prevRun, newRunId, now } = args
  const prevEntries = db.listBoardEntries(prevRun.runId)
  let copied = 0
  for (const entry of prevEntries) {
    if (entry.pinned && (entry.kind === 'decision' || entry.kind === 'contract')) {
      db.insertBoardEntry({
        id: generateLowercaseId('brd'),
        runId: newRunId,
        kind: entry.kind,
        authorNodeId: null,
        authorLabel: `第 ${prevRun.roundIndex} 轮 · ${entry.authorLabel}`,
        content: entry.content,
        artifactPath: entry.artifactPath,
        artifactMime: entry.artifactMime,
        pinned: true,
        createdAt: now
      })
      copied += 1
    }
  }
  const latestNote = [...prevEntries]
    .reverse()
    .find((e) => e.kind !== 'artifact' && !e.pinned && e.content.trim().length > 0)
  if (latestNote) {
    db.insertBoardEntry({
      id: generateLowercaseId('brd'),
      runId: newRunId,
      kind: 'note',
      authorNodeId: null,
      authorLabel: `第 ${prevRun.roundIndex} 轮摘要`,
      content: latestNote.content.slice(0, MAX_AUTO_TAKEAWAY_CHARS),
      artifactPath: null,
      artifactMime: null,
      pinned: false,
      createdAt: now
    })
    copied += 1
  }
  return copied
}

export function getRunBoardSnapshot(
  engine: WorkflowEngine,
  runId: string
): WorkflowRunBoardResult | null {
  const run = engine.db.getRun(runId)
  if (!run) {
    return null
  }
  const { boardPath, artifactsDir } = getRunBoardPaths(engine.sandbox.getRunDataRoot(), runId)
  return {
    runId,
    boardPath,
    artifactsDir,
    entries: engine.db.listBoardEntries(runId)
  }
}

export async function appendBoardEntryAction(
  engine: WorkflowEngine,
  params: {
    runId: string
    kind: RunBoardEntryKind
    content: string
    authorLabel?: string
    artifactPath?: string | null
    artifactMime?: string | null
    pinned?: boolean
  }
): Promise<WorkflowMutationResult<{ entry: RunBoardEntry; boardPath: string }>> {
  const run = engine.db.getRun(params.runId)
  if (!run) {
    return failMutation('RUN_NOT_FOUND', `Run ${params.runId} not found`)
  }
  const now = new Date().toISOString()
  const entry: RunBoardEntry = {
    id: generateLowercaseId('brd'),
    runId: params.runId,
    kind: params.kind,
    authorNodeId: null,
    authorLabel: params.authorLabel?.trim() || '人工补充',
    content: params.content.trim(),
    artifactPath: params.artifactPath?.trim() || null,
    artifactMime:
      params.artifactMime?.trim() ||
      (params.artifactPath ? inferArtifactMime(params.artifactPath) : null),
    pinned: Boolean(params.pinned),
    createdAt: now
  }
  const emitted: WorkflowEventRecord[] = []
  await engine.withRunLock(params.runId, () => {
    engine.db.transaction(() => {
      engine.db.insertBoardEntry(entry)
      emitted.push(
        engine.db.appendEvent(
          params.runId,
          'run.board_updated',
          { count: engine.db.listBoardEntries(params.runId).length, entryId: entry.id },
          now
        )
      )
    })
  })
  // Broadcast immediately after DB commit to preserve monotonic seq ordering before async disk sync.
  engine.broadcastEvents(emitted)
  const boardPath = await syncBoardMarkdownFile(
    engine.db,
    engine.sandbox.getRunDataRoot(),
    params.runId
  )
  return { ok: true, data: { entry, boardPath } }
}

export async function updateBoardEntryAction(
  engine: WorkflowEngine,
  params: { runId: string; entryId: string; pinned?: boolean; delete?: boolean }
): Promise<WorkflowMutationResult<{ entry?: RunBoardEntry; deleted?: boolean }>> {
  const run = engine.db.getRun(params.runId)
  if (!run) {
    return failMutation('RUN_NOT_FOUND', `Run ${params.runId} not found`)
  }
  const now = new Date().toISOString()
  const emitted: WorkflowEventRecord[] = []
  let deleted = false
  let updated: RunBoardEntry | null = null

  const err = await engine.withRunLock(params.runId, () => {
    const existing = engine.db.getBoardEntry(params.runId, params.entryId)
    if (!existing) {
      return failMutation('NODE_NOT_FOUND', `Board entry ${params.entryId} not found`)
    }
    engine.db.transaction(() => {
      if (params.delete) {
        deleted = engine.db.deleteBoardEntry(params.runId, params.entryId)
      } else if (typeof params.pinned === 'boolean') {
        engine.db.updateBoardEntryPinned(params.runId, params.entryId, params.pinned)
        updated = engine.db.getBoardEntry(params.runId, params.entryId)
      } else {
        updated = existing
      }
      emitted.push(
        engine.db.appendEvent(
          params.runId,
          'run.board_updated',
          { count: engine.db.listBoardEntries(params.runId).length, entryId: params.entryId },
          now
        )
      )
    })
    return null
  })
  if (err) {
    return err
  }
  // Broadcast immediately after DB commit to preserve monotonic seq ordering before async disk sync.
  engine.broadcastEvents(emitted)
  await syncBoardMarkdownFile(engine.db, engine.sandbox.getRunDataRoot(), params.runId)
  return {
    ok: true,
    data: deleted ? { deleted: true } : { entry: updated ?? undefined, deleted: false }
  }
}
