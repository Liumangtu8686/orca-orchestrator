import { readFile } from 'node:fs/promises'
import type {
  ConsumedInputRef,
  NodeRuntimeRecord,
  UpstreamInputEnvelope,
  WorkflowEdgeSpec,
  WorkflowNodeSpec,
  WorkflowRunRecord,
  WorkflowRunState,
  WorkflowSessionSpec
} from '../../../../shared/workflow/workflow-types'
import type { WorkflowDb } from '../db/workflow-db'

export function createInitialNodeRecord(runId: string, nodeId: string): NodeRuntimeRecord {
  return {
    runId,
    nodeId,
    status: 'Idle',
    approvalPhase: null,
    revision: 0,
    attemptSeq: 0,
    attemptId: null,
    activeExecutionId: null,
    subTurnSeq: 0,
    pendingRunIntent: 'none',
    worktreePath: null,
    worktreeBranch: null,
    workspaceIntegrity: 'clean',
    forced: false,
    consumedInputs: [],
    currentManifestId: null,
    pendingApprovalManifestId: null,
    promptOverride: null,
    nativeSessionId: null,
    usage: {
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
      contextUsedTokens: null,
      contextWindowTokens: null,
      durationMs: 0,
      retryCount: 0
    },
    handoff: null,
    lastError: null,
    attemptStartedAt: null,
    finishedAt: null
  }
}

export function getIncomingEdges(edges: WorkflowEdgeSpec[], nodeId: string): WorkflowEdgeSpec[] {
  return edges.filter((e) => e.to === nodeId)
}

export function getOutgoingEdges(edges: WorkflowEdgeSpec[], nodeId: string): WorkflowEdgeSpec[] {
  return edges.filter((e) => e.from === nodeId)
}

/** BFS over outgoing edges returning all transitive descendant nodeIds (excluding root). */
export function getTransitiveDescendants(edges: WorkflowEdgeSpec[], rootNodeId: string): string[] {
  const visited = new Set<string>()
  const queue: string[] = [rootNodeId]
  while (queue.length > 0) {
    const cur = queue.shift()!
    for (const edge of edges) {
      if (edge.from === cur && !visited.has(edge.to)) {
        visited.add(edge.to)
        queue.push(edge.to)
      }
    }
  }
  return [...visited]
}

export function arePredecessorsSettled(
  edges: WorkflowEdgeSpec[],
  nodeId: string,
  nodeMap: Map<string, NodeRuntimeRecord>
): boolean {
  const incoming = getIncomingEdges(edges, nodeId)
  return incoming.every((e) => {
    const up = nodeMap.get(e.from)
    return up !== undefined && (up.status === 'Done' || up.status === 'Skipped')
  })
}

export function computeRunLifecycleState(
  current: WorkflowRunState,
  nodes: NodeRuntimeRecord[],
  edges: WorkflowEdgeSpec[],
  hasInFlightOps: boolean
): WorkflowRunState {
  if (current === 'Created' || current === 'Cancelled') {
    return current
  }
  const hasRunning = nodes.some((n) => n.status === 'Running' || n.pendingRunIntent !== 'none')
  if (hasRunning || hasInFlightOps) {
    return 'Running'
  }
  const allTerminal = nodes.every((n) => n.status === 'Done' || n.status === 'Skipped')
  if (allTerminal) {
    return 'Completed'
  }
  const hasPausedOrWaiting = nodes.some(
    (n) => n.status === 'Paused' || n.status === 'WaitingApproval'
  )
  if (hasPausedOrWaiting) {
    return 'Running'
  }
  const nodeMap = new Map(nodes.map((n) => [n.nodeId, n]))
  const hasReadyIdle = nodes.some(
    (n) => n.status === 'Idle' && arePredecessorsSettled(edges, n.nodeId, nodeMap)
  )
  if (hasReadyIdle) {
    return 'Running'
  }
  // A node error is a failed run. Review exhaustion sets sessionHold and becomes Blocked later.
  return 'Failed'
}

export function findNodeSpec(run: WorkflowRunRecord, nodeId: string): WorkflowNodeSpec | null {
  return run.spec.nodes.find((n) => n.nodeId === nodeId) ?? null
}

