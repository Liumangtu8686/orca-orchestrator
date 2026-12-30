import { copyFile, lstat, mkdir, readdir, readFile, unlink } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { BlueprintOutputPromotion } from '../../../../shared/workflow/workflow-phase6a-types'
import type {
  WorkflowEventRecord,
  WorkflowRunRecord
} from '../../../../shared/workflow/workflow-types'
import { saveBlueprintState } from '../blueprint/blueprint-scheduler'
import type { WorkflowEngine } from '../engine/workflow-engine'
import type { EphemeralBaselineMap } from './ephemeral-output-collector'
import { probeFileStream } from './sandbox-context-collector'

const SKIP_DIRS = new Set(['.git', 'node_modules'])
const MAX_PROMOTE_FILES = 4000
const MAX_PROMOTE_FILE_BYTES = 512 * 1024 * 1024
const MAX_PROMOTE_TOTAL_BYTES = 2 * 1024 * 1024 * 1024
const MAX_STORED_PATHS = 50

export type WorkspacePromotion = {
  copied: string[]
  conflicts: string[]
}

type PromoteBudget = {
  files: number
  bytes: number
}

type FileDigest = {
  sha256: string
  sizeBytes: number
}

// Each sandbox is seeded from the original folder, so only that sandbox's own delta may be copied back.
export async function promoteCompletedBlueprintOutputs(
  engine: WorkflowEngine,
  runId: string
): Promise<void> {
  const preview = engine.db.getRun(runId)
  if (!preview?.blueprintState || preview.state !== 'Completed') {
    return
  }
  const targetDir = preview.repoPath?.trim()
  if (!targetDir || preview.blueprintState.outputPromotion) {
    return
  }
  const receipt = await buildPromotionReceipt(engine, preview, targetDir)
  const events: WorkflowEventRecord[] = []
  await engine.withRunLock(runId, () => {
    engine.db.transaction(() => {
      const fresh = engine.db.getRun(runId)
      if (
        !fresh?.blueprintState ||
        fresh.state !== 'Completed' ||
        fresh.blueprintState.outputPromotion
      ) {
        return
      }
      saveBlueprintState(
        engine,
        runId,
        { ...fresh.blueprintState, outputPromotion: receipt },
        new Date().toISOString(),
        events
      )
    })
  })
  engine.broadcastEvents(events)
}

export async function promoteEphemeralWorkspace(args: {
  ephemeralDir: string
  baseline: EphemeralBaselineMap
  targetDir: string
  budget?: PromoteBudget
}): Promise<WorkspacePromotion> {
  const copied: string[] = []
  const conflicts: string[] = []
  const budget = args.budget ?? { files: 0, bytes: 0 }
  const current = await readTree(args.ephemeralDir)
  const names = new Set<string>([...Object.keys(args.baseline), ...current.keys()])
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
    await applyPromotionAction({
      action: promotionAction({
        nextSha: next?.sha256 ?? null,
        baseSha: base?.sha256 ?? null,
        targetSha: targetDigest?.sha256 ?? null
      }),
      rel,
      source: next?.fullPath ?? null,
      sizeBytes: next?.sizeBytes ?? 0,
      target,
      budget,
      copied,
      conflicts
    })
  }
  return { copied, conflicts }
}

async function buildPromotionReceipt(
  engine: WorkflowEngine,
  run: WorkflowRunRecord,
  targetDir: string
): Promise<BlueprintOutputPromotion> {
  try {
    const st = await lstat(targetDir)
    if (!st.isDirectory()) {
      return {
        targetDir,
        copied: [],
        copiedCount: 0,
        conflicts: ['回写失败：选中的路径不是文件夹']
      }
    }
  } catch (error) {
    return { targetDir, copied: [], copiedCount: 0, conflicts: [`回写失败：${errorText(error)}`] }
  }
  const copied: string[] = []
  const conflicts: string[] = []
  const budget: PromoteBudget = { files: 0, bytes: 0 }
  const nodes = new Map(engine.db.listNodes(run.runId).map((node) => [node.nodeId, node]))
  for (const spec of run.spec.nodes) {
    if (spec.workspacePolicy !== 'ephemeral_dir' && spec.workspacePolicy !== 'isolated_worktree') {
      continue
    }
    const node = nodes.get(spec.nodeId)
    const sandboxDir = node?.worktreePath
    if (!node || !sandboxDir || resolve(sandboxDir) === resolve(targetDir)) {
      continue
    }
    try {
      const part =
        spec.workspacePolicy === 'ephemeral_dir'
          ? await promoteEphemeralWorkspace({
              ephemeralDir: sandboxDir,
              baseline: await readBaseline(engine, run.runId, node.nodeId, node.attemptSeq),
              targetDir,
              budget
            })
          : await promoteGitWorktree({
              worktreePath: sandboxDir,
              targetDir,
              budget,
              runGit: (gitArgs) => engine.sandbox.runGitInRepo(sandboxDir, gitArgs)
            })
      copied.push(...part.copied)
      conflicts.push(...part.conflicts)
    } catch (error) {
      conflicts.push(`回写失败：${spec.nodeId} ${errorText(error)}`)
    }
  }
  return {
    targetDir,
    copied: copied.slice(0, MAX_STORED_PATHS),
    copiedCount: copied.length,
    conflicts: conflicts.slice(0, MAX_STORED_PATHS)
  }
}

