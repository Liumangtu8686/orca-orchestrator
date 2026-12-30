import { lstat, readdir, readFile, unlink } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { isWorkspaceNoisePath, type TargetBaseEntry } from './directory-snapshot'
import type { EphemeralBaselineMap } from './ephemeral-output-collector'
import { decidePromotion, isMediaArtifactPath, nextConflictName } from './promotion-plan'
import { probeFileStream } from './sandbox-context-collector'
import { discardSandboxTree } from './sandbox-gc'
import { moveFilePreferRename } from './sandbox-placement'

const MAX_PROMOTE_FILES = 4000
const MAX_PROMOTE_FILE_BYTES = 512 * 1024 * 1024
const MAX_PROMOTE_TOTAL_BYTES = 2 * 1024 * 1024 * 1024

export type WorkspacePromotion = {
  copied: string[]
  conflicts: string[]
  renames: { from: string; to: string }[]
  retainSandbox: boolean
}

type PromoteBudget = {
  files: number
  bytes: number
}

type FileDigest = {
  sha256: string
  sizeBytes: number
  mtimeMs: number
}

export async function readEphemeralBaseline(metaDir: string): Promise<EphemeralBaselineMap> {
  try {
    const raw = await readFile(join(metaDir, 'ephemeral_baseline.json'), 'utf8')
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as EphemeralBaselineMap)
      : {}
  } catch {
    return {}
  }
}

type RunSandboxNode = {
  nodeId: string
  policy: 'ephemeral_dir' | 'isolated_worktree'
  sandboxDir: string
  baseline: EphemeralBaselineMap
  targetBase: Record<string, TargetBaseEntry>
}

export type SandboxPromotionPart = {
  nodeId: string
  policy: 'ephemeral_dir' | 'isolated_worktree'
  sandboxDir: string
  renames: { from: string; to: string }[]
  retainSandbox: boolean
}

export async function promoteRunSandboxes(args: {
  nodes: readonly RunSandboxNode[]
  targetDir: string
  runGit: (sandboxDir: string, gitArgs: string[]) => Promise<string>
}): Promise<{ copied: string[]; conflicts: string[]; parts: SandboxPromotionPart[] }> {
  const copied: string[] = []
  const conflicts: string[] = []
  const parts: SandboxPromotionPart[] = []
  const budget: PromoteBudget = { files: 0, bytes: 0 }
  for (const node of args.nodes) {
    if (resolve(node.sandboxDir) === resolve(args.targetDir)) {
      continue
    }
    try {
      const part =
        node.policy === 'ephemeral_dir'
          ? await promoteEphemeralWorkspace({
              ephemeralDir: node.sandboxDir,
              baseline: node.baseline,
              targetDir: args.targetDir,
              targetBase: node.targetBase,
              budget
            })
          : await promoteGitWorktree({
              worktreePath: node.sandboxDir,
              targetDir: args.targetDir,
              budget,
              runGit: (gitArgs) => args.runGit(node.sandboxDir, gitArgs)
            })
      copied.push(...part.copied)
      conflicts.push(...part.conflicts)
      parts.push({
        nodeId: node.nodeId,
        policy: node.policy,
        sandboxDir: node.sandboxDir,
        renames: part.renames,
        retainSandbox: part.retainSandbox
      })
    } catch (error) {
      conflicts.push(`回写失败：${node.nodeId} ${errorText(error)}`)
      parts.push({
        nodeId: node.nodeId,
        policy: node.policy,
        sandboxDir: node.sandboxDir,
        renames: [],
        retainSandbox: true
      })
    }
  }
  return { copied, conflicts, parts }
}

