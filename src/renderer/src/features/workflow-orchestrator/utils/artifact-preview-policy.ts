import { filePreviewForPath } from '../../../../../shared/file-preview/file-preview-kind'
import {
  classifyArtifactKind,
  countDiffLines,
  type TypedArtifact,
  type TypedArtifactKind
} from '../../../../../shared/workflow/typed-artifacts'
import {
  parseUnifiedDiff,
  type DiffFileStatus,
  type ParsedDiffFile,
  type ParsedDiffLine
} from './diff-parser'

export const NARROW_DIFF_PREVIEW_COUNT = 5
export const NARROW_DIFF_FOLD_AFTER = 6
export const NARROW_IMAGE_CAP = 6
export const NARROW_VIDEO_CAP = 4
export const NARROW_AUDIO_CAP = 5
export const CONTEXT_FOLD_MIN = 8

const CORE_EXT = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'go',
  'rs',
  'java',
  'kt',
  'kts',
  'cs',
  'c',
  'cc',
  'cpp',
  'h',
  'hpp',
  'swift',
  'rb',
  'php'
])
const LOW_EXT = new Set(['md', 'markdown', 'txt', 'json', 'yml', 'yaml', 'toml', 'lock', 'svg'])

export type MediaSourcePlan =
  | { kind: 'direct'; src: string }
  | { kind: 'grant'; filePath: string }
  | { kind: 'unavailable' }

export type PreviewScrollTarget = 'top' | 'bottom' | 'keep'

export type FoldedDiffRow =
  | { kind: 'line'; line: ParsedDiffLine; key: string }
  | { kind: 'context-fold'; count: number; lines: ParsedDiffLine[]; key: string }

export type PreviewAssetGroups = {
  images: TypedArtifact[]
  videos: TypedArtifact[]
  audios: TypedArtifact[]
  files: TypedArtifact[]
}

export function extensionOfPath(path: string): string {
  const base = baseName(path)
  const dot = base.lastIndexOf('.')
  if (dot <= 0) {
    return ''
  }
  return base.slice(dot + 1).toLowerCase()
}

export function baseName(path: string): string {
  const parts = path.split(/[/\\]/)
  return parts.at(-1) || path
}

export function isAbsoluteFsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('/') || path.startsWith('\\\\')
}

export function isDirectMediaUrl(value: string): boolean {
  return /^(data:|blob:|https?:|orca-media:)/i.test(value.trim())
}

export function isBlockedMediaUrl(value: string): boolean {
  return /^file:/i.test(value.trim())
}

/** Join a relative artifact onto its output directory. `..` and `file:` never leave the directory. */
export function joinContainedPath(baseDir: string, relativePath: string): string | null {
  const base = baseDir.trim()
  const relative = relativePath.trim()
  if (!base || !relative || isAbsoluteFsPath(relative) || isBlockedMediaUrl(relative)) {
    return null
  }
  const segments = relative.split(/[\\/]+/).filter(Boolean)
  if (segments.length === 0 || segments.some((segment) => segment === '..' || segment === '.')) {
    return null
  }
  const sep = base.includes('\\') ? '\\' : '/'
  return `${base.replace(/[\\/]+$/, '')}${sep}${segments.join(sep)}`
}

export function planArtifactMediaSource(
  artifact: Pick<TypedArtifact, 'path' | 'name' | 'mime' | 'relativePath'>,
  baseDir: string
): MediaSourcePlan {
  const path = artifact.path?.trim() ?? ''
  const named = artifact.relativePath?.trim() || ''
  const relative = named || (path && !isAbsoluteFsPath(path) ? path : '')
  if (isBlockedMediaUrl(path) || isBlockedMediaUrl(relative)) {
    return { kind: 'unavailable' }
  }
  if (path && isDirectMediaUrl(path)) {
    return { kind: 'direct', src: path }
  }
  if (relative && isDirectMediaUrl(relative)) {
    return { kind: 'direct', src: relative }
  }
  if (path && isAbsoluteFsPath(path) && filePreviewForPath(path)) {
    return { kind: 'grant', filePath: path }
  }
  if (relative && isAbsoluteFsPath(relative) && filePreviewForPath(relative)) {
    return { kind: 'grant', filePath: relative }
  }
  if (!filePreviewForPath(relative || artifact.name) && !mimeIsMedia(artifact.mime)) {
    return { kind: 'unavailable' }
  }
  const joined = joinContainedPath(baseDir, relative || artifact.name)
  if (joined && filePreviewForPath(joined)) {
    return { kind: 'grant', filePath: joined }
  }
  return { kind: 'unavailable' }
}

function mimeIsMedia(mime: string | null | undefined): boolean {
  const value = mime?.toLowerCase() ?? ''
  return value.startsWith('image/') || value.startsWith('audio/') || value.startsWith('video/')
}

