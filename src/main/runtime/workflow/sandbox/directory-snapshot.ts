import { lstat, readdir, readFile, mkdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { probeFileStream, writeJsonAtomically } from './sandbox-context-collector'

const NOISE_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.orca-wf-stage'])
const NOISE_FILES = new Set(['.DS_Store', 'Thumbs.db'])
const MAX_SNAPSHOT_FILES = 4000
const HASH_BYTE_LIMIT = 32 * 1024 * 1024

export const TARGET_BASE_FILE = 'target_base.json'
export const LIGHT_SNAPSHOT_FILE = 'light_snapshot.json'

export type TargetBaseEntry = {
  sha256: string | null
  sizeBytes: number
  mtimeMs: number
}

export type LightSnapshotEntry = {
  sizeBytes: number
  mtimeMs: number
  sha256?: string
}

export type SnapshotDelta = {
  path: string
  status: 'A' | 'M' | 'D'
  sizeBytes: number
  sha256: string
  isBinary: boolean
}

export function isWorkspaceNoisePath(rel: string): boolean {
  const parts = rel.split(/[\\/]/).filter(Boolean)
  if (parts.some((part) => NOISE_DIRS.has(part) || NOISE_FILES.has(part))) {
    return true
  }
  return (parts.at(-1) ?? '').endsWith('.pyc')
}

async function walkFiles(
  rootDir: string,
  curDir: string,
  out: { relPath: string; fullPath: string; sizeBytes: number; mtimeMs: number }[]
): Promise<void> {
  if (out.length >= MAX_SNAPSHOT_FILES) {
    return
  }
  const entries = await readdir(curDir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (
      out.length >= MAX_SNAPSHOT_FILES ||
      NOISE_DIRS.has(entry.name) ||
      NOISE_FILES.has(entry.name)
    ) {
      continue
    }
    if (entry.name.endsWith('.pyc')) {
      continue
    }
    const fullPath = join(curDir, entry.name)
    const st = await lstat(fullPath).catch(() => null)
    if (!st || st.isSymbolicLink()) {
      continue
    }
    if (st.isDirectory()) {
      await walkFiles(rootDir, fullPath, out)
      continue
    }
    if (!st.isFile()) {
      continue
    }
    out.push({
      relPath: relative(rootDir, fullPath).replace(/\\/g, '/'),
      fullPath,
      sizeBytes: Number(st.size),
      mtimeMs: st.mtimeMs
    })
  }
}

export async function writeTargetBaseIndex(rootDir: string, metaDir: string): Promise<void> {
  const files: { relPath: string; fullPath: string; sizeBytes: number; mtimeMs: number }[] = []
  await walkFiles(rootDir, rootDir, files)
  const index: Record<string, TargetBaseEntry> = {}
  for (const file of files) {
    let sha256: string | null = null
    if (file.sizeBytes <= HASH_BYTE_LIMIT) {
      const probed = await probeFileStream(file.fullPath).catch(() => null)
      sha256 = probed?.sha256 ?? null
    }
    index[file.relPath] = { sha256, sizeBytes: file.sizeBytes, mtimeMs: file.mtimeMs }
  }
  await mkdir(metaDir, { recursive: true })
  await writeJsonAtomically(join(metaDir, TARGET_BASE_FILE), index)
}

export async function readTargetBaseIndex(
  metaDir: string
): Promise<Record<string, TargetBaseEntry>> {
  try {
    const parsed = JSON.parse(await readFile(join(metaDir, TARGET_BASE_FILE), 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {}
    }
    return parsed as Record<string, TargetBaseEntry>
  } catch {
    return {}
  }
}

export async function captureLightSnapshot(
  rootDir: string
): Promise<Record<string, LightSnapshotEntry>> {
  const files: { relPath: string; fullPath: string; sizeBytes: number; mtimeMs: number }[] = []
  await walkFiles(rootDir, rootDir, files)
  const snapshot: Record<string, LightSnapshotEntry> = {}
  for (const file of files) {
    snapshot[file.relPath] = { sizeBytes: file.sizeBytes, mtimeMs: file.mtimeMs }
  }
  return snapshot
}

export async function diffLightSnapshot(
  rootDir: string,
  before: Record<string, LightSnapshotEntry>
): Promise<SnapshotDelta[]> {
  const files: { relPath: string; fullPath: string; sizeBytes: number; mtimeMs: number }[] = []
  await walkFiles(rootDir, rootDir, files)
  const current = new Map(files.map((file) => [file.relPath, file]))
  const delta: SnapshotDelta[] = []
  for (const file of files) {
    const prev = before[file.relPath]
    const changed = !prev || prev.sizeBytes !== file.sizeBytes || prev.mtimeMs !== file.mtimeMs
    if (!changed) {
      continue
    }
    const probed = await probeFileStream(file.fullPath).catch(() => null)
    if (!probed) {
      continue
    }
    if (prev?.sha256 && prev.sha256 === probed.sha256) {
      continue
    }
    delta.push({
      path: file.relPath,
      status: prev ? 'M' : 'A',
      sizeBytes: probed.sizeBytes,
      sha256: probed.sha256,
      isBinary: probed.isBinary
    })
  }
  for (const relPath of Object.keys(before)) {
    if (!current.has(relPath)) {
      delta.push({
        path: relPath,
        status: 'D',
        sizeBytes: before[relPath]?.sizeBytes ?? 0,
        sha256: before[relPath]?.sha256 ?? '',
        isBinary: false
      })
    }
  }
  return delta
}
