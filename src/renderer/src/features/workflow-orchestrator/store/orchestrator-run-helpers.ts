import type {
  WorkflowNodeDetailResult,
  WorkflowNodeSpec,
  WorkflowRunListItem,
  WorkflowRunSnapshot,
  WorkspacePolicy
} from '../../../../../shared/workflow/workflow-types'
import { extractCleanDispatchText } from '../components/status-helpers'
import type {
  DraftNodeItem,
  DraftStage,
  PaneId,
  PaneState,
  StageEdgeTransferMode,
  WorkspaceDraftConfig
} from './orchestrator-types'

/** Topological layering for rendering an existing DAG run as clean horizontal stages. */
export function groupRunNodesIntoStages(snapshot: WorkflowRunSnapshot): string[][] {
  const { nodes, edges } = snapshot.run.spec
  if (nodes.length === 0) {
    return []
  }
  const depth = new Map<string, number>()
  for (const n of nodes) {
    depth.set(n.nodeId, 0)
  }
  for (let pass = 0; pass < nodes.length; pass += 1) {
    let changed = false
    for (const edge of edges) {
      const fromDepth = depth.get(edge.from) ?? 0
      const nextDepth = fromDepth + 1
      if ((depth.get(edge.to) ?? 0) < nextDepth) {
        depth.set(edge.to, nextDepth)
        changed = true
      }
    }
    if (!changed) {
      break
    }
  }
  const byLayer = new Map<number, string[]>()
  for (const n of nodes) {
    const layer = depth.get(n.nodeId) ?? 0
    const bucket = byLayer.get(layer) ?? []
    bucket.push(n.nodeId)
    byLayer.set(layer, bucket)
  }
  return Array.from(byLayer.entries())
    .sort(([a], [b]) => a - b)
    .map(([, ids]) => ids)
}

export function findDownstreamNodes(
  snapshot: WorkflowRunSnapshot,
  startNodeId: string
): { nodeId: string; title: string; status: string }[] {
  const adj = new Map<string, string[]>()
  for (const edge of snapshot.run.spec.edges) {
    const list = adj.get(edge.from) ?? []
    list.push(edge.to)
    adj.set(edge.from, list)
  }
  const visited = new Set<string>()
  const queue = [...(adj.get(startNodeId) ?? [])]
  while (queue.length > 0) {
    const cur = queue.shift()!
    if (visited.has(cur)) {
      continue
    }
    visited.add(cur)
    for (const next of adj.get(cur) ?? []) {
      if (!visited.has(next)) {
        queue.push(next)
      }
    }
  }
  const titleById = new Map(snapshot.run.spec.nodes.map((n) => [n.nodeId, n.title]))
  return snapshot.nodes
    .filter((n) => visited.has(n.nodeId))
    .map((n) => ({
      nodeId: n.nodeId,
      title: titleById.get(n.nodeId) ?? n.nodeId,
      status: n.status
    }))
}

export function hasGitApplyableWorktree(
  snapshot: WorkflowRunSnapshot | null,
  nodeDetailsByKey?: Record<string, WorkflowNodeDetailResult>
): boolean {
  if (!snapshot || !snapshot.run.repoPath) {
    return false
  }
  const gitNodeIds = new Set(
    snapshot.run.spec.nodes
      .filter((n) => n.workspacePolicy === 'isolated_worktree')
      .map((n) => n.nodeId)
  )
  return snapshot.nodes.some((n) => {
    if (!gitNodeIds.has(n.nodeId) || n.status !== 'Done' || n.currentManifestId === null) {
      return false
    }
    const detail = nodeDetailsByKey?.[`${snapshot.run.runId}::${n.nodeId}`]
    if (detail?.manifest) {
      return detail.manifest.changedFiles.length > 0 || detail.manifest.patchBytes > 0
    }
    if (typeof n.changedFileCount === 'number') {
      return n.changedFileCount > 0
    }
    return false
  })
}

/**
 * Picks the default node for ApplyResultModal in topological order:
 * 1. Strictly skips `readonly_base` review nodes (only `isolated_worktree` Done nodes qualify).
 * 2. Prefers the last writable node that actually produced changes (`changedFiles.length > 0` or `patchBytes > 0`).
 * 3. Falls back to the last writable Done node when details are not yet loaded.
 */