export function mediaPlanKey(plan: MediaSourcePlan): string {
  if (plan.kind === 'direct') {
    return `direct:${plan.src}`
  }
  if (plan.kind === 'grant') {
    return `grant:${plan.filePath}`
  }
  return 'unavailable'
}

export function resolvePreviewDirectory(args: {
  live: boolean
  targetDir?: string | null
  sandboxDir?: string | null
  repoPath?: string | null
}): string {
  return resolvePreviewPlacement(args).directory
}

const UNPERSISTED_STATUSES = new Set(['Running', 'WaitingApproval', 'Error', 'Paused'])
const PRE_RELEASE_PHASES = new Set(['RUNNING', 'WAITING_GATE'])

export function resolvePreviewPlacement(args: {
  status?: string | null
  phase?: string | null
  live?: boolean
  targetDir?: string | null
  sandboxDir?: string | null
  repoPath?: string | null
  promoted?: boolean
}): { directory: string; unpersisted: boolean } {
  const target = args.targetDir?.trim() ?? ''
  const sandbox = args.sandboxDir?.trim() ?? ''
  const repo = args.repoPath?.trim() ?? ''
  const settled = target || repo || sandbox
  const distinctSandbox = Boolean(sandbox) && sandbox !== target && sandbox !== repo
  const phase = args.phase?.trim() ?? ''
  // Gate write-back has not happened: the file is still in the sandbox, including after the producer node is Done.
  const beforeWriteBack =
    PRE_RELEASE_PHASES.has(phase) || (!phase && UNPERSISTED_STATUSES.has(args.status ?? ''))
  if (!args.promoted && distinctSandbox && beforeWriteBack) {
    return { directory: sandbox, unpersisted: true }
  }
  return { directory: settled, unpersisted: false }
}

export function resolveMediaDirectory(args: {
  live: boolean
  displayDir: string
  sandboxDir?: string | null
}): string {
  const sandbox = args.sandboxDir?.trim() ?? ''
  if (args.live && sandbox && sandbox !== args.displayDir) {
    return sandbox
  }
  return args.displayDir
}

export function previewScrollTarget(args: {
  live: boolean
  historyReplay: boolean
  stickToBottom: boolean
}): PreviewScrollTarget {
  if (!args.live || args.historyReplay) {
    return 'top'
  }
  return args.stickToBottom ? 'bottom' : 'keep'
}

export function hasTangiblePreview(
  artifacts: readonly TypedArtifact[],
  diffContent: string
): boolean {
  if (countDiffLines(diffContent) > 0) {
    return true
  }
  return artifacts.some((item) => {
    if (
      item.kind === 'image' ||
      item.kind === 'audio' ||
      item.kind === 'video' ||
      item.kind === 'file'
    ) {
      return true
    }
    if (item.kind === 'structured') {
      return Boolean(item.path || item.relativePath)
    }
    if (item.kind === 'code_diff') {
      return (item.files?.length ?? 0) > 0 || Number(item.metadata.fileCount ?? 0) > 0
    }
    return false
  })
}

export function groupPreviewAssets(artifacts: readonly TypedArtifact[]): PreviewAssetGroups {
  const images: TypedArtifact[] = []
  const videos: TypedArtifact[] = []
  const audios: TypedArtifact[] = []
  const files: TypedArtifact[] = []
  for (const item of artifacts) {
    if (item.kind === 'image') {
      images.push(item)
    } else if (item.kind === 'video') {
      videos.push(item)
    } else if (item.kind === 'audio') {
      audios.push(item)
    } else if (
      item.kind === 'file' ||
      item.kind === 'structured' ||
      (item.kind === 'text' && item.path)
    ) {
      files.push(item)
    }
  }
  return { images, videos, audios, files }
}

const HANDOFF_KINDS: readonly TypedArtifactKind[] = [
  'image',
  'video',
  'audio',
  'code_diff',
  'structured',
  'file',
  'text'
]

export function handoffFileLines(
  artifacts: readonly TypedArtifact[]
): { id: string; label: string }[] {
  const lines: { id: string; label: string }[] = []
  for (const kind of HANDOFF_KINDS) {
    for (const item of artifacts) {
      if (item.kind !== kind) {
        continue
      }
      if (kind === 'code_diff') {
        const files = item.files ?? []
        if (files.length === 0) {
          lines.push({ id: item.id, label: item.name })
        } else {
          for (const file of files) {
            lines.push({ id: `${item.id}:${file}`, label: file })
          }
        }
        continue
      }
      if (kind === 'text' && !item.path && !item.relativePath) {
        continue
      }
      lines.push({ id: item.id, label: item.relativePath || item.name })
    }
  }
  return lines
}

export function statusLetter(status: DiffFileStatus): 'A' | 'M' | 'D' | 'R' {
  if (status === 'added') {
    return 'A'
  }
  if (status === 'deleted') {
    return 'D'
  }
  if (status === 'renamed') {
    return 'R'
  }
  return 'M'
}

