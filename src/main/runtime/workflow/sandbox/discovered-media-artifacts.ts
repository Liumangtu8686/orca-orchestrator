import { basename, join } from 'node:path'
import { classifyArtifactKind } from '../../../../shared/workflow/typed-artifacts'
import type {
  ArtifactSnapshotEntry,
  ChangedFileEntry
} from '../../../../shared/workflow/workflow-types'
import { isSafeRelativeArtifactPath } from '../../../../shared/workflow/workflow-validation'

type Snapshot = (args: {
  sourcePath: string
  allowedRoot?: string
  snapshotDir: string
  maxBytes: number
  displayName?: string
}) => Promise<{
  snapshotPath: string
  sha256: string
  sizeBytes: number
  isBinary: boolean
  displayName: string
}>

/** Copies newly produced image, audio, and video into the manifest artifact list. */
export async function snapshotDiscoveredMediaArtifacts(args: {
  rootDir: string
  snapshotDir: string
  maxBytes: number
  snapshot: Snapshot
  changedFiles: readonly ChangedFileEntry[]
  already: readonly { relativePath: string }[]
}): Promise<ArtifactSnapshotEntry[]> {
  const snap = args.snapshot
  const taken = new Set(args.already.map((item) => item.relativePath.replace(/\\/g, '/')))
  const out: ArtifactSnapshotEntry[] = []
  for (const file of args.changedFiles) {
    if (file.status === 'D') {
      continue
    }
    const relativePath = file.path.replace(/\\/g, '/')
    if (!isSafeRelativeArtifactPath(relativePath) || taken.has(relativePath)) {
      continue
    }
    const kind = classifyArtifactKind({
      name: relativePath,
      path: relativePath,
      isBinary: file.isBinary
    })
    if (kind !== 'image' && kind !== 'audio' && kind !== 'video') {
      continue
    }
    taken.add(relativePath)
    const name = basename(relativePath)
    const sourcePath = join(args.rootDir, ...relativePath.split('/'))
    try {
      const saved = await snap({
        sourcePath,
        allowedRoot: args.rootDir,
        snapshotDir: args.snapshotDir,
        maxBytes: args.maxBytes,
        displayName: name
      })
      out.push({
        name,
        relativePath,
        snapshotPath: saved.snapshotPath,
        sha256: saved.sha256,
        sizeBytes: saved.sizeBytes,
        isBinary: saved.isBinary
      })
    } catch {
      out.push({
        name,
        relativePath,
        snapshotPath: '',
        sha256: file.sha256 ?? '',
        sizeBytes: file.sizeBytes ?? 0,
        isBinary: true
      })
    }
  }
  return out
}