export function pickDefaultApplyNodeId(
  snapshot: WorkflowRunSnapshot,
  nodeDetailsByKey?: Record<string, WorkflowNodeDetailResult>
): string | null {
  const gitNodeIds = new Set(
    snapshot.run.spec.nodes
      .filter((n) => n.workspacePolicy === 'isolated_worktree')
      .map((n) => n.nodeId)
  )
  const runtimeById = new Map(snapshot.nodes.map((n) => [n.nodeId, n]))
  const topoOrder = groupRunNodesIntoStages(snapshot).flat()

  let lastWritableDone: string | null = null
  let lastChangedWritable: string | null = null

  for (const nodeId of topoOrder) {
    const runtime = runtimeById.get(nodeId)
    if (
      !gitNodeIds.has(nodeId) ||
      !runtime ||
      runtime.status !== 'Done' ||
      runtime.currentManifestId === null
    ) {
      continue
    }
    lastWritableDone = nodeId
    const detail = nodeDetailsByKey?.[`${snapshot.run.runId}::${nodeId}`]
    const changedCount = detail?.manifest?.changedFiles.length ?? 0
    const patchBytes = detail?.manifest?.patchBytes ?? 0
    if (changedCount > 0 || patchBytes > 0) {
      lastChangedWritable = nodeId
    }
  }
  return lastChangedWritable ?? lastWritableDone
}

function extractNodeCustomPrompt(rawPrompt: string): {
  dispatchGoal: string
  nodePrompt: string
} {
  const withoutPrev = rawPrompt.split('\n\n[上一轮（第')[0] ?? rawPrompt
  const marker = '\n\n[本阶段职责：'
  const idx = withoutPrev.indexOf(marker)
  if (idx === -1) {
    return { dispatchGoal: '', nodePrompt: withoutPrev.trim() }
  }
  const dispatchGoal = withoutPrev.slice(0, idx).trim()
  const afterMarker = withoutPrev.slice(idx + marker.length)
  const lineEnd = afterMarker.indexOf(']\n')
  if (lineEnd === -1) {
    return { dispatchGoal, nodePrompt: '' }
  }
  return { dispatchGoal, nodePrompt: afterMarker.slice(lineEnd + 2).trim() }
}

function sameStringArray(a?: readonly string[], b?: readonly string[]): boolean {
  const left = a ?? []
  const right = b ?? []
  return left.length === right.length && left.every((val, idx) => val === right[idx])
}

/** Reconstructs an editable WorkspaceDraftConfig from an existing run snapshot for next-round orchestration. */
export function buildDraftFromSnapshot(snapshot: WorkflowRunSnapshot): WorkspaceDraftConfig {
  const { run } = snapshot
  const specById = new Map(run.spec.nodes.map((n) => [n.nodeId, n]))
  const layers = groupRunNodesIntoStages(snapshot)
  const repoPath = run.repoPath ?? ''
  const workspaceLabel = repoPath ? repoPath.split(/[\\/]/).at(-1) || repoPath : ''
  const hasGitNode = run.spec.nodes.some(
    (n) => n.workspacePolicy === 'isolated_worktree' || n.workspacePolicy === 'readonly_base'
  )
  const workspacePolicy: WorkspacePolicy = hasGitNode
    ? 'isolated_worktree'
    : (run.spec.nodes[0]?.workspacePolicy ?? (repoPath ? 'ephemeral_dir' : 'none'))

  let restoredDraftGoal = ''
  const stages: DraftStage[] = layers.map((layerIds, sIdx) => {
    const incomingEdges = run.spec.edges.filter((e) => layerIds.includes(e.to))
    const wantsPatch = incomingEdges.some((e) => e.transfer.applyPatchToWorkspace)
    const edgeTransferMode: StageEdgeTransferMode =
      sIdx > 0 && wantsPatch ? 'inherit_patch' : 'summary_diff'

    const nodes: DraftNodeItem[] = layerIds
      .map((id) => specById.get(id))
      .filter((spec): spec is NonNullable<typeof spec> => Boolean(spec))
      .map((spec) => {
        const parsedPrompt =
          spec.cliId === 'shell'
            ? { dispatchGoal: '', nodePrompt: spec.prompt }
            : extractNodeCustomPrompt(spec.prompt)
        if (!restoredDraftGoal && parsedPrompt.dispatchGoal) {
          restoredDraftGoal = parsedPrompt.dispatchGoal
        }
        return {
          localId: `re_${spec.nodeId}_${sIdx}`,
          sourceNodeId: spec.nodeId,
          title: spec.title,
          cliId: spec.cliId,
          model: spec.cliId === 'shell' ? null : spec.model,
          effort: spec.cliId === 'shell' ? null : spec.effort,
          role: spec.role,
          prompt: parsedPrompt.nodePrompt,
          workspacePolicy: spec.workspacePolicy,
          approvalPolicy: spec.approvalPolicy,
          ...(spec.cliId === 'shell'
            ? {}
            : {
                mcpPolicy:
                  spec.mcpPolicy ??
                  (spec.workspacePolicy === 'readonly_base' ? 'disabled' : 'inherit'),
                pinnedSkills: spec.pinnedSkills ? [...spec.pinnedSkills] : []
              })
        }
      })

    return {
      stageId: `restage_${run.runId}_${sIdx}`,
      edgeTransferMode,
      nodes
    }
  })

  const firstSpec = run.spec.nodes[0]
  return {
    mode: run.mode,
    orchestrationMode: run.spec.orchestrationMode ?? 'plan',
    title: run.title,
    draftGoal: restoredDraftGoal,
    plannedNodeIds: restoredDraftGoal ? stages.flatMap((s) => s.nodes.map((n) => n.localId)) : [],
    workspacePolicy,
    workspaceLabel,
    repoPath,
    baseRef: run.baseRef ?? 'HEAD',
    singleCliId: firstSpec?.cliId ?? 'codex',
    singleModel: firstSpec?.model ?? null,
    singleEffort: firstSpec?.effort ?? null,
    stages
  }
}

