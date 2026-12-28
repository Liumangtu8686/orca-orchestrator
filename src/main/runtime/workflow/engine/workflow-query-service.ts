import type { WorkflowRunScope } from '#shared/workflow/workflow-phase6a-types'
import { open, stat } from 'node:fs/promises'
import { cleanStructuredStreamText } from '../../../../shared/workflow/workflow-output-sanitizer'
import type {
  WorkflowMode,
  WorkflowRunRecord,
  WorkflowRunSnapshot,
  NodeRuntimeRecord,
  WorkflowNodeDetailResult,
  WorkflowRunListItem,
  WorkflowRunListResult,
  WorkflowRunState
} from '../../../../shared/workflow/workflow-types'
import type { WorkflowDb } from '../db/workflow-db'

const DEFAULT_LIST_LIMIT = 50
const MAX_LIST_LIMIT = 200
const DEFAULT_DIFF_LIMIT_BYTES = 65_536
const MAX_DIFF_LIMIT_BYTES = 262_144
const DEFAULT_ARTIFACT_PREVIEW_BYTES = 32_768
const MAX_ARTIFACT_PREVIEW_BYTES = 131_072
const DEFAULT_LOG_LIMIT = 100
const MAX_LOG_LIMIT = 500

export type ListRunsParams = {
  scope?: WorkflowRunScope
  blueprintId?: string
  search?: string
  limit?: number
  offset?: number
  mode?: WorkflowMode
  state?: WorkflowRunState
}

export type ReadNodeDetailParams = {
  runId: string
  nodeId: string
  diffOffsetBytes?: number
  diffLimitBytes?: number
  artifactName?: string
  artifactMaxBytes?: number
  logOffset?: number
  logLimit?: number
  chatTurnOffset?: number
  chatTurnLimit?: number
}

function clampInt(val: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    return fallback
  }
  return Math.max(min, Math.min(max, Math.floor(val)))
}

function runSummaryPreview(
  db: WorkflowDb,
  run: WorkflowRunRecord,
  nodes: NodeRuntimeRecord[]
): string {
  return (
    run.blueprintState?.attempts.at(-1)?.summary.slice(0, 300) ??
    cleanStructuredStreamText(
      nodes
        .map((node) =>
          node.currentManifestId
            ? (db.getManifest(node.currentManifestId)?.summary ?? '')
            : (db.listChatTurns(run.runId, node.nodeId, 1).at(-1)?.assistantSummary ?? '')
        )
        .find(Boolean) ?? ''
    ).slice(0, 300)
  )
}

