import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  buildBoundedSummaryPreservingTail,
  cleanStructuredStreamText
} from '../../../../shared/workflow/workflow-output-sanitizer'
import type { ArtifactManifest } from '../../../../shared/workflow/workflow-types'
import { generateLowercaseId } from '../../../../shared/workflow/workflow-validation'
import { snapshotDiscoveredMediaArtifacts } from './discovered-media-artifacts'
import {
  captureLightSnapshot,
  diffLightSnapshot,
  LIGHT_SNAPSHOT_FILE,
  type LightSnapshotEntry
} from './directory-snapshot'
import {
  MAX_SINGLE_ATTACHMENT_BYTES,
  snapshotFileSafely,
  writeJsonAtomically
} from './sandbox-context-collector'

const MAX_SUMMARY_BYTES = 4096

export async function beginDirectWorkspace(args: {
  targetDir: string
  metaDir: string
}): Promise<{ execCwd: string; worktreePath: string }> {
  const snapshot = await captureLightSnapshot(args.targetDir)
  await writeJsonAtomically(join(args.metaDir, LIGHT_SNAPSHOT_FILE), snapshot)
  return { execCwd: args.targetDir, worktreePath: args.targetDir }
}

async function readLightSnapshot(
  metaDir: string
): Promise<Record<string, LightSnapshotEntry> | null> {
  try {
    const parsed = JSON.parse(await readFile(join(metaDir, LIGHT_SNAPSHOT_FILE), 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    return parsed as Record<string, LightSnapshotEntry>
  } catch {
    return null
  }
}

export async function collectDirectTargetOutputs(args: {
  runId: string
  nodeId: string
  attemptSeq: number
  targetDir: string
  metaDir: string
  summaryText: string
  fullSummaryText?: string
  saveFullSummaryFile?: (filename: string, content: string) => Promise<string>
}): Promise<{ manifest: ArtifactManifest; manifestPath: string } | null> {
  const before = await readLightSnapshot(args.metaDir)
  if (!before) {
    return null
  }
  const changedFiles = await diffLightSnapshot(args.targetDir, before)
  const artifacts = await snapshotDiscoveredMediaArtifacts({
    rootDir: args.targetDir,
    snapshotDir: join(args.metaDir, 'snapshots'),
    maxBytes: MAX_SINGLE_ATTACHMENT_BYTES,
    snapshot: snapshotFileSafely,
    changedFiles,
    already: []
  })
  const manifestId = generateLowercaseId('man')
  const summarySource = args.fullSummaryText?.trim() ? args.fullSummaryText : args.summaryText
  const rawSummary = cleanStructuredStreamText(summarySource)
  const rawSummaryBytes = Buffer.byteLength(rawSummary, 'utf8')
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
    summary: buildBoundedSummaryPreservingTail(rawSummary, MAX_SUMMARY_BYTES),
    ...(fullSummaryPath ? { fullSummaryPath, summaryOriginalBytes: rawSummaryBytes } : {}),
    changedFiles,
    patchFilePath: null,
    patchTruncated: false,
    patchBytes: 0,
    artifacts,
    superseded: false,
    createdAt: new Date().toISOString()
  }
  const manifestPath = join(args.metaDir, 'artifact_manifest.json')
  await writeJsonAtomically(manifestPath, manifest)
  return { manifest, manifestPath }
}