/**
 * Propagates a Spotlight node config change into any pane draft synced from `runId`,
 * ONLY when that draft node still holds `prevSpec`'s model/CLI/effort (preserving independent next-round edits).
 */
export function syncPanesDraftNodeConfig(
  panes: Record<PaneId, PaneState>,
  runId: string,
  nodeId: string,
  prevSpec:
    | Pick<WorkflowNodeSpec, 'cliId' | 'model' | 'effort' | 'prompt' | 'mcpPolicy' | 'pinnedSkills'>
    | undefined,
  nextSpec: Pick<
    WorkflowNodeSpec,
    'cliId' | 'model' | 'effort' | 'prompt' | 'mcpPolicy' | 'pinnedSkills'
  >
): Record<PaneId, PaneState> {
  if (!prevSpec) {
    return panes
  }
  let changed = false
  const nextPanes: Record<PaneId, PaneState> = { ...panes }
  for (const paneId of ['primary', 'secondary'] as const) {
    const pane = panes[paneId]
    if (pane.draftSyncedFromRunId !== runId) {
      continue
    }
    let paneChanged = false
    const nextStages = pane.draft.stages.map((stage) => ({
      ...stage,
      nodes: stage.nodes.map((item) => {
        if (item.sourceNodeId !== nodeId) {
          return item
        }
        const modelUntouched =
          item.cliId === prevSpec.cliId &&
          item.model === prevSpec.model &&
          item.effort === prevSpec.effort
        const mcpUntouched = item.mcpPolicy === prevSpec.mcpPolicy
        const skillsUntouched = sameStringArray(item.pinnedSkills, prevSpec.pinnedSkills)
        const shellPromptUntouched = prevSpec.cliId === 'shell' && item.prompt === prevSpec.prompt

        const nextItem: DraftNodeItem = { ...item }
        let itemChanged = false

        if (
          modelUntouched &&
          (nextSpec.cliId !== prevSpec.cliId ||
            nextSpec.model !== prevSpec.model ||
            nextSpec.effort !== prevSpec.effort)
        ) {
          nextItem.cliId = nextSpec.cliId
          nextItem.model = nextSpec.model
          nextItem.effort = nextSpec.effort
          itemChanged = true
        }
        if (nextSpec.cliId === 'shell') {
          if (shellPromptUntouched && nextSpec.prompt !== prevSpec.prompt) {
            nextItem.prompt = nextSpec.prompt
            itemChanged = true
          }
          if (modelUntouched && prevSpec.cliId !== 'shell') {
            nextItem.mcpPolicy = undefined
            nextItem.pinnedSkills = undefined
            itemChanged = true
          }
        } else {
          if (mcpUntouched && nextSpec.mcpPolicy !== prevSpec.mcpPolicy) {
            nextItem.mcpPolicy = nextSpec.mcpPolicy
            itemChanged = true
          }
          if (skillsUntouched && !sameStringArray(nextSpec.pinnedSkills, prevSpec.pinnedSkills)) {
            nextItem.pinnedSkills = nextSpec.pinnedSkills ? [...nextSpec.pinnedSkills] : []
            itemChanged = true
          }
        }
        if (itemChanged) {
          paneChanged = true
          return nextItem
        }
        return item
      })
    }))
    if (paneChanged) {
      changed = true
      nextPanes[paneId] = { ...pane, draft: { ...pane.draft, stages: nextStages } }
    }
  }
  return changed ? nextPanes : panes
}