export async function promoteEphemeralWorkspace(args: {
  ephemeralDir: string
  baseline: EphemeralBaselineMap
  targetDir: string
  targetBase?: Record<string, TargetBaseEntry>
  budget?: PromoteBudget
}): Promise<WorkspacePromotion> {
  const copied: string[] = []
  const conflicts: string[] = []
  const renames: { from: string; to: string }[] = []
  const budget = args.budget ?? { files: 0, bytes: 0 }
  const current = await readTree(args.ephemeralDir)
  const names = new Set<string>([
    ...Object.keys(args.baseline),
    ...Object.keys(args.targetBase ?? {}),
    ...current.keys()
  ])
  const taken = new Set<string>(names)
  for (const rel of names) {
    if (isSkippedRel(rel)) {
      continue
    }
    if (!isSafeRel(rel)) {
      conflicts.push(`跳过不安全路径 ${rel}`)
      continue
    }
    const next = current.get(rel) ?? null
    const base = args.baseline[rel]
    const target = targetPath(args.targetDir, rel)
    if (!target) {
      conflicts.push(`跳过不安全路径 ${rel}`)
      continue
    }
    const targetDigest = await probeIfFile(target)
    const baseEntry = args.targetBase?.[rel]
    let baseSha = baseEntry?.sha256 ?? base?.sha256 ?? null
    if (
      !baseSha &&
      baseEntry &&
      targetDigest &&
      baseEntry.sizeBytes === targetDigest.sizeBytes &&
      Math.abs(baseEntry.mtimeMs - targetDigest.mtimeMs) < 1
    ) {
      baseSha = targetDigest.sha256
    }
    const action = decidePromotion({
      nextSha: next?.sha256 ?? null,
      baseSha,
      targetSha: targetDigest?.sha256 ?? null,
      media: isMediaArtifactPath(rel)
    })
    const placed = await applyPromotionAction({
      action,
      rel,
      source: next?.fullPath ?? null,
      sizeBytes: next?.sizeBytes ?? 0,
      target,
      targetDir: args.targetDir,
      sandboxDir: args.ephemeralDir,
      budget,
      copied,
      conflicts,
      renames,
      taken
    })
    if (placed) {
      taken.add(placed)
    }
  }
  return { copied, conflicts, renames, retainSandbox: conflicts.length > 0 }
}

export async function finishEphemeralPromotion(
  args: Parameters<typeof promoteEphemeralWorkspace>[0]
): Promise<WorkspacePromotion> {
  const result = await promoteEphemeralWorkspace(args)
  if (!result.retainSandbox && resolve(args.ephemeralDir) !== resolve(args.targetDir)) {
    await discardSandboxTree(args.ephemeralDir)
  }
  return result
}

async function promoteGitWorktree(args: {
  worktreePath: string
  targetDir: string
  budget: PromoteBudget
  runGit: (gitArgs: string[]) => Promise<string>
}): Promise<WorkspacePromotion> {
  const copied: string[] = []
  const conflicts: string[] = []
  const renames: { from: string; to: string }[] = []
  const porcelain = await args.runGit(['status', '--porcelain', '-uall'])
  const entries = parsePorcelain(porcelain)
  const taken = new Set(entries.map((entry) => entry.path))
  for (const entry of entries) {
    if (isSkippedRel(entry.path)) {
      continue
    }
    if (!isSafeRel(entry.path)) {
      conflicts.push(`跳过不安全路径 ${entry.path}`)
      continue
    }
    const source = join(args.worktreePath, ...entry.path.split('/'))
    const sourceStat = await lstat(source).catch(() => null)
    const sourceFile = Boolean(sourceStat?.isFile() && !sourceStat.isSymbolicLink())
    const next = sourceFile ? await probeFileStream(source).catch(() => null) : null
    const target = targetPath(args.targetDir, entry.path)
    if (!target) {
      conflicts.push(`跳过不安全路径 ${entry.path}`)
      continue
    }
    const targetDigest = await probeIfFile(target)
    const baseSha = await gitBlob(args.runGit, ['rev-parse', '--verify', `HEAD:${entry.path}`])
    const action = decidePromotion({
      nextSha: next ? await gitBlob(args.runGit, ['hash-object', '--', source]) : null,
      baseSha,
      targetSha: targetDigest ? await gitBlob(args.runGit, ['hash-object', '--', target]) : null,
      media: isMediaArtifactPath(entry.path)
    })
    const placed = await applyPromotionAction({
      action,
      rel: entry.path,
      source: next ? source : null,
      sizeBytes: next?.sizeBytes ?? 0,
      target,
      targetDir: args.targetDir,
      sandboxDir: args.worktreePath,
      budget: args.budget,
      copied,
      conflicts,
      renames,
      taken
    })
    if (placed) {
      taken.add(placed)
    }
  }
  return { copied, conflicts, renames, retainSandbox: conflicts.length > 0 }
}

