import { filePreviewForPath } from '../../../../../shared/file-preview/file-preview-kind'
import type { TypedArtifact } from '../../../../../shared/workflow/typed-artifacts'
import {
  baseName,
  isAbsoluteFsPath,
  isBlockedMediaUrl,
  isDirectMediaUrl,
  joinContainedPath
} from './artifact-preview-policy'

function pathInsideDir(filePath: string, directory: string): boolean {
  const sep = filePath.includes('\\') || directory.includes('\\') ? '\\' : '/'
  const norm = (value: string): string =>
    value
      .replace(/[\\/]+/g, sep)
      .replace(/[\\/]+$/, '')
      .toLowerCase()
  const base = norm(directory)
  const file = norm(filePath)
  return file === base || file.startsWith(`${base}${sep}`)
}

/** Drop `D:\target-dir\` so a not-yet-written absolute path can be rejoined onto the sandbox. */
function tailAfterTopDir(filePath: string): string {
  const parts = filePath.split(/[\\/]+/).filter(Boolean)
  const start = /^[A-Za-z]:$/.test(parts[0] ?? '') ? 2 : 1
  const tail = parts.slice(start)
  return tail.length > 0 ? tail.join('/') : baseName(filePath)
}

export function unpersistedPreviewPath(
  artifact: Pick<TypedArtifact, 'path' | 'name' | 'relativePath'>,
  stagingDir: string
): string | null {
  const staging = stagingDir.trim()
  if (!staging) {
    return null
  }
  const absolute = [artifact.path, artifact.relativePath].find(
    (value): value is string =>
      Boolean(value?.trim()) && isAbsoluteFsPath(value ?? '') && !isBlockedMediaUrl(value ?? '')
  )
  if (absolute && pathInsideDir(absolute, staging) && filePreviewForPath(absolute)) {
    return absolute
  }
  const relative = [artifact.relativePath, artifact.path]
    .map((value) => value?.trim() ?? '')
    .find(
      (value) =>
        value && !isAbsoluteFsPath(value) && !isDirectMediaUrl(value) && !isBlockedMediaUrl(value)
    )
  const tail = relative || tailAfterTopDir(absolute || artifact.name)
  const joined = joinContainedPath(staging, tail)
  return joined && filePreviewForPath(joined) ? joined : null
}

export function pinUnpersistedArtifact<T extends TypedArtifact>(
  artifact: T,
  stagingDir: string
): T {
  const pinned = unpersistedPreviewPath(artifact, stagingDir)
  if (!pinned || pinned === artifact.path) {
    return artifact
  }
  return { ...artifact, path: pinned }
}
