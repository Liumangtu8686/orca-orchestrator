import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, open, realpath, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import type {
  ArtifactManifest,
  ArtifactSnapshotEntry,
  ChangedFileEntry,
  ContextEnvelope,
  ExpectedArtifactSpec,
  MountedAttachmentRecord,
  NodeHandoffMetadata,
  UpstreamInputEnvelope,
  WorkflowChatTurnRecord,
  WorkflowInjectionRecord,
  WorkflowNodeSpec
} from '../../../../shared/workflow/workflow-types'
import {
  buildBoundedSummaryPreservingTail,
  cleanStructuredStreamText
} from '../../../../shared/workflow/workflow-output-sanitizer'
import {
  generateLowercaseId,
  isSafeRelativeArtifactPath
} from '../../../../shared/workflow/workflow-validation'
import { renderPromptWithDiskHandoff, type SaveHandoffArtifactFn } from './handoff-budget-renderer'

const execFileAsync = promisify(execFile)

export const MAX_SINGLE_ATTACHMENT_BYTES = 5 * 1024 * 1024
export const MAX_TOTAL_ATTACHMENTS_BYTES = 10 * 1024 * 1024
export const MAX_ATTACHMENT_COUNT = 8
export const MAX_LOCAL_INJECTION_HISTORY_BYTES = 16 * 1024
export const MAX_SINGLE_CHAT_WINDOW_BYTES = 64 * 1024
const MAX_UNTRACKED_TEXT_FILE_BYTES = 64 * 1024
const MAX_SUMMARY_BYTES = 4096

function normalizeComparePath(target: string): string {
  const resolved = resolve(target)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function isPathInsideRoot(candidate: string, root: string): boolean {
  const normRoot = normalizeComparePath(root)
  const normCandidate = normalizeComparePath(candidate)
  return normCandidate === normRoot || normCandidate.startsWith(`${normRoot}${sep}`)
}

function isBufferBinary(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 4096)
  for (let i = 0; i < limit; i += 1) {
    if (buf[i] === 0) {
      return true
    }
  }
  return false
}

async function runGit(cwd: string, args: string[], maxBuffer = 16 * 1024 * 1024): Promise<string> {
  const fullArgs = process.platform === 'win32' ? ['-c', 'core.longpaths=true', ...args] : args
  const { stdout } = await execFileAsync('git', fullArgs, {
    cwd,
    maxBuffer,
    windowsHide: true,
    encoding: 'utf8'
  })
  return stdout
}

/** Streams file hash and detects binary from first 4KiB without loading large files into RAM. */
export async function probeFileStream(
  filePath: string
): Promise<{ isBinary: boolean; sizeBytes: number; sha256: string }> {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash('sha256')
    let sizeBytes = 0
    let checkedBinary = false
    let isBinary = false
    const stream = createReadStream(filePath, { highWaterMark: 64 * 1024 })
    stream.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      if (!checkedBinary) {
        isBinary = isBufferBinary(buf)
        checkedBinary = true
      }
      sizeBytes += buf.length
      hash.update(buf)
    })
    stream.once('error', reject)
    stream.once('end', () => resolvePromise({ isBinary, sizeBytes, sha256: hash.digest('hex') }))
  })
}

/** Bounded FD read (caps at maxBytes + 1 so growing files cannot exhaust memory). */
async function readBoundedFromFd(
  fh: Awaited<ReturnType<typeof open>>,
  maxBytes: number
): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  const buf = Buffer.allocUnsafe(64 * 1024)
  while (true) {
    const { bytesRead } = await fh.read(buf, 0, buf.length, null)
    if (bytesRead === 0) {
      break
    }
    total += bytesRead
    if (total > maxBytes) {
      throw new Error(
        `ATTACHMENT_INVALID: File grew beyond max limit (${maxBytes} bytes) during read`
      )
    }
    chunks.push(Buffer.from(buf.subarray(0, bytesRead)))
  }
  return Buffer.concat(chunks, total)
}

