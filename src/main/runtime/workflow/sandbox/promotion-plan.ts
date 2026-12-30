import { basename } from 'node:path'
import { classifyArtifactKind } from '../../../../shared/workflow/typed-artifacts'

export type PromotionDecision = 'copy' | 'delete' | 'skip' | 'conflict' | 'rename'

export function isMediaArtifactPath(rel: string): boolean {
  const kind = classifyArtifactKind({ name: rel, path: rel, isBinary: true })
  return kind === 'image' || kind === 'audio' || kind === 'video'
}

export function decidePromotion(args: {
  nextSha: string | null
  baseSha: string | null
  targetSha: string | null
  media: boolean
}): PromotionDecision {
  if (args.nextSha && args.baseSha && args.nextSha === args.baseSha) {
    return 'skip'
  }
  if (args.nextSha) {
    if (!args.targetSha || args.targetSha === args.nextSha) {
      return args.targetSha === args.nextSha ? 'skip' : 'copy'
    }
    if (args.baseSha && args.targetSha === args.baseSha) {
      return 'copy'
    }
    if (args.baseSha && args.targetSha !== args.baseSha && args.targetSha !== args.nextSha) {
      return args.media ? 'rename' : 'conflict'
    }
    return 'conflict'
  }
  if (!args.baseSha || !args.targetSha) {
    return 'skip'
  }
  return args.targetSha === args.baseSha ? 'delete' : 'conflict'
}

export function nextConflictName(rel: string, taken: ReadonlySet<string>): string {
  const slash = rel.lastIndexOf('/')
  const dir = slash !== -1 ? rel.slice(0, slash + 1) : ''
  const base = slash !== -1 ? rel.slice(slash + 1) : rel
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  const ext = dot > 0 ? base.slice(dot) : ''
  let index = 2
  let candidate = `${dir}${stem}_${index}${ext}`
  while (taken.has(candidate)) {
    index += 1
    candidate = `${dir}${stem}_${index}${ext}`
  }
  return candidate
}

export function retargetRelativePath(
  path: string,
  renames: readonly { from: string; to: string }[]
): string {
  const match = renames.find((item) => item.from === path)
  return match?.to ?? path
}

export function retargetNamedPath(
  item: { name: string; relativePath: string; path?: string | null },
  renames: readonly { from: string; to: string }[]
): boolean {
  const next = retargetRelativePath(item.relativePath, renames)
  if (next === item.relativePath) {
    return false
  }
  if (!item.path || item.path === item.relativePath) {
    item.path = next
  }
  item.relativePath = next
  item.name = basename(next)
  return true
}