/** Lists historical and active runs with summary counters, attention pins, and pagination. */
export function listRunsSummary(
  db: WorkflowDb,
  params: ListRunsParams = {}
): WorkflowRunListResult {
  const limit = clampInt(params.limit, DEFAULT_LIST_LIMIT, 1, MAX_LIST_LIMIT)
  const offset = clampInt(params.offset, 0, 0, 100_000)

  const allRuns = db.listRuns().filter((r) => {
    if (params.scope === 'solo_chat' && r.blueprintId) {
      return false
    }
    if (params.scope === 'blueprint' && !r.blueprintId) {
      return false
    }
    if (params.blueprintId && r.blueprintId !== params.blueprintId) {
      return false
    }
    if (
      params.search &&
      !r.title.toLocaleLowerCase().includes(params.search.trim().toLocaleLowerCase())
    ) {
      return false
    }
    if (params.mode && r.mode !== params.mode) {
      return false
    }
    if (params.state && r.state !== params.state) {
      return false
    }
    return true
  })

  const items: WorkflowRunListItem[] = allRuns.map((run) => {
    const nodes = db.listNodes(run.runId)
    let doneNodeCount = 0
    let runningNodeCount = 0
    let errorNodeCount = 0
    let waitingApprovalCount = 0
    let pausedNodeCount = 0
    for (const n of nodes) {
      if (n.status === 'Done' || n.status === 'Skipped') {
        doneNodeCount += 1
      } else if (n.status === 'Running') {
        runningNodeCount += 1
      } else if (n.status === 'Error') {
        errorNodeCount += 1
      } else if (n.status === 'WaitingApproval') {
        waitingApprovalCount += 1
      } else if (n.status === 'Paused') {
        pausedNodeCount += 1
      }
    }
    const waitingUserReply = run.state === 'WaitingUserReply'
    const hasError = errorNodeCount > 0 || run.state === 'Failed' || run.state === 'Blocked'
    const needsAttention =
      waitingUserReply || waitingApprovalCount > 0 || errorNodeCount > 0 || pausedNodeCount > 0
    return {
      runId: run.runId,
      blueprintId: run.blueprintId ?? null,
      pinned: run.pinned ?? false,
      primaryCliId:
        run.spec.autonomousConfig?.cliId ??
        run.spec.nodes.find((n) => n.cliId !== 'shell')?.cliId ??
        run.spec.nodes[0]?.cliId ??
        null,
      primaryModel:
        run.spec.autonomousConfig?.model ??
        run.spec.nodes.find((n) => n.cliId !== 'shell')?.model ??
        null,
      primaryEffort:
        run.spec.autonomousConfig?.effort ??
        run.spec.nodes.find((n) => n.cliId !== 'shell')?.effort ??
        null,
      waitingGateCount: waitingApprovalCount,
      summaryPreview: runSummaryPreview(db, run, nodes),
      sessionId: run.sessionId,
      threadId: run.threadId,
      roundIndex: run.roundIndex,
      title: run.title,
      mode: run.mode,
      orchestrationMode: run.spec.orchestrationMode ?? 'plan',
      repoPath: run.repoPath,
      state: run.state,
      nodeCount: nodes.length,
      doneNodeCount,
      runningNodeCount,
      errorNodeCount,
      waitingApprovalCount,
      pausedNodeCount,
      waitingUserReply,
      needsAttention,
      hasError,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt
    }
  })

  // Pin attention-needed sessions first, then sort by most recently updated.
  items.sort((a, b) => {
    if (a.pinned !== b.pinned) {
      return a.pinned ? -1 : 1
    }
    if (a.needsAttention !== b.needsAttention) {
      return a.needsAttention ? -1 : 1
    }
    return b.updatedAt.localeCompare(a.updatedAt)
  })

  return {
    runs: items.slice(offset, offset + limit),
    total: items.length,
    limit,
    offset
  }
}

async function readFileSlice(
  filePath: string,
  offsetBytes: number,
  limitBytes: number
): Promise<{ totalBytes: number; content: string; hasMore: boolean }> {
  const st = await stat(filePath)
  const totalBytes = st.size
  if (offsetBytes >= totalBytes || limitBytes <= 0) {
    return { totalBytes, content: '', hasMore: false }
  }
  const toRead = Math.min(limitBytes, totalBytes - offsetBytes)
  const fh = await open(filePath, 'r')
  try {
    const buf = Buffer.allocUnsafe(toRead)
    const { bytesRead } = await fh.read(buf, 0, toRead, offsetBytes)
    return {
      totalBytes,
      content: buf.subarray(0, bytesRead).toString('utf8'),
      hasMore: offsetBytes + bytesRead < totalBytes
    }
  } finally {
    await fh.close()
  }
}

async function readArtifactPreviews(
  manifest: WorkflowNodeDetailResult['manifest'],
  params: ReadNodeDetailParams
): Promise<WorkflowNodeDetailResult['artifactPreviews']> {
  const artifactMaxBytes = clampInt(
    params.artifactMaxBytes,
    DEFAULT_ARTIFACT_PREVIEW_BYTES,
    1024,
    MAX_ARTIFACT_PREVIEW_BYTES
  )
  const targetArtifacts = manifest
    ? params.artifactName
      ? manifest.artifacts.filter((a) => a.name === params.artifactName)
      : manifest.artifacts
    : []

  const artifactPreviews: WorkflowNodeDetailResult['artifactPreviews'] = []
  for (const art of targetArtifacts) {
    if (art.isBinary) {
      artifactPreviews.push({
        name: art.name,
        relativePath: art.relativePath,
        sizeBytes: art.sizeBytes,
        isBinary: true,
        previewText: null,
        truncated: false
      })
      continue
    }
    try {
      const slice = await readFileSlice(art.snapshotPath, 0, artifactMaxBytes)
      artifactPreviews.push({
        name: art.name,
        relativePath: art.relativePath,
        sizeBytes: art.sizeBytes,
        isBinary: false,
        previewText: slice.content,
        truncated: slice.hasMore
      })
    } catch {
      artifactPreviews.push({
        name: art.name,
        relativePath: art.relativePath,
        sizeBytes: art.sizeBytes,
        isBinary: false,
        previewText: null,
        truncated: false
      })
    }
  }

  return artifactPreviews
}