/** Securely snapshots a file using lstat + realpath + FD dev/ino identity check + bounded read. */
export async function snapshotFileSafely(args: {
  sourcePath: string
  allowedRoot?: string
  snapshotDir: string
  maxBytes: number
  displayName?: string
}): Promise<{
  snapshotPath: string
  sha256: string
  sizeBytes: number
  isBinary: boolean
  displayName: string
}> {
  const linkStats = await lstat(args.sourcePath, { bigint: true })
  if (linkStats.isSymbolicLink() || !linkStats.isFile()) {
    throw new Error(
      `ATTACHMENT_INVALID: Source must be a regular non-symlink file: ${args.sourcePath}`
    )
  }
  const realSource = await realpath(args.sourcePath)
  if (args.allowedRoot) {
    const realRoot = await realpath(args.allowedRoot)
    if (!isPathInsideRoot(realSource, realRoot)) {
      throw new Error(`ATTACHMENT_INVALID: Path escapes allowed root: ${args.sourcePath}`)
    }
  }
  if (Number(linkStats.size) > args.maxBytes) {
    throw new Error(
      `ATTACHMENT_INVALID: File exceeds max limit (${args.maxBytes} bytes): ${args.sourcePath}`
    )
  }
  const fh = await open(realSource, 'r')
  try {
    const fdStat = await fh.stat({ bigint: true })
    if (!fdStat.isFile() || fdStat.dev !== linkStats.dev || fdStat.ino !== linkStats.ino) {
      throw new Error(
        `ATTACHMENT_INVALID: File identity changed during open (TOCTOU rejected): ${args.sourcePath}`
      )
    }
    const content = await readBoundedFromFd(fh, args.maxBytes)
    const sha256 = createHash('sha256').update(content).digest('hex')
    const isBinary = isBufferBinary(content)
    await mkdir(args.snapshotDir, { recursive: true })
    const snapshotPath = join(args.snapshotDir, `snap_${randomUUID().slice(0, 12)}`)
    const tmpPath = `${snapshotPath}.tmp`
    await writeFile(tmpPath, content)
    await rename(tmpPath, snapshotPath)
    return {
      snapshotPath,
      sha256,
      sizeBytes: content.length,
      isBinary,
      displayName: args.displayName ?? basename(args.sourcePath)
    }
  } finally {
    await fh.close()
  }
}

export async function writeJsonAtomically(targetPath: string, payload: unknown): Promise<void> {
  await mkdir(dirname(targetPath), { recursive: true })
  const tmpPath = `${targetPath}.${randomUUID().slice(0, 8)}.tmp`
  const data = `${JSON.stringify(payload, null, 2)}\n`
  const fh = await open(tmpPath, 'w')
  try {
    await fh.writeFile(data, 'utf8')
    await fh.sync()
  } finally {
    await fh.close()
  }
  await rename(tmpPath, targetPath)
}

export function buildUnifiedNewFilePatch(relPath: string, content: Buffer): string {
  const text = content.toString('utf8')
  const normalized = relPath.replace(/\\/g, '/')
  if (text.length === 0) {
    return `diff --git a/${normalized} b/${normalized}\nnew file mode 100644\n--- /dev/null\n+++ b/${normalized}\n`
  }
  const endsWithNewline = text.endsWith('\n')
  const stripped = endsWithNewline ? text.slice(0, -1) : text
  const lines = stripped.split('\n')
  const body = lines.map((l) => `+${l}`).join('\n')
  const eofMarker = endsWithNewline ? '\n' : '\n\\ No newline at end of file\n'
  return `diff --git a/${normalized} b/${normalized}\nnew file mode 100644\n--- /dev/null\n+++ b/${normalized}\n@@ -0,0 +1,${lines.length} @@\n${body}${eofMarker}`
}

async function buildUntrackedPatchAndEntries(
  worktreePath: string,
  untrackedPaths: string[]
): Promise<{ entries: ChangedFileEntry[]; patchBlocks: string[]; hasOmittedFiles: boolean }> {
  const entries: ChangedFileEntry[] = []
  const patchBlocks: string[] = []
  let hasOmittedFiles = false
  for (const relPath of untrackedPaths) {
    const fullPath = join(worktreePath, relPath)
    try {
      const st = await lstat(fullPath)
      if (st.isSymbolicLink() || !st.isFile()) {
        continue
      }
      // Check size and stream-hash BEFORE reading text into memory (P1-15).
      const probed = await probeFileStream(fullPath)
      entries.push({
        path: relPath,
        status: 'U',
        isBinary: probed.isBinary,
        sizeBytes: probed.sizeBytes,
        sha256: probed.sha256
      })
      if (!probed.isBinary && probed.sizeBytes <= MAX_UNTRACKED_TEXT_FILE_BYTES) {
        const fh = await open(fullPath, 'r')
        try {
          const content = await readBoundedFromFd(fh, MAX_UNTRACKED_TEXT_FILE_BYTES)
          patchBlocks.push(buildUnifiedNewFilePatch(relPath, content))
        } finally {
          await fh.close()
        }
      } else {
        // Binary or >64 KiB untracked files are omitted from unified patch; mark incomplete so applyResult blocks partial apply.
        hasOmittedFiles = true
      }
    } catch {
      // Skip vanished temporary files
    }
  }
  return { entries, patchBlocks, hasOmittedFiles }
}