function pathTier(path: string): number {
  const ext = extensionOfPath(path)
  if (CORE_EXT.has(ext)) {
    return 0
  }
  if (LOW_EXT.has(ext)) {
    return 2
  }
  return 1
}

export function sortDiffFiles(files: readonly ParsedDiffFile[]): ParsedDiffFile[] {
  return [...files].sort((a, b) => {
    const tier = pathTier(a.displayPath) - pathTier(b.displayPath)
    if (tier !== 0) {
      return tier
    }
    const volume = b.addedCount + b.deletedCount - (a.addedCount + a.deletedCount)
    if (volume !== 0) {
      return volume
    }
    return a.displayPath.localeCompare(b.displayPath)
  })
}

export function visibleDiffFileCount(total: number, expandedRest: boolean): number {
  if (total <= NARROW_DIFF_FOLD_AFTER) {
    return total
  }
  return expandedRest ? total : NARROW_DIFF_PREVIEW_COUNT
}

export function hiddenDiffFileCount(total: number, expandedRest: boolean): number {
  return Math.max(0, total - visibleDiffFileCount(total, expandedRest))
}

export function imageOverflowCount(total: number): number {
  return total > NARROW_IMAGE_CAP ? total - NARROW_IMAGE_CAP : 0
}

export function hiddenMediaCount(total: number, cap: number, expanded: boolean): number {
  if (expanded || total <= cap) {
    return 0
  }
  return total - cap
}

export function foldUnchangedContext(
  lines: readonly ParsedDiffLine[],
  min = CONTEXT_FOLD_MIN
): FoldedDiffRow[] {
  const out: FoldedDiffRow[] = []
  let buffer: ParsedDiffLine[] = []
  let start = 0
  const flush = (): void => {
    if (buffer.length === 0) {
      return
    }
    if (buffer.length >= min) {
      out.push({ kind: 'context-fold', count: buffer.length, lines: buffer, key: `fold-${start}` })
    } else {
      buffer.forEach((line, index) => {
        out.push({ kind: 'line', line, key: `line-${start + index}` })
      })
    }
    buffer = []
  }
  lines.forEach((line, index) => {
    if (line.kind === 'context') {
      if (buffer.length === 0) {
        start = index
      }
      buffer.push(line)
      return
    }
    flush()
    out.push({ kind: 'line', line, key: `line-${index}` })
  })
  flush()
  return out
}

export function formatClock(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) {
    return '—'
  }
  const total = Math.floor(seconds)
  const minutes = Math.floor(total / 60)
  const remain = total % 60
  return `${minutes}:${remain.toString().padStart(2, '0')}`
}

export function isPreviewMediaPath(path: string): boolean {
  const kind = classifyArtifactKind({ name: path, path })
  return kind === 'image' || kind === 'audio' || kind === 'video'
}

export function reviewDiffFiles(diffContent: string): ParsedDiffFile[] {
  return sortDiffFiles(parseUnifiedDiff(diffContent)).filter(
    (file) => !isPreviewMediaPath(file.displayPath)
  )
}

export function augmentDiffWithChangedFiles(
  diffContent: string,
  changedFiles: readonly { path: string; status?: string; isBinary?: boolean }[] | undefined
): string {
  const present = new Set(
    parseUnifiedDiff(diffContent).map((file) => file.displayPath.replace(/\\/g, '/'))
  )
  const extra: string[] = []
  for (const file of changedFiles ?? []) {
    const path = file.path.replace(/\\/g, '/')
    if (!path || present.has(path) || isPreviewMediaPath(path) || file.isBinary === false) {
      continue
    }
    if (file.status === 'D') {
      extra.push(`Binary files a/${path} and /dev/null differ`)
    } else {
      extra.push(`Binary files /dev/null and b/${path} differ`)
    }
    present.add(path)
  }
  if (extra.length === 0) {
    return diffContent
  }
  return [diffContent.trimEnd(), ...extra].filter(Boolean).join('\n')
}

export function hasVisibleAssetPreview(
  artifacts: readonly TypedArtifact[],
  diffContent: string
): boolean {
  const groups = groupPreviewAssets(artifacts)
  if (
    groups.images.length > 0 ||
    groups.videos.length > 0 ||
    groups.audios.length > 0 ||
    groups.files.length > 0
  ) {
    return true
  }
  return reviewDiffFiles(diffContent).length > 0
}

export function diffFileLines(file: ParsedDiffFile): ParsedDiffLine[] {
  const lines: ParsedDiffLine[] = []
  for (const hunk of file.hunks) {
    lines.push({ kind: 'meta', oldLine: null, newLine: null, content: hunk.header })
    lines.push(...hunk.lines)
  }
  return lines
}