async function applyPromotionAction(args: {
  action: 'copy' | 'delete' | 'skip' | 'conflict' | 'rename'
  rel: string
  source: string | null
  sizeBytes: number
  target: string
  targetDir: string
  sandboxDir: string
  budget: PromoteBudget
  copied: string[]
  conflicts: string[]
  renames: { from: string; to: string }[]
  taken: Set<string>
}): Promise<string | null> {
  if (args.action === 'skip') {
    return null
  }
  if (args.action === 'conflict') {
    args.conflicts.push(
      `未覆盖 ${args.rel}：运行期间目标文件已被外部修改。沙箱备份：${args.sandboxDir}`
    )
    return null
  }
  if (args.action === 'delete') {
    await unlink(args.target).catch((error) => {
      args.conflicts.push(`未删除 ${args.rel}：${errorText(error)}`)
    })
    return null
  }
  if (!args.source) {
    return null
  }
  if (
    args.budget.files >= MAX_PROMOTE_FILES ||
    args.sizeBytes > MAX_PROMOTE_FILE_BYTES ||
    args.budget.bytes + args.sizeBytes > MAX_PROMOTE_TOTAL_BYTES
  ) {
    args.conflicts.push(`还有文件未回写：${args.rel}（超过回写上限）`)
    return null
  }
  let rel = args.rel
  let target: string | null = args.target
  if (args.action === 'rename') {
    rel = nextConflictName(args.rel, args.taken)
    target = targetPath(args.targetDir, rel)
    while (target && (await probeIfFile(target))) {
      args.taken.add(rel)
      rel = nextConflictName(args.rel, args.taken)
      target = targetPath(args.targetDir, rel)
    }
  }
  if (!target) {
    args.conflicts.push(`跳过不安全路径 ${rel}`)
    return null
  }
  try {
    await moveFilePreferRename(args.source, target)
  } catch (error) {
    args.conflicts.push(`未覆盖 ${args.rel}：${errorText(error)}`)
    return null
  }
  args.budget.files += 1
  args.budget.bytes += args.sizeBytes
  args.copied.push(rel)
  args.taken.add(rel)
  if (rel !== args.rel) {
    args.renames.push({ from: args.rel, to: rel })
  }
  return rel
}

async function readTree(rootDir: string): Promise<Map<string, { fullPath: string } & FileDigest>> {
  const out = new Map<string, { fullPath: string } & FileDigest>()
  await walkFiles(rootDir, rootDir, out)
  return out
}

async function walkFiles(
  rootDir: string,
  curDir: string,
  out: Map<string, { fullPath: string } & FileDigest>
): Promise<void> {
  const entries = await readdir(curDir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (out.size >= MAX_PROMOTE_FILES || isWorkspaceNoisePath(entry.name)) {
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
    const probed = await probeFileStream(fullPath).catch(() => null)
    if (!probed) {
      continue
    }
    out.set(relative(rootDir, fullPath).replace(/\\/g, '/'), {
      fullPath,
      sha256: probed.sha256,
      sizeBytes: probed.sizeBytes,
      mtimeMs: st.mtimeMs
    })
  }
}

function parsePorcelain(text: string): { code: string; path: string }[] {
  const entries: { code: string; path: string }[] = []
  for (const line of text.split(/\r?\n/)) {
    if (line.length < 4) {
      continue
    }
    let path = line.slice(3).trim()
    if (path.startsWith('"') && path.endsWith('"')) {
      path = path.slice(1, -1)
    }
    const renamed = path.split(' -> ')
    const nextPath = renamed.at(-1) ?? path
    entries.push({ code: line.slice(0, 2), path: nextPath.replace(/\\/g, '/') })
    if (renamed.length > 1) {
      entries.push({ code: 'D ', path: renamed[0].replace(/\\/g, '/') })
    }
  }
  return entries
}

async function gitBlob(
  runGit: (gitArgs: string[]) => Promise<string>,
  gitArgs: string[]
): Promise<string | null> {
  try {
    const out = (await runGit(gitArgs)).trim()
    return out || null
  } catch {
    return null
  }
}

async function probeIfFile(filePath: string): Promise<FileDigest | null> {
  const st = await lstat(filePath).catch(() => null)
  if (!st?.isFile() || st.isSymbolicLink()) {
    return null
  }
  const probed = await probeFileStream(filePath).catch(() => null)
  return probed ? { sha256: probed.sha256, sizeBytes: probed.sizeBytes, mtimeMs: st.mtimeMs } : null
}

function isSafeRel(rel: string): boolean {
  if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) {
    return false
  }
  return rel.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
}

function isSkippedRel(rel: string): boolean {
  return isWorkspaceNoisePath(rel)
}

function targetPath(targetDir: string, rel: string): string | null {
  if (!isSafeRel(rel)) {
    return null
  }
  const target = join(targetDir, ...rel.split('/'))
  const base = resolve(targetDir)
  const next = resolve(target)
  const prefix = base.endsWith(sep) ? base : `${base}${sep}`
  const inside =
    process.platform === 'win32'
      ? next.toLowerCase().startsWith(prefix.toLowerCase())
      : next.startsWith(prefix)
  return inside ? target : null
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.slice(0, 300)
}
