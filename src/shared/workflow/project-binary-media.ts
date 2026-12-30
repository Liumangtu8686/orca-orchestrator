import { filePreviewForPath } from '../file-preview/file-preview-kind'
import { binaryDiffEntries } from './binary-diff-paths'
import { classifyArtifactKind, type TypedArtifactKind } from './typed-artifacts'

export type ChangedMediaInput = {
  path: string
  status?: string
  sizeBytes?: number
}

export type AbsorbedMedia = {
  path: string
  sizeBytes: number | null
  mime: string | null
  kind: Extract<TypedArtifactKind, 'image' | 'audio' | 'video'>
}

function normalizeArtifactPath(path: string): string {
  return path.trim().replace(/\\/g, '/').replace(/^\.\//, '')
}

function rememberMedia(
  taken: Set<string>,
  media: AbsorbedMedia[],
  path: string,
  sizeBytes: number | null,
  deleted: boolean
): void {
  const relativePath = normalizeArtifactPath(path)
  if (!relativePath || deleted || taken.has(relativePath)) {
    return
  }
  const kind = classifyArtifactKind({ name: relativePath, path: relativePath, isBinary: true })
  if (kind !== 'image' && kind !== 'audio' && kind !== 'video') {
    return
  }
  taken.add(relativePath)
  media.push({
    path: relativePath,
    sizeBytes,
    mime: filePreviewForPath(relativePath)?.mimeType ?? null,
    kind
  })
}

/** Pulls image, audio, and video out of changed files and `Binary files … differ` lines. */
export function absorbBinaryMediaChanges(args: {
  diff: string
  changedFiles: readonly ChangedMediaInput[]
  takenPaths: readonly string[]
}): { diffPaths: string[]; media: AbsorbedMedia[] } {
  const taken = new Set(args.takenPaths.map((path) => normalizeArtifactPath(path)))
  const media: AbsorbedMedia[] = []
  for (const file of args.changedFiles) {
    rememberMedia(taken, media, file.path, file.sizeBytes ?? null, file.status === 'D')
  }
  for (const entry of binaryDiffEntries(args.diff)) {
    rememberMedia(taken, media, entry.path, null, entry.deleted)
  }
  const diffPaths: string[] = []
  const seenDiff = new Set<string>()
  const rememberDiff = (path: string): void => {
    const relativePath = normalizeArtifactPath(path)
    if (!relativePath || taken.has(relativePath) || seenDiff.has(relativePath)) {
      return
    }
    seenDiff.add(relativePath)
    diffPaths.push(relativePath)
  }
  for (const file of args.changedFiles) {
    rememberDiff(file.path)
  }
  for (const entry of binaryDiffEntries(args.diff)) {
    rememberDiff(entry.path)
  }
  return { diffPaths, media }
}
