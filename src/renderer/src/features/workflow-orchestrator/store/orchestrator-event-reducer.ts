import type {
  ApprovalPhase,
  NodeMcpPolicy,
  NodeStatus,
  WorkflowCliId,
  WorkflowEffort,
  WorkflowEventRecord,
  WorkflowRunState,
  WorkspaceIntegrity
} from '../../../../../shared/workflow/workflow-types'
import type {
  LiveLogLine,
  OrchestratorSnapshotBundle,
  StageActivityItem
} from './orchestrator-types'

const MAX_LIVE_LOGS_PER_NODE = 200
const MAX_ACTIVITIES_PER_RUN = 120

export type EventReductionOutcome = {
  bundle: OrchestratorSnapshotBundle
  cursorExpired: boolean
  shouldRefreshRunList: boolean
  shouldRefreshSnapshot?: boolean
  shouldRefreshBoard?: boolean
  detailRefreshNodeId: string | null
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function appendActivity(list: StageActivityItem[], item: StageActivityItem): StageActivityItem[] {
  if (list.some((existing) => existing.id === item.id)) {
    return list
  }
  const next = [...list, item]
  return next.length > MAX_ACTIVITIES_PER_RUN
    ? next.slice(next.length - MAX_ACTIVITIES_PER_RUN)
    : next
}

function nodeTitleOf(bundle: OrchestratorSnapshotBundle, nodeId: string | null): string {
  if (!nodeId) {
    return '工作流'
  }
  return bundle.snapshot.run.spec.nodes.find((n) => n.nodeId === nodeId)?.title ?? nodeId
}

export function applyWorkflowEventToBundle(
  bundle: OrchestratorSnapshotBundle,
  event: WorkflowEventRecord
): EventReductionOutcome {
  if (event.type === 'stream.cursor_expired' || event.payload.code === 'CURSOR_EXPIRED') {
    return {
      bundle,
      cursorExpired: true,
      shouldRefreshRunList: false,
      detailRefreshNodeId: null
    }
  }

  // Only advance persisted seq cursor for positive sequence numbers; ephemeral logs use negative seq.
  if (event.seq > 0 && event.seq <= bundle.lastSeq) {
    return {
      bundle,
      cursorExpired: false,
      shouldRefreshRunList: false,
      detailRefreshNodeId: null
    }
  }
  const nextLastSeq = event.seq > 0 ? Math.max(bundle.lastSeq, event.seq) : bundle.lastSeq

  if (event.type === 'node.log_chunk') {
    const nodeId = asString(event.payload.nodeId) ?? 'unknown'
    const chunk = asString(event.payload.chunk) ?? ''
    if (!chunk) {
      return {
        bundle,
        cursorExpired: false,
        shouldRefreshRunList: false,
        detailRefreshNodeId: null
      }
    }
    const streamRaw = asString(event.payload.stream)
    const stream: LiveLogLine['stream'] =
      streamRaw === 'stderr' || streamRaw === 'structured' ? streamRaw : 'stdout'
    const existing = bundle.liveLogsByNode[nodeId] ?? []
    const attemptSeqRaw = event.payload.attemptSeq
    const line: LiveLogLine = {
      id: `${event.seq}_${event.createdAt}_${existing.length}`,
      nodeId,
      stream,
      chunk,
      createdAt: event.createdAt,
      ...(typeof attemptSeqRaw === 'number' ? { attemptSeq: attemptSeqRaw } : {})
    }
    const nextLogs =
      existing.length >= MAX_LIVE_LOGS_PER_NODE
        ? [...existing.slice(existing.length - MAX_LIVE_LOGS_PER_NODE + 1), line]
        : [...existing, line]
    return {
      bundle: {
        ...bundle,
        liveLogsByNode: { ...bundle.liveLogsByNode, [nodeId]: nextLogs }
      },
      cursorExpired: false,
      shouldRefreshRunList: false,
      detailRefreshNodeId: null
    }
  }

  if (event.type === 'run.lifecycle') {
    const nextState = asString(event.payload.state) as WorkflowRunState | null
    const nextSnapshot = nextState
      ? {
          ...bundle.snapshot,
          latestSeq: nextLastSeq,
          run: {
            ...bundle.snapshot.run,
            state: nextState,
            updatedAt: event.createdAt
          }
        }
      : { ...bundle.snapshot, latestSeq: nextLastSeq }

    const activity: StageActivityItem = {
      id: `evt_${event.seq}`,
      runId: event.runId,
      nodeId: null,
      kind: 'lifecycle',
      title: '会话状态更新',
      detail: nextState ?? '已更新',
      createdAt: event.createdAt
    }
    return {
      bundle: {
        ...bundle,
        snapshot: nextSnapshot,
        lastSeq: nextLastSeq,
        activities: appendActivity(bundle.activities, activity)
      },
      cursorExpired: false,
      shouldRefreshRunList: true,
      detailRefreshNodeId: null
    }
  }

  if (event.type === 'node.status_changed') {
    const nodeId = asString(event.payload.nodeId)
    const status = asString(event.payload.status) as NodeStatus | null
    const revision = asNumber(event.payload.revision)
    const attemptSeq = asNumber(event.payload.attemptSeq)
    const subTurnSeq = asNumber(event.payload.subTurnSeq)
    const approvalPhase = (event.payload.approvalPhase ?? null) as ApprovalPhase
    const workspaceIntegrity = asString(
      event.payload.workspaceIntegrity
    ) as WorkspaceIntegrity | null
    const reason = asString(event.payload.reason) ?? ''

    const nextNodes = bundle.snapshot.nodes.map((node) => {
      if (node.nodeId !== nodeId) {
        return node
      }
      return {
        ...node,
        status: status ?? node.status,
        approvalPhase,
        revision: revision ?? node.revision,
        attemptSeq: attemptSeq ?? node.attemptSeq,
        subTurnSeq: subTurnSeq ?? node.subTurnSeq,
        workspaceIntegrity: workspaceIntegrity ?? node.workspaceIntegrity
      }
    })

    const activity: StageActivityItem = {
      id: `evt_${event.seq}`,
      runId: event.runId,
      nodeId,
      kind: 'status',
      title: nodeTitleOf(bundle, nodeId),
      detail: `${status ?? '更新'}${reason ? ` · ${reason}` : ''}`,
      createdAt: event.createdAt
    }
    const settled =
      status === 'Done' ||
      status === 'Error' ||
      status === 'WaitingApproval' ||
      status === 'Paused' ||
      status === 'Skipped'

    return {
      bundle: {
        ...bundle,
        snapshot: {
          ...bundle.snapshot,
          latestSeq: nextLastSeq,
          nodes: nextNodes
        },
        lastSeq: nextLastSeq,
        activities: appendActivity(bundle.activities, activity)
      },
      cursorExpired: false,
      shouldRefreshRunList: true,
      detailRefreshNodeId: settled ? nodeId : null
    }
  }

  if (event.type === 'node.config_updated') {
    const nodeId = asString(event.payload.nodeId)
    const cliId = asString(event.payload.cliId) as WorkflowCliId | null
    const revision = asNumber(event.payload.revision)
    const model = typeof event.payload.model === 'string' ? event.payload.model : null
    const effort = (
      typeof event.payload.effort === 'string' ? event.payload.effort : null
    ) as WorkflowEffort
    const customCommandRef =
      typeof event.payload.customCommandRef === 'string' ? event.payload.customCommandRef : null
    const prompt = typeof event.payload.prompt === 'string' ? event.payload.prompt : undefined
    const mcpPolicy =
      event.payload.mcpPolicy === 'inherit' || event.payload.mcpPolicy === 'disabled'
        ? (event.payload.mcpPolicy as NodeMcpPolicy)
        : undefined
    const pinnedSkills = Array.isArray(event.payload.pinnedSkills)
      ? event.payload.pinnedSkills.filter((s): s is string => typeof s === 'string')
      : undefined

    const existingNode = nodeId ? bundle.snapshot.nodes.find((n) => n.nodeId === nodeId) : undefined
    const isFreshRevision =
      revision === null || existingNode === undefined || revision >= existingNode.revision

    const nextSpecNodes =
      isFreshRevision && cliId
        ? bundle.snapshot.run.spec.nodes.map((spec) =>
            spec.nodeId === nodeId
              ? {
                  ...spec,
                  cliId,
                  customCommandRef,
                  model,
                  effort,
                  ...(prompt !== undefined ? { prompt } : {}),
                  ...(mcpPolicy !== undefined ? { mcpPolicy } : {}),
                  ...(pinnedSkills !== undefined ? { pinnedSkills } : {})
                }
              : spec
          )
        : bundle.snapshot.run.spec.nodes
    const nextNodes =
      isFreshRevision && revision !== null
        ? bundle.snapshot.nodes.map((node) =>
            node.nodeId === nodeId ? { ...node, revision } : node
          )
        : bundle.snapshot.nodes

    return {
      bundle: {
        ...bundle,
        snapshot: {
          ...bundle.snapshot,
          latestSeq: nextLastSeq,
          run: {
            ...bundle.snapshot.run,
            updatedAt: event.createdAt,
            spec: { ...bundle.snapshot.run.spec, nodes: nextSpecNodes }
          },
          nodes: nextNodes
        },
        lastSeq: nextLastSeq
      },
      cursorExpired: false,
      shouldRefreshRunList: false,
      detailRefreshNodeId: null
    }
  }

  if (event.type === 'node.artifact_ready') {
    const nodeId = asString(event.payload.nodeId)
    const manifestId = asString(event.payload.manifestId)
    const changedFileCount = asNumber(event.payload.changedFileCount)
    const summary = asString(event.payload.summary) ?? '阶段产物已生成'
    const nextNodes = bundle.snapshot.nodes.map((node) =>
      node.nodeId === nodeId && manifestId
        ? {
            ...node,
            currentManifestId: manifestId,
            ...(changedFileCount !== null ? { changedFileCount } : {})
          }
        : node
    )
    const activity: StageActivityItem = {
      id: `evt_${event.seq}`,
      runId: event.runId,
      nodeId,
      kind: 'artifact',
      title: `${nodeTitleOf(bundle, nodeId)} · 完成汇报`,
      detail: summary,
      createdAt: event.createdAt
    }
    return {
      bundle: {
        ...bundle,
        snapshot: { ...bundle.snapshot, latestSeq: nextLastSeq, nodes: nextNodes },
        lastSeq: nextLastSeq,
        activities: appendActivity(bundle.activities, activity)
      },
      cursorExpired: false,
      shouldRefreshRunList: true,
      detailRefreshNodeId: nodeId
    }
  }

  if (event.type === 'node.injection_applied') {
    const nodeId = asString(event.payload.nodeId)
    const activity: StageActivityItem = {
      id: `evt_${event.seq}`,
      runId: event.runId,
      nodeId,
      kind: 'injection',
      title: `${nodeTitleOf(bundle, nodeId)} · 已收到追加指令`,
      detail: '新指令已进入当前阶段上下文',
      createdAt: event.createdAt
    }
    return {
      bundle: {
        ...bundle,
        snapshot: { ...bundle.snapshot, latestSeq: nextLastSeq },
        lastSeq: nextLastSeq,
        activities: appendActivity(bundle.activities, activity)
      },
      cursorExpired: false,
      shouldRefreshRunList: false,
      detailRefreshNodeId: nodeId
    }
  }

  if (event.type === 'run.board_updated') {
    return {
      bundle: {
        ...bundle,
        snapshot: { ...bundle.snapshot, latestSeq: nextLastSeq },
        lastSeq: nextLastSeq
      },
      cursorExpired: false,
      shouldRefreshRunList: false,
      shouldRefreshBoard: true,
      detailRefreshNodeId: null
    }
  }

  if (event.type === 'autonomous.state_changed' || event.type === 'blueprint.state_changed') {
    return {
      bundle: {
        ...bundle,
        snapshot: { ...bundle.snapshot, latestSeq: nextLastSeq },
        lastSeq: nextLastSeq
      },
      cursorExpired: false,
      shouldRefreshRunList: true,
      shouldRefreshSnapshot: true,
      detailRefreshNodeId: null
    }
  }

  return {
    bundle: { ...bundle, lastSeq: nextLastSeq },
    cursorExpired: false,
    shouldRefreshRunList: false,
    detailRefreshNodeId: null
  }
}