/** Parses `git diff -z --name-status` (NUL-delimited, safe for Chinese/quoted paths). */
function parseNameStatusZ(raw: string): { status: ChangedFileEntry['status']; path: string }[] {
  const tokens = raw.split('\0').filter((t) => t.length > 0)
  const out: { status: ChangedFileEntry['status']; path: string }[] = []
  for (let i = 0; i < tokens.length; i += 1) {
    const code = tokens[i]?.[0]
    if (!code) {
      continue
    }
    if (code === 'R' || code === 'C') {
      const newPath = tokens[i + 2]
      if (newPath) {
        out.push({ status: 'R', path: newPath })
      }
      i += 2
    } else if (code === 'A' || code === 'M' || code === 'D' || code === 'U') {
      const filePath = tokens[i + 1]
      if (filePath) {
        out.push({ status: code, path: filePath })
      }
      i += 1
    } else {
      const filePath = tokens[i + 1]
      if (filePath) {
        out.push({ status: 'M', path: filePath })
      }
      i += 1
    }
  }
  return out
}

/** Collects all 4 required change categories (committed, staged/unstaged, untracked text, binary manifest) + expected artifacts. */
export async function collectWorktreeOutputs(args: {
  runId: string
  nodeId: string
  attemptSeq: number
  baseCommitSha: string | null
  worktreePath: string | null
  metaDir: string
  summaryText: string
  fullSummaryText?: string
  saveFullSummaryFile?: (filename: string, content: string) => Promise<string>
  expectedArtifacts: ExpectedArtifactSpec[]
}): Promise<{ manifest: ArtifactManifest; manifestPath: string }> {
  const manifestId = generateLowercaseId('man')
  const snapshotsDir = join(args.metaDir, 'snapshots')
  const changedFiles: ChangedFileEntry[] = []
  let patchFilePath: string | null = null
  let patchBytes = 0
  let patchTruncated = false

  if (args.worktreePath && args.baseCommitSha) {
    const nameStatusRaw = await runGit(args.worktreePath, [
      'diff',
      '-z',
      '--name-status',
      args.baseCommitSha
    ])
    for (const item of parseNameStatusZ(nameStatusRaw)) {
      let isBinary = false
      let sizeBytes: number | undefined
      let sha256: string | undefined
      if (item.status !== 'D') {
        try {
          const full = join(args.worktreePath, item.path)
          const probed = await probeFileStream(full)
          isBinary = probed.isBinary
          sizeBytes = probed.sizeBytes
          if (isBinary) {
            sha256 = probed.sha256
          }
        } catch {
          // File may not exist
        }
      }
      changedFiles.push({ path: item.path, status: item.status, isBinary, sizeBytes, sha256 })
    }

    const trackedPatch = await runGit(args.worktreePath, ['diff', '--binary', args.baseCommitSha])
    const untrackedRaw = await runGit(args.worktreePath, [
      'ls-files',
      '-z',
      '--others',
      '--exclude-standard'
    ])
    const untrackedList = untrackedRaw.split('\0').filter((p) => p.length > 0)
    const {
      entries: untrackedEntries,
      patchBlocks,
      hasOmittedFiles
    } = await buildUntrackedPatchAndEntries(args.worktreePath, untrackedList)
    changedFiles.push(...untrackedEntries)
    if (hasOmittedFiles) {
      patchTruncated = true
    }

    const combinedPatch = [trackedPatch.trimEnd(), ...patchBlocks].filter(Boolean).join('\n')
    if (combinedPatch.length > 0) {
      patchFilePath = join(args.metaDir, `${manifestId}.patch`)
      await mkdir(args.metaDir, { recursive: true })
      await writeFile(patchFilePath, `${combinedPatch}\n`, 'utf8')
      patchBytes = Buffer.byteLength(combinedPatch, 'utf8')
    }
  }

  const artifacts: ArtifactSnapshotEntry[] = []
  if (args.worktreePath) {
    for (const spec of args.expectedArtifacts) {
      if (!isSafeRelativeArtifactPath(spec.path)) {
        throw new Error(`ATTACHMENT_INVALID: Unsafe expectedArtifact path ${spec.path}`)
      }
      const sourcePath = join(args.worktreePath, spec.path)
      try {
        const snap = await snapshotFileSafely({
          sourcePath,
          allowedRoot: args.worktreePath,
          snapshotDir: snapshotsDir,
          maxBytes: MAX_SINGLE_ATTACHMENT_BYTES,
          displayName: spec.name
        })
        artifacts.push({
          name: spec.name,
          relativePath: relative(args.worktreePath, sourcePath).replace(/\\/g, '/'),
          snapshotPath: snap.snapshotPath,
          sha256: snap.sha256,
          sizeBytes: snap.sizeBytes,
          isBinary: snap.isBinary
        })
      } catch (err) {
        if (spec.required) {
          throw err
        }
      }
    }
  }

  const summarySource = args.fullSummaryText?.trim() ? args.fullSummaryText : args.summaryText
  const rawSummary = cleanStructuredStreamText(summarySource)
  const rawSummaryBytes = Buffer.byteLength(rawSummary, 'utf8')
  const trimmedSummary = buildBoundedSummaryPreservingTail(rawSummary, MAX_SUMMARY_BYTES)
  let fullSummaryPath: string | null = null
  if (rawSummaryBytes > MAX_SUMMARY_BYTES && args.saveFullSummaryFile) {
    fullSummaryPath = await args
      .saveFullSummaryFile(`node_${args.nodeId}_${manifestId}_full.md`, rawSummary)
      .catch(() => null)
  }
  const manifest: ArtifactManifest = {
    manifestId,
    runId: args.runId,
    nodeId: args.nodeId,
    attemptSeq: args.attemptSeq,
    baseCommitSha: args.baseCommitSha,
    summary: trimmedSummary,
    ...(fullSummaryPath ? { fullSummaryPath, summaryOriginalBytes: rawSummaryBytes } : {}),
    changedFiles,
    patchFilePath,
    patchTruncated,
    patchBytes,
    artifacts,
    superseded: false,
    createdAt: new Date().toISOString()
  }
  const manifestPath = join(args.metaDir, 'artifact_manifest.json')
  await writeJsonAtomically(manifestPath, manifest)
  return { manifest, manifestPath }
}