export function syncPanesFromSnapshotDiff(
  panes: Record<PaneId, PaneState>,
  runId: string,
  prevSnapshot: WorkflowRunSnapshot | undefined,
  nextSnapshot: WorkflowRunSnapshot
): Record<PaneId, PaneState> {
  if (!prevSnapshot || prevSnapshot.run.spec.nodes === nextSnapshot.run.spec.nodes) {
    return panes
  }
  let nextPanes = panes
  const prevById = new Map(prevSnapshot.run.spec.nodes.map((n) => [n.nodeId, n]))
  for (const nextSpec of nextSnapshot.run.spec.nodes) {
    const prevSpec = prevById.get(nextSpec.nodeId)
    if (
      prevSpec &&
      (prevSpec.cliId !== nextSpec.cliId ||
        prevSpec.model !== nextSpec.model ||
        prevSpec.effort !== nextSpec.effort ||
        prevSpec.prompt !== nextSpec.prompt ||
        prevSpec.mcpPolicy !== nextSpec.mcpPolicy ||
        JSON.stringify(prevSpec.pinnedSkills ?? []) !== JSON.stringify(nextSpec.pinnedSkills ?? []))
    ) {
      nextPanes = syncPanesDraftNodeConfig(nextPanes, runId, nextSpec.nodeId, prevSpec, nextSpec)
    }
  }
  return nextPanes
}

export type ThreadSidebarGroup = {
  threadId: string
  latestRun: WorkflowRunListItem
  rounds: WorkflowRunListItem[]
  title: string
  waitingUserReply: boolean
  needsAttention: boolean
  hasError: boolean
  state: WorkflowRunListItem['state']
  updatedAt: string
}

/** Aggregates individual runs by threadId into single sidebar sessions, sorted with needsAttention pinned first. */
export function groupRunsByThread(runs: WorkflowRunListItem[]): ThreadSidebarGroup[] {
  const byThread = new Map<string, WorkflowRunListItem[]>()
  for (const run of runs) {
    const key = run.threadId || run.runId
    const bucket = byThread.get(key) ?? []
    bucket.push(run)
    byThread.set(key, bucket)
  }
  const groups: ThreadSidebarGroup[] = []
  for (const [threadId, list] of byThread) {
    const rounds = [...list].sort((a, b) =>
      a.roundIndex !== b.roundIndex
        ? a.roundIndex - b.roundIndex
        : a.createdAt.localeCompare(b.createdAt)
    )
    const latestRun = rounds.at(-1)!
    const firstTitle = rounds[0]?.title?.trim() || latestRun.title?.trim() || '未命名会话'
    const waitingUserReply = rounds.some(
      (r) => r.waitingUserReply || r.state === 'WaitingUserReply'
    )
    const needsAttention = waitingUserReply || rounds.some((r) => r.needsAttention)
    const hasError = rounds.some((r) => r.hasError)
    const anyRunning = rounds.some((r) => r.state === 'Running')
    const state = waitingUserReply ? 'WaitingUserReply' : anyRunning ? 'Running' : latestRun.state
    const updatedAt = rounds.reduce(
      (max, r) => (r.updatedAt > max ? r.updatedAt : max),
      latestRun.updatedAt
    )
    groups.push({
      threadId,
      latestRun,
      rounds,
      title: extractCleanDispatchText(firstTitle, firstTitle),
      waitingUserReply,
      needsAttention,
      hasError,
      state,
      updatedAt
    })
  }
  return groups.sort((a, b) => {
    if (a.needsAttention !== b.needsAttention) {
      return a.needsAttention ? -1 : 1
    }
    return b.updatedAt.localeCompare(a.updatedAt)
  })
}