async function promoteGitWorktree(args: {
  worktreePath: string
  targetDir: string
  budget: PromoteBudget
  runGit: (gitArgs: string[]) => Promise<string>
}): Promise<WorkspacePromotion> {
  const copied: string[] = []
  const conflicts: string[] = []
  const porcelain = await args.runGit(['status', '--porcelain', '-uall'])
  for (const entry of parsePorcelain(porcelain)) {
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
    const action = promotionAction({
      nextSha: next ? await gitBlob(args.runGit, ['hash-object', '--', source]) : null,
      baseSha: await gitBlob(args.runGit, ['rev-parse', '--verify', `HEAD:${entry.path}`]),
      targetSha: targetDigest ? await gitBlob(args.runGit, ['hash-object', '--', target]) : null
    })
    await applyPromotionAction({
      action,
      rel: entry.path,
      source: next ? source : null,
      sizeBytes: next?.sizeBytes ?? 0,
      target,
      budget: args.budget,
      copied,
      conflicts
    })
  }
  return { copied, conflicts }
}

function promotionAction(args: {
  nextSha: string | null
  baseSha: string | null
  targetSha: string | null
}): 'copy' | 'delete' | 'skip' | 'conflict' {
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
    return 'conflict'
  }
  if (!args.baseSha || !args.targetSha) {
    return 'skip'
  }
  return args.targetSha === args.baseSha ? 'delete' : 'conflict'
}

async function applyPromotionAction(args: {
  action: 'copy' | 'delete' | 'skip' | 'conflict'
  rel: string
  source: string | null
  sizeBytes: number
  target: string
  budget: PromoteBudget
  copied: string[]
  conflicts: string[]
}): Promise<void> {
  if (args.action === 'skip') {
    return
  }
  if (args.action === 'conflict') {
    args.conflicts.push(`未覆盖 ${args.rel}：目标目录里已有不同内容`)
    return
  }
  if (args.action === 'delete') {
    await unlink(args.target).catch((error) => {
      args.conflicts.push(`未删除 ${args.rel}：${errorText(error)}`)
    })
    return
  }
  if (!args.source) {
    return
  }
  if (
    args.budget.files >= MAX_PROMOTE_FILES ||
    args.sizeBytes > MAX_PROMOTE_FILE_BYTES ||
    args.budget.bytes + args.sizeBytes > MAX_PROMOTE_TOTAL_BYTES
  ) {
    args.conflicts.push(`还有文件未回写：${args.rel}（超过回写上限）`)
    return
  }
  try {
    await mkdir(dirname(args.target), { recursive: true })
    await copyFile(args.source, args.target)
  } catch (error) {
    args.conflicts.push(`未覆盖 ${args.rel}：${errorText(error)}`)
    return
  }
  args.budget.files += 1
  args.budget.bytes += args.sizeBytes
  args.copied.push(args.rel)
}

async function readBaseline(
  engine: WorkflowEngine,
  runId: string,
  nodeId: string,
  attemptSeq: number
): Promise<EphemeralBaselineMap> {
  try {
    const raw = await readFile(
      join(engine.sandbox.getNodeMetaDir(runId, nodeId, attemptSeq), 'ephemeral_baseline.json'),
      'utf8'
    )
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as EphemeralBaselineMap)
      : {}
  } catch {
    return {}
  }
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
    if (out.size >= MAX_PROMOTE_FILES || SKIP_DIRS.has(entry.name)) {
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
    out.set(relative(rootDir, fullPath).replace(/\\/g, '/'), { fullPath, ...probed })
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
  return probed ? { sha256: probed.sha256, sizeBytes: probed.sizeBytes } : null
}

function isSafeRel(rel: string): boolean {
  if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) {
    return false
  }
  return rel.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
}

function isSkippedRel(rel: string): boolean {
  return rel.split('/').some((part) => SKIP_DIRS.has(part))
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