/** Assembles minimal structured ContextEnvelope under strict 3-budget closure and returns exact delivered injection IDs. */
export async function buildContextEnvelopeAndPrompt(args: {
  runId: string
  node: WorkflowNodeSpec
  attemptSeq: number
  subTurnSeq: number
  taskPrompt: string
  globalConstraints: string[]
  upstreamInputs: UpstreamInputEnvelope[]
  localInjections: WorkflowInjectionRecord[]
  workspaceDeltaSummary: string | null
  boardContext?: string | null
  saveHandoffFile?: SaveHandoffArtifactFn
  metaDir: string
}): Promise<{
  envelope: ContextEnvelope
  envelopePath: string
  renderedPrompt: string
  deliveredInjectionIds: string[]
  handoff: NodeHandoffMetadata
}> {
  const nonce = randomBytes(6).toString('hex')
  let historyBytes = 0
  const selectedInjections: ContextEnvelope['localInjections'] = []
  const deliveredInjectionIds: string[] = []
  for (let i = args.localInjections.length - 1; i >= 0; i -= 1) {
    const inj = args.localInjections[i]
    const sz = Buffer.byteLength(inj.instruction, 'utf8')
    if (historyBytes + sz > MAX_LOCAL_INJECTION_HISTORY_BYTES) {
      continue
    }
    historyBytes += sz
    selectedInjections.unshift({
      injectionId: inj.injectionId,
      createdAt: inj.createdAt,
      instruction: inj.instruction,
      mountedFiles: inj.mountedFiles
    })
    deliveredInjectionIds.unshift(inj.injectionId)
  }

  const envelope: ContextEnvelope = {
    schemaVersion: '1.1.0',
    runId: args.runId,
    nodeId: args.node.nodeId,
    attemptSeq: args.attemptSeq,
    subTurnSeq: args.subTurnSeq,
    nonce,
    taskPrompt: args.taskPrompt,
    globalConstraints: args.globalConstraints,
    workspaceDeltaSummary: args.workspaceDeltaSummary,
    upstreamInputs: args.upstreamInputs,
    localInjections: selectedInjections
  }

  const { renderedPrompt, handoff } = await renderPromptWithDiskHandoff({
    env: envelope,
    budgetBytes: args.node.contextBudgetBytes,
    boardContext: args.boardContext,
    saveHandoffFile: args.saveHandoffFile
  })
  const envelopePath = join(args.metaDir, 'context_envelope.json')
  await writeJsonAtomically(envelopePath, { ...envelope, handoff })
  return { envelope, envelopePath, renderedPrompt, deliveredInjectionIds, handoff }
}