/** On-demand paginated reader for a node's diff, artifact previews, logs, chat turns, and usage. */
export async function readNodeDetail(
  db: WorkflowDb,
  params: ReadNodeDetailParams
): Promise<WorkflowNodeDetailResult | null> {
  const node = db.getNode(params.runId, params.nodeId)
  if (!node) {
    return null
  }
  const manifestId = node.pendingApprovalManifestId ?? node.currentManifestId
  const rawManifest = manifestId ? db.getManifest(manifestId) : null
  const manifest = rawManifest
    ? { ...rawManifest, summary: cleanStructuredStreamText(rawManifest.summary) }
    : null

  const diffOffsetBytes = clampInt(params.diffOffsetBytes, 0, 0, 100_000_000)
  const diffLimitBytes = clampInt(
    params.diffLimitBytes,
    DEFAULT_DIFF_LIMIT_BYTES,
    0,
    MAX_DIFF_LIMIT_BYTES
  )

  let diff: WorkflowNodeDetailResult['diff'] = {
    available: false,
    totalBytes: 0,
    offsetBytes: diffOffsetBytes,
    limitBytes: diffLimitBytes,
    content: '',
    hasMore: false
  }
  if (manifest?.patchFilePath) {
    try {
      const slice = await readFileSlice(manifest.patchFilePath, diffOffsetBytes, diffLimitBytes)
      diff = {
        available: true,
        totalBytes: slice.totalBytes,
        offsetBytes: diffOffsetBytes,
        limitBytes: diffLimitBytes,
        content: slice.content,
        hasMore: slice.hasMore
      }
    } catch {
      // Patch file missing on disk; leave available: false
    }
  }

  const artifactPreviews = await readArtifactPreviews(manifest, params)

  const logOffset = clampInt(params.logOffset, 0, 0, 100_000)
  const logLimit = clampInt(params.logLimit, DEFAULT_LOG_LIMIT, 1, MAX_LOG_LIMIT)
  const logPage = db.listNodeLogs(params.runId, params.nodeId, logOffset, logLimit)
  const chatTurnLimit = clampInt(params.chatTurnLimit, 100, 1, 500)
  const chatTurns = db.listChatTurns(
    params.runId,
    params.nodeId,
    chatTurnLimit,
    params.chatTurnOffset
  )

  return {
    runId: params.runId,
    rejectHistory:
      db
        .getRun(params.runId)
        ?.blueprintState?.rejectHistory.filter(
          (entry) => entry.fromNodeId === params.nodeId || entry.toNodeId === params.nodeId
        ) ?? [],
    blueprintAttempts:
      db
        .getRun(params.runId)
        ?.blueprintState?.attempts.filter((entry) => entry.nodeId === params.nodeId) ?? [],
    nodeId: params.nodeId,
    node,
    manifest,
    diff,
    artifactPreviews,
    logs: {
      total: logPage.total,
      offset: logOffset,
      limit: logLimit,
      hasMore: logOffset + logPage.entries.length < logPage.total,
      entries: logPage.entries
    },
    chatTurns
  }
}

export function readRunSnapshot(db: WorkflowDb, runId: string): WorkflowRunSnapshot | null {
  const run = db.getRun(runId)
  if (!run) {
    return null
  }
  const nodes = db.listNodes(runId).map((node) => {
    if (typeof node.changedFileCount === 'number' || !node.currentManifestId) {
      return node
    }
    const manifest = db.getManifest(node.currentManifestId)
    return manifest ? { ...node, changedFileCount: manifest.changedFiles.length } : node
  })
  const pendingInjections = db
    .listInjections(runId)
    .filter(
      (i) =>
        i.status === 'queued' || i.status === 'dispatched' || i.status === 'interrupted_unconfirmed'
    )
  const autonomous =
    run.spec.orchestrationMode === 'autonomous' ? db.getAutonomousState(runId) : null
  const { maxSeq } = db.getEventWindow(runId)
  return {
    run,
    nodes,
    pendingInjections,
    autonomous,
    blueprintState: run.blueprintState ?? null,
    latestSeq: maxSeq
  }
}