/** Collects minimal structured upstream inputs and records exact attempt/manifest lineage. */
export async function assembleUpstreamInputs(args: {
  db: WorkflowDb
  run: WorkflowRunRecord
  nodeId: string
  nodeMap: Map<string, NodeRuntimeRecord>
  onlyAvailable?: boolean
}): Promise<{
  envelopes: UpstreamInputEnvelope[]
  consumed: ConsumedInputRef[]
  applyPatchPath: string | null
}> {
  const incoming = getIncomingEdges(args.run.spec.edges, args.nodeId)
  const envelopes: UpstreamInputEnvelope[] = []
  const consumed: ConsumedInputRef[] = []
  let applyPatchPath: string | null = null

  for (const edge of incoming) {
    const upNode = args.nodeMap.get(edge.from)
    if (!upNode) {
      continue
    }
    if (upNode.status !== 'Done' && upNode.status !== 'Skipped') {
      if (args.onlyAvailable) {
        continue
      }
      continue
    }
    consumed.push({
      fromNodeId: upNode.nodeId,
      attemptSeq: upNode.attemptSeq,
      manifestId: upNode.currentManifestId
    })
    if (edge.kind === 'order_only' || upNode.status === 'Skipped' || !upNode.currentManifestId) {
      envelopes.push({
        fromNodeId: upNode.nodeId,
        edgeId: edge.edgeId,
        status: upNode.status === 'Skipped' ? 'Skipped' : 'Done',
        manifestId: upNode.currentManifestId,
        summary:
          upNode.status === 'Skipped' ? '(Upstream node was skipped)' : '(Order-only dependency)',
        artifacts: []
      })
      continue
    }

    const manifest = args.db.getManifest(upNode.currentManifestId)
    if (!manifest || manifest.superseded) {
      throw new Error(
        `MANIFEST_SUPERSEDED: Upstream ${upNode.nodeId} manifest ${upNode.currentManifestId} is superseded`
      )
    }

    if (edge.transfer.applyPatchToWorkspace && manifest.patchFilePath) {
      if (manifest.patchTruncated) {
        throw new Error(`PATCH_TRUNCATED_UNAPPLIABLE: Upstream ${upNode.nodeId} patch is truncated`)
      }
      applyPatchPath = manifest.patchFilePath
    }

    let gitDiff: UpstreamInputEnvelope['gitDiff']
    if (edge.transfer.includeGitDiff && manifest.patchFilePath) {
      const rawPatch = await readFile(manifest.patchFilePath, 'utf8').catch(() => '')
      const maxBytes = edge.transfer.maxDiffBytes
      const patchBuf = Buffer.from(rawPatch, 'utf8')
      const truncated = patchBuf.length > maxBytes
      const inlinePatch = maxBytes > 0 ? patchBuf.subarray(0, maxBytes).toString('utf8') : ''
      gitDiff = {
        baseCommitSha: manifest.baseCommitSha,
        changedFiles: manifest.changedFiles,
        patchFilePath: manifest.patchFilePath,
        inlinePatch,
        truncated
      }
    }

    const wantedNames = new Set(edge.transfer.artifactNames)
    const filteredArtifacts =
      wantedNames.size === 0
        ? manifest.artifacts
        : manifest.artifacts.filter((a) => wantedNames.has(a.name))

    envelopes.push({
      fromNodeId: upNode.nodeId,
      edgeId: edge.edgeId,
      status: 'Done',
      manifestId: manifest.manifestId,
      summary: edge.transfer.includeSummary
        ? manifest.summary
        : '(Summary omitted by edge transfer)',
      ...(edge.transfer.includeSummary && manifest.fullSummaryPath
        ? {
            fullSummaryPath: manifest.fullSummaryPath,
            summaryOriginalBytes: manifest.summaryOriginalBytes
          }
        : {}),
      ...(gitDiff ? { gitDiff } : {}),
      artifacts: filteredArtifacts
    })
  }

  return { envelopes, consumed, applyPatchPath }
}

const MAX_PREV_ROUND_SUMMARY_CHARS = 1200
const MAX_NODE_PROMPT_CHARS = 32_768

/** Extracts a bounded summary from the previous round's terminal completed node(s) and injects it into first-stage prompts. */
export function injectPreviousRoundSummaryIntoFirstStage(
  db: WorkflowDb,
  prevRun: WorkflowRunRecord,
  nextSpec: WorkflowSessionSpec
): WorkflowSessionSpec {
  const prevOutCounts = new Map<string, number>()
  for (const edge of prevRun.spec.edges) {
    prevOutCounts.set(edge.from, (prevOutCounts.get(edge.from) ?? 0) + 1)
  }
  const prevNodes = db.listNodes(prevRun.runId)
  const runtimeById = new Map(prevNodes.map((n) => [n.nodeId, n]))
  const terminalSpecs = prevRun.spec.nodes.filter((n) => (prevOutCounts.get(n.nodeId) ?? 0) === 0)
  const candidates = terminalSpecs.length > 0 ? terminalSpecs : prevRun.spec.nodes.toReversed()

  const summaryParts: string[] = []
  for (const spec of candidates) {
    const rt = runtimeById.get(spec.nodeId)
    const manifestId = rt?.currentManifestId ?? rt?.pendingApprovalManifestId
    if (!manifestId) {
      continue
    }
    const manifest = db.getManifest(manifestId)
    const text = manifest?.summary?.trim()
    if (text) {
      summaryParts.push(`${spec.title}: ${text}`)
    }
  }
  if (summaryParts.length === 0) {
    for (const spec of prevRun.spec.nodes.toReversed()) {
      const rt = runtimeById.get(spec.nodeId)
      const manifestId = rt?.currentManifestId ?? rt?.pendingApprovalManifestId
      const text = manifestId ? db.getManifest(manifestId)?.summary?.trim() : ''
      if (text) {
        summaryParts.push(`${spec.title}: ${text}`)
        break
      }
    }
  }
  if (summaryParts.length === 0) {
    return nextSpec
  }

  let joined = summaryParts.join('\n')
  if (joined.length > MAX_PREV_ROUND_SUMMARY_CHARS) {
    joined = `${joined.slice(0, MAX_PREV_ROUND_SUMMARY_CHARS - 1)}…`
  }
  const suffix = `\n\n[上一轮（第 ${prevRun.roundIndex} 轮）最终结论参考]\n${joined}`
  const inDegree = new Map<string, number>()
  for (const edge of nextSpec.edges) {
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1)
  }
  const constraintsBytes = Buffer.byteLength(nextSpec.globalConstraints.join('\n'), 'utf8')
  const updatedNodes = nextSpec.nodes.map((node) => {
    if ((inDegree.get(node.nodeId) ?? 0) > 0 || node.cliId === 'shell') {
      return node
    }
    const candidatePrompt = `${node.prompt}${suffix}`
    const requiredBytes = Buffer.byteLength(candidatePrompt, 'utf8') + constraintsBytes + 2048
    if (candidatePrompt.length > MAX_NODE_PROMPT_CHARS || requiredBytes > node.contextBudgetBytes) {
      return node
    }
    return { ...node, prompt: candidatePrompt }
  })
  return { ...nextSpec, nodes: updatedNodes }
}