export async function snapshotAttachmentsWithBudget(args: {
  attachments: { sourcePath: string; displayName?: string }[]
  existingCount: number
  existingTotalBytes: number
  attachmentsDir: string
  maxCount?: number
  maxTotalBytes?: number
}): Promise<MountedAttachmentRecord[]> {
  const maxCount = args.maxCount ?? MAX_ATTACHMENT_COUNT
  const maxTotalBytes = args.maxTotalBytes ?? MAX_TOTAL_ATTACHMENTS_BYTES
  if (args.existingCount + args.attachments.length > maxCount) {
    throw new Error(`ATTACHMENT_INVALID: Exceeds max ${maxCount} attachments per attempt`)
  }
  let runningBytes = args.existingTotalBytes
  const mounted: MountedAttachmentRecord[] = []
  for (const item of args.attachments) {
    const snap = await snapshotFileSafely({
      sourcePath: item.sourcePath,
      snapshotDir: args.attachmentsDir,
      maxBytes: MAX_SINGLE_ATTACHMENT_BYTES,
      displayName: item.displayName
    })
    runningBytes += snap.sizeBytes
    if (runningBytes > maxTotalBytes) {
      throw new Error(`ATTACHMENT_INVALID: Total attachments exceed ${maxTotalBytes} bytes`)
    }
    mounted.push(snap)
  }
  return mounted
}

/**
 * Builds prompt for single_chat multi-turn execution:
 * - When `useNativeSession` is true on a follow-up turn, sends only the new queued user message(s) + attachments.
 * - Otherwise uses a relaxed 64 KiB structured sliding window over `chatTurns` (with older turns compacted).
 */
