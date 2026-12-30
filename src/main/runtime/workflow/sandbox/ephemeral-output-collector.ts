import { copyFile, lstat, mkdir, open, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { createTwoFilesPatch } from 'diff'
import type {
  ArtifactManifest,
  ArtifactSnapshotEntry,
  ChangedFileEntry,
  ExpectedArtifactSpec
} from '../../../../shared/workflow/workflow-types'
import {
  buildBoundedSummaryPreservingTail,
  cleanStructuredStreamText
} from '../../../../shared/workflow/workflow-output-sanitizer'
import {
  generateLowercaseId,
  isSafeRelativeArtifactPath
} from '../../../../shared/workflow/workflow-validation'
import {
  buildUnifiedNewFilePatch,
  MAX_SINGLE_ATTACHMENT_BYTES,
  probeFileStream,
  snapshotFileSafely,
  writeJsonAtomically
} from './sandbox-context-collector'
import { snapshotDiscoveredMediaArtifacts } from './discovered-media-artifacts'

const SKIP_DIRS = new Set(['.git', 'node_modules', '.DS_Store'])
const MAX_EPHEMERAL_FILES = 500
const MAX_EPHEMERAL_TOTAL_BYTES = 64 * 1024 * 1024
const MAX_EPHEMERAL_SINGLE_FILE_BYTES = 10 * 1024 * 1024
const MAX_TEXT_PATCH_FILE_BYTES = 64 * 1024
const MAX_SUMMARY_BYTES = 4096

export type EphemeralFileRecord = {
  sizeBytes: number
  sha256: string
  isBinary: boolean
  baselineCopyPath?: string
}

export type EphemeralBaselineMap = Record<string, EphemeralFileRecord>

function buildDeletedFilePatch(relPath: string, oldContent: Buffer): string {
  const normalized = relPath.replace(/\\/g, '/')
  const text = oldContent.toString('utf8')
  if (text.length === 0) {
    return `diff --git a/${normalized} b/${normalized}\ndeleted file mode 100644\n--- a/${normalized}\n+++ /dev/null\n`
  }
  const endsWithNewline = text.endsWith('\n')
  const stripped = endsWithNewline ? text.slice(0, -1) : text
  const lines = stripped.split('\n')
  const body = lines.map((l) => `-${l}`).join('\n')
  const eofMarker = endsWithNewline ? '\n' : '\n\\ No newline at end of file\n'
  return `diff --git a/${normalized} b/${normalized}\ndeleted file mode 100644\n--- a/${normalized}\n+++ /dev/null\n@@ -1,${lines.length} +0,0 @@\n${body}${eofMarker}`
}

function buildModifiedFilePatch(relPath: string, oldContent: Buffer, newContent: Buffer): string {
  const normalized = relPath.replace(/\\/g, '/')
  const rawDiff = createTwoFilesPatch(
    `a/${normalized}`,
    `b/${normalized}`,
    oldContent.toString('utf8'),
    newContent.toString('utf8'),
    '',
    ''
  )
  const stripped = rawDiff.replace(/^=+\r?\n/, '')
  return `diff --git a/${normalized} b/${normalized}\n${stripped}`
}

async function walkRegularFiles(
  rootDir: string,
  curDir: string,
  out: { relPath: string; fullPath: string }[]
): Promise<void> {
  if (out.length >= MAX_EPHEMERAL_FILES) {
    return
  }
  const entries = await readdir(curDir, { withFileTypes: true })
  for (const entry of entries) {
    if (out.length >= MAX_EPHEMERAL_FILES) {
      break
    }
    if (SKIP_DIRS.has(entry.name)) {
      continue
    }
    const fullPath = join(curDir, entry.name)
    const st = await lstat(fullPath).catch(() => null)
    if (!st || st.isSymbolicLink()) {
      continue
    }
    if (st.isDirectory()) {
      await walkRegularFiles(rootDir, fullPath, out)
    } else if (st.isFile()) {
      const relPath = relative(rootDir, fullPath).replace(/\\/g, '/')
      out.push({ relPath, fullPath })
    }
  }
}

/** Seeds an isolated ephemeral directory from an optional non-Git source folder and records baseline hashes. */
export async function seedAndSnapshotEphemeralDir(args: {
  sourceDir: string | null
  ephemeralDir: string
  metaDir: string
}): Promise<EphemeralBaselineMap> {
  await mkdir(args.ephemeralDir, { recursive: true })
  await mkdir(args.metaDir, { recursive: true })
  const baseline: EphemeralBaselineMap = {}

  if (args.sourceDir) {
    const files: { relPath: string; fullPath: string }[] = []
    await walkRegularFiles(args.sourceDir, args.sourceDir, files)
    let totalBytes = 0
    for (const file of files) {
      const probed = await probeFileStream(file.fullPath).catch(() => null)
      if (!probed) {
        continue
      }
      if (probed.sizeBytes > MAX_EPHEMERAL_SINGLE_FILE_BYTES) {
        continue
      }
      if (totalBytes + probed.sizeBytes > MAX_EPHEMERAL_TOTAL_BYTES) {
        break
      }
      const destPath = join(args.ephemeralDir, file.relPath)
      await mkdir(dirname(destPath), { recursive: true })
      await copyFile(file.fullPath, destPath)
      totalBytes += probed.sizeBytes
      let baselineCopyPath: string | undefined
      if (!probed.isBinary && probed.sizeBytes <= MAX_TEXT_PATCH_FILE_BYTES) {
        const baselineDir = join(args.metaDir, 'baseline_texts')
        await mkdir(baselineDir, { recursive: true })
        baselineCopyPath = join(baselineDir, `${probed.sha256}.txt`)
        await copyFile(file.fullPath, baselineCopyPath).catch(() => {
          baselineCopyPath = undefined
        })
      }
      baseline[file.relPath] = { ...probed, ...(baselineCopyPath ? { baselineCopyPath } : {}) }
    }
  }

  await writeJsonAtomically(join(args.metaDir, 'ephemeral_baseline.json'), baseline)
  return baseline
}

async function readSmallText(filePath: string): Promise<Buffer | null> {
  try {
    const fh = await open(filePath, 'r')
    try {
      const buf = Buffer.allocUnsafe(MAX_TEXT_PATCH_FILE_BYTES + 1)
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
      if (bytesRead > MAX_TEXT_PATCH_FILE_BYTES) {
        return null
      }
      return Buffer.from(buf.subarray(0, bytesRead))
    } finally {
      await fh.close()
    }
  } catch {
    return null
  }
}

/** Collects directory snapshot changes (A/M/D), text patches, and expected artifacts for an ephemeral_dir sandbox. */
export async function collectEphemeralDirOutputs(args: {
  runId: string
  nodeId: string
  attemptSeq: number
  ephemeralDir: string
  metaDir: string
  summaryText: string
  fullSummaryText?: string
  saveFullSummaryFile?: (filename: string, content: string) => Promise<string>
  expectedArtifacts: ExpectedArtifactSpec[]
}): Promise<{ manifest: ArtifactManifest; manifestPath: string }> {
  const manifestId = generateLowercaseId('man')
  const baselinePath = join(args.metaDir, 'ephemeral_baseline.json')
  let baseline: EphemeralBaselineMap = {}
  try {
    baseline = JSON.parse(await readFile(baselinePath, 'utf8')) as EphemeralBaselineMap
  } catch {
    baseline = {}
  }

  const currentFiles: { relPath: string; fullPath: string }[] = []
  await walkRegularFiles(args.ephemeralDir, args.ephemeralDir, currentFiles)
  const currentMap = new Map<string, { fullPath: string; probed: EphemeralFileRecord }>()
  for (const f of currentFiles) {
    const probed = await probeFileStream(f.fullPath).catch(() => null)
    if (probed) {
      currentMap.set(f.relPath, { fullPath: f.fullPath, probed })
    }
  }

  const changedFiles: ChangedFileEntry[] = []
  const patchBlocks: string[] = []

  for (const [relPath, { fullPath, probed }] of currentMap) {
    const prev = baseline[relPath]
    if (!prev) {
      changedFiles.push({
        path: relPath,
        status: 'A',
        isBinary: probed.isBinary,
        sizeBytes: probed.sizeBytes,
        sha256: probed.sha256
      })
      if (!probed.isBinary && probed.sizeBytes <= MAX_TEXT_PATCH_FILE_BYTES) {
        const buf = await readSmallText(fullPath)
        if (buf) {
          patchBlocks.push(buildUnifiedNewFilePatch(relPath, buf))
        }
      }
    } else if (prev.sha256 !== probed.sha256) {
      changedFiles.push({
        path: relPath,
        status: 'M',
        isBinary: probed.isBinary,
        sizeBytes: probed.sizeBytes,
        sha256: probed.sha256
      })
      if (!probed.isBinary && probed.sizeBytes <= MAX_TEXT_PATCH_FILE_BYTES) {
        const newBuf = await readSmallText(fullPath)
        const oldBuf = prev.baselineCopyPath ? await readSmallText(prev.baselineCopyPath) : null
        if (newBuf && oldBuf) {
          patchBlocks.push(buildModifiedFilePatch(relPath, oldBuf, newBuf))
        } else if (newBuf) {
          patchBlocks.push(buildUnifiedNewFilePatch(relPath, newBuf))
        }
      }
    }
  }

  for (const [relPath, prev] of Object.entries(baseline)) {
    if (!currentMap.has(relPath)) {
      changedFiles.push({
        path: relPath,
        status: 'D',
        isBinary: prev.isBinary,
        sizeBytes: prev.sizeBytes
      })
      if (!prev.isBinary && prev.baselineCopyPath) {
        const oldBuf = await readSmallText(prev.baselineCopyPath)
        if (oldBuf) {
          patchBlocks.push(buildDeletedFilePatch(relPath, oldBuf))
        }
      }
    }
  }

  let patchFilePath: string | null = null
  let patchBytes = 0
  const combinedPatch = patchBlocks.join('\n')
  if (combinedPatch.length > 0) {
    patchFilePath = join(args.metaDir, `${manifestId}.patch`)
    await mkdir(args.metaDir, { recursive: true })
    await writeFile(patchFilePath, `${combinedPatch}\n`, 'utf8')
    patchBytes = Buffer.byteLength(combinedPatch, 'utf8')
  }

  const artifacts: ArtifactSnapshotEntry[] = []
  const snapshotsDir = join(args.metaDir, 'snapshots')
  for (const spec of args.expectedArtifacts) {
    if (!isSafeRelativeArtifactPath(spec.path)) {
      throw new Error(`ATTACHMENT_INVALID: Unsafe expectedArtifact path ${spec.path}`)
    }
    const sourcePath = join(args.ephemeralDir, spec.path)
    try {
      const snap = await snapshotFileSafely({
        sourcePath,
        allowedRoot: args.ephemeralDir,
        snapshotDir: snapshotsDir,
        maxBytes: MAX_SINGLE_ATTACHMENT_BYTES,
        displayName: spec.name
      })
      artifacts.push({
        name: spec.name,
        relativePath: spec.path.replace(/\\/g, '/'),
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
  artifacts.push(
    ...(await snapshotDiscoveredMediaArtifacts({
      rootDir: args.ephemeralDir,
      snapshotDir: snapshotsDir,
      maxBytes: MAX_SINGLE_ATTACHMENT_BYTES,
      snapshot: snapshotFileSafely,
      changedFiles,
      already: artifacts
    }))
  )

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
    baseCommitSha: null,
    summary: trimmedSummary,
    ...(fullSummaryPath ? { fullSummaryPath, summaryOriginalBytes: rawSummaryBytes } : {}),
    changedFiles,
    patchFilePath,
    patchTruncated: false,
    patchBytes,
    artifacts,
    superseded: false,
    createdAt: new Date().toISOString()
  }
  const manifestPath = join(args.metaDir, 'artifact_manifest.json')
  await writeJsonAtomically(manifestPath, manifest)
  return { manifest, manifestPath }
}

/** Collects minimal manifest for workspacePolicy === "none" (pure chat without filesystem workspace). */
export async function collectChatOnlyOutputs(args: {
  runId: string
  nodeId: string
  attemptSeq: number
  metaDir: string
  summaryText: string
  fullSummaryText?: string
  saveFullSummaryFile?: (filename: string, content: string) => Promise<string>
}): Promise<{ manifest: ArtifactManifest; manifestPath: string }> {
  const manifestId = generateLowercaseId('man')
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
    baseCommitSha: null,
    summary: trimmedSummary,
    ...(fullSummaryPath ? { fullSummaryPath, summaryOriginalBytes: rawSummaryBytes } : {}),
    changedFiles: [],
    patchFilePath: null,
    patchTruncated: false,
    patchBytes: 0,
    artifacts: [],
    superseded: false,
    createdAt: new Date().toISOString()
  }
  const manifestPath = join(args.metaDir, 'artifact_manifest.json')
  await writeJsonAtomically(manifestPath, manifest)
  return { manifest, manifestPath }
}