export async function buildSingleChatPromptAndEnvelope(args: {
  runId: string
  node: WorkflowNodeSpec
  attemptSeq: number
  subTurnSeq: number
  taskPrompt: string
  globalConstraints: string[]
  chatTurns: WorkflowChatTurnRecord[]
  pendingInjections: WorkflowInjectionRecord[]
  workspaceDeltaSummary: string | null
  useNativeSession: boolean
  metaDir: string
}): Promise<{
  renderedPrompt: string
  deliveredInjectionIds: string[]
  currentUserMessage: string
}> {
  const nonce = randomBytes(6).toString('hex')
  const totalBudget = Math.min(
    Math.max(args.node.contextBudgetBytes, MAX_LOCAL_INJECTION_HISTORY_BYTES),
    MAX_SINGLE_CHAT_WINDOW_BYTES
  )

  const constraintsSection =
    args.globalConstraints.length > 0
      ? `## Global Constraints\n${args.globalConstraints.map((c) => `- ${c}`).join('\n')}`
      : ''
  const deltaSection = args.workspaceDeltaSummary
    ? `## Current Workspace Delta\n${args.workspaceDeltaSummary}`
    : ''
  const fixedHeaderBytes =
    Buffer.byteLength(constraintsSection, 'utf8') +
    Buffer.byteLength(deltaSection, 'utf8') +
    (args.useNativeSession && args.subTurnSeq > 1
      ? 256
      : Buffer.byteLength(args.taskPrompt, 'utf8') + 512)

  // Pack queued injections in chronological order within totalBudget; leave overflow queued for next turn.
  const maxNewBytes = Math.max(2048, totalBudget - fixedHeaderBytes)
  const selectedParts: string[] = []
  const deliveredInjectionIds: string[] = []
  let newMessageBytes = 0
  for (const inj of args.pendingInjections) {
    const files = inj.mountedFiles
      .map(
        (f) =>
          `${f.displayName} (${f.isBinary ? 'binary' : 'text'}, ${f.sizeBytes}B) => ${f.snapshotPath}`
      )
      .join('; ')
    const part = `${inj.instruction}${files ? `\nMountedFiles: ${files}` : ''}`
    const partBytes = Buffer.byteLength(part, 'utf8')
    if (selectedParts.length > 0 && newMessageBytes + partBytes > maxNewBytes) {
      break
    }
    selectedParts.push(part)
    deliveredInjectionIds.push(inj.injectionId)
    newMessageBytes += partBytes
  }

  const currentUserMessage = selectedParts.length > 0 ? selectedParts.join('\n\n') : args.taskPrompt

  let renderedPrompt: string
  if (args.useNativeSession && args.subTurnSeq > 1 && selectedParts.length > 0) {
    const parts = [currentUserMessage]
    if (deltaSection) {
      parts.push(deltaSection)
    }
    renderedPrompt = parts.join('\n\n')
  } else {
    const lastCompactIdx = args.chatTurns.findLastIndex((t) => t.turnKind === 'compact_summary')
    const activeTurns = lastCompactIdx >= 0 ? args.chatTurns.slice(lastCompactIdx) : args.chatTurns
    const compactBaseline = lastCompactIdx >= 0 ? activeTurns[0] : null
    const trailingTurns = lastCompactIdx >= 0 ? activeTurns.slice(1) : activeTurns

    const compactSection = compactBaseline
      ? `## Compacted Conversation Context\n${compactBaseline.assistantSummary}`
      : ''
    const historyBudget = Math.max(
      0,
      totalBudget - fixedHeaderBytes - newMessageBytes - Buffer.byteLength(compactSection, 'utf8')
    )
    const keptTurns: string[] = []
    let usedBytes = 0
    let compactedCount = 0
    for (let i = trailingTurns.length - 1; i >= 0; i -= 1) {
      const turn = trailingTurns[i]
      const block = `[Turn ${turn.subTurnSeq}]\nUser: ${turn.userMessage}\nAssistant: ${turn.assistantSummary}`
      const sz = Buffer.byteLength(block, 'utf8')
      if (usedBytes + sz <= historyBudget) {
        keptTurns.unshift(block)
        usedBytes += sz
      } else {
        compactedCount += 1
      }
    }
    const sections: string[] = []
    if (constraintsSection) {
      sections.push(constraintsSection)
    }
    if (args.subTurnSeq === 1 && keptTurns.length === 0 && !compactSection) {
      sections.push(args.taskPrompt)
      if (selectedParts.length > 0) {
        sections.push(`## Additional User Instructions\n${selectedParts.join('\n\n')}`)
      }
    } else {
      if (compactSection) {
        sections.push(compactSection)
      } else {
        sections.push(`## Initial Topic\n${args.taskPrompt}`)
      }
      if (compactedCount > 0) {
        sections.push(`(${compactedCount} earlier conversation turn(s) omitted due to window cap)`)
      }
      if (keptTurns.length > 0) {
        sections.push(`## Recent Conversation History (nonce=${nonce})`, ...keptTurns)
      }
      sections.push(`## New User Message (Turn ${args.subTurnSeq})\n${currentUserMessage}`)
    }
    if (deltaSection) {
      sections.push(deltaSection)
    }
    renderedPrompt = sections.join('\n\n')
  }

  await writeJsonAtomically(join(args.metaDir, 'context_envelope.json'), {
    schemaVersion: '1.1.0',
    mode: 'single_chat',
    runId: args.runId,
    nodeId: args.node.nodeId,
    attemptSeq: args.attemptSeq,
    subTurnSeq: args.subTurnSeq,
    useNativeSession: args.useNativeSession,
    deliveredInjectionIds
  })

  return { renderedPrompt, deliveredInjectionIds, currentUserMessage }
}
