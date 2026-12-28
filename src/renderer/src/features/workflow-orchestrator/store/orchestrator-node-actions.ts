import type {
  InjectionDeliveryMode,
  WorkflowErrorCode,
  WorkflowNodeDetailResult,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { createIdempotencyKey, workflowRpcClient } from '../rpc/workflow-rpc-client'
import { findDownstreamNodes } from './orchestrator-draft-helpers'
import { createUpdateNodeConfigAction } from './orchestrator-node-config-action'
import type {
  DraftAttachment,
  NodeDetailLoadOptions,
  OrchestratorNotice,
  OrchestratorStoreData,
  SafetyPromptState
} from './orchestrator-types'

export type { NodeDetailLoadOptions }

export type NodeActionDeps = {
  get: () => OrchestratorStoreData & {
    loadRunSnapshot: (
      runId: string,
      opts?: { forceAuthoritative?: boolean }
    ) => Promise<WorkflowRunSnapshot | null>
    refreshRuns: () => Promise<void>
    loadNodeDetail: (
      runId: string,
      nodeId: string,
      opts?: NodeDetailLoadOptions
    ) => Promise<WorkflowNodeDetailResult | null>
  }
  set: (
    updater:
      | Partial<OrchestratorStoreData>
      | ((state: OrchestratorStoreData) => Partial<OrchestratorStoreData>)
  ) => void
  withActionGuard: (key: string, fn: () => Promise<boolean>) => Promise<boolean>
  makeNotice: (
    tone: OrchestratorNotice['tone'],
    text: string,
    code?: WorkflowErrorCode
  ) => OrchestratorNotice
}

const detailReqGenByKey = new Map<string, number>()

export function nodeDetailKey(runId: string, nodeId: string): string {
  return `${runId}::${nodeId}`
}

export function resetNodeDetailGenerations(): void {
  detailReqGenByKey.clear()
}

function buildNodeHeader(
  state: OrchestratorStoreData,
  runId: string,
  nodeId: string,
  prefix: string
) {
  const snap = state.snapshotsByRunId[runId]?.snapshot
  const node = snap?.nodes.find((n) => n.nodeId === nodeId)
  return {
    runId,
    nodeId,
    idempotencyKey: createIdempotencyKey(prefix),
    expectedAttemptSeq: node?.attemptSeq,
    expectedRevision: node?.revision
  }
}

function buildDownstreamPrompt(
  state: OrchestratorStoreData,
  action: 'retry' | 'forceExecute',
  runId: string,
  nodeId: string,
  message: string,
  extra: Partial<Extract<SafetyPromptState, { kind: 'downstream_already_started' }>>
): SafetyPromptState {
  const snap = state.snapshotsByRunId[runId]?.snapshot
  const downstream = snap ? findDownstreamNodes(snap, nodeId) : []
  return {
    kind: 'downstream_already_started',
    action,
    runId,
    nodeId,
    affectedDownstreamIds: downstream.map((d) => d.nodeId),
    affectedDownstreamTitles: downstream.map((d) => d.title),
    message,
    ...extra
  }
}

function mergeArtifactPreviews(
  prevList: WorkflowNodeDetailResult['artifactPreviews'],
  nextList: WorkflowNodeDetailResult['artifactPreviews']
): WorkflowNodeDetailResult['artifactPreviews'] {
  if (prevList.length === 0) {
    return nextList
  }
  const byName = new Map(prevList.map((item) => [item.name, item]))
  for (const item of nextList) {
    byName.set(item.name, item)
  }
  return Array.from(byName.values())
}

function mergeDetailPayload(
  prev: WorkflowNodeDetailResult | undefined,
  detail: WorkflowNodeDetailResult,
  opts: NodeDetailLoadOptions
): WorkflowNodeDetailResult {
  if (!prev) {
    return detail
  }
  const mergedDiff = opts.appendDiff
    ? {
        ...detail.diff,
        offsetBytes: prev.diff.offsetBytes,
        content: `${prev.diff.content}${detail.diff.content}`
      }
    : opts.appendLogs || opts.artifactName
      ? prev.diff
      : detail.diff

  const mergedLogs = opts.appendLogs
    ? {
        ...detail.logs,
        offset: prev.logs.offset,
        entries: [...prev.logs.entries, ...detail.logs.entries]
      }
    : opts.appendDiff || opts.artifactName
      ? prev.logs
      : detail.logs

  const mergedArtifacts = opts.artifactName
    ? mergeArtifactPreviews(prev.artifactPreviews, detail.artifactPreviews)
    : opts.appendDiff || opts.appendLogs
      ? prev.artifactPreviews
      : detail.artifactPreviews

  return {
    ...detail,
    diff: mergedDiff,
    logs: mergedLogs,
    artifactPreviews: mergedArtifacts
  }
}

export function createNodeActions(deps: NodeActionDeps) {
  const { get, set, withActionGuard, makeNotice } = deps

  return {
    loadNodeDetail: async (
      runId: string,
      nodeId: string,
      opts: NodeDetailLoadOptions = {}
    ): Promise<WorkflowNodeDetailResult | null> => {
      const key = nodeDetailKey(runId, nodeId)
      const nextGen = (detailReqGenByKey.get(key) ?? 0) + 1
      detailReqGenByKey.set(key, nextGen)
      set({ nodeDetailLoadingKey: key })
      try {
        const detail = await workflowRpcClient.readNodeDetail({
          runId,
          nodeId,
          diffOffsetBytes: opts.diffOffsetBytes,
          diffLimitBytes: opts.diffLimitBytes ?? 65_536,
          artifactName: opts.artifactName,
          logOffset: opts.logOffset,
          logLimit: opts.logLimit ?? 100
        })
        if (detailReqGenByKey.get(key) !== nextGen) {
          return null
        }
        if (!detail) {
          set((state) => ({
            nodeDetailLoadingKey:
              state.nodeDetailLoadingKey === key ? null : state.nodeDetailLoadingKey
          }))
          return null
        }
        set((state) => {
          const merged = mergeDetailPayload(state.nodeDetailsByKey[key], detail, opts)
          const existingBundle = state.snapshotsByRunId[runId]
          let nextSnapshots = state.snapshotsByRunId
          if (existingBundle) {
            const idx = existingBundle.snapshot.nodes.findIndex((n) => n.nodeId === nodeId)
            if (idx !== -1 && detail.node.revision >= existingBundle.snapshot.nodes[idx].revision) {
              const nextNodes = existingBundle.snapshot.nodes.map((n, i) =>
                i === idx ? detail.node : n
              )
              nextSnapshots = {
                ...state.snapshotsByRunId,
                [runId]: {
                  ...existingBundle,
                  snapshot: { ...existingBundle.snapshot, nodes: nextNodes }
                }
              }
            }
          }
          return {
            snapshotsByRunId: nextSnapshots,
            nodeDetailsByKey: { ...state.nodeDetailsByKey, [key]: merged },
            nodeDetailLoadingKey:
              state.nodeDetailLoadingKey === key ? null : state.nodeDetailLoadingKey
          }
        })
        return detail
      } catch (err) {
        if (detailReqGenByKey.get(key) !== nextGen) {
          return null
        }
        set((state) => ({
          nodeDetailLoadingKey:
            state.nodeDetailLoadingKey === key ? null : state.nodeDetailLoadingKey,
          notice: makeNotice('error', `读取节点详情失败：${String(err)}`)
        }))
        return null
      }
    },

    approveNode: async (runId: string, nodeId: string): Promise<boolean> =>
      await withActionGuard(`approve:${runId}:${nodeId}`, async () => {
        let snap = get().snapshotsByRunId[runId]?.snapshot
        let node = snap?.nodes.find((n) => n.nodeId === nodeId)
        const cachedDetailNode = get().nodeDetailsByKey[nodeDetailKey(runId, nodeId)]?.node
        let expectedManifestId =
          node?.pendingApprovalManifestId ??
          cachedDetailNode?.pendingApprovalManifestId ??
          undefined
        if (!expectedManifestId && node?.approvalPhase === 'post_run') {
          const freshSnap = await get().loadRunSnapshot(runId, { forceAuthoritative: true })
          snap = freshSnap ?? snap
          node = snap?.nodes.find((n) => n.nodeId === nodeId)
          expectedManifestId = node?.pendingApprovalManifestId ?? undefined
        }
        const res = await workflowRpcClient.approveNode({
          ...buildNodeHeader(get(), runId, nodeId, 'approve'),
          expectedManifestId
        })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          await get().loadRunSnapshot(runId, { forceAuthoritative: true })
          return false
        }
        set({ notice: makeNotice('success', '已确认，继续执行下一步。') })
        await get().loadRunSnapshot(runId, { forceAuthoritative: true })
        void get().refreshRuns()
        return true
      }),

    pauseNode: async (runId: string, nodeId: string, reason?: string): Promise<boolean> =>
      await withActionGuard(`pause:${runId}:${nodeId}`, async () => {
        const res = await workflowRpcClient.pauseNode({
          ...buildNodeHeader(get(), runId, nodeId, 'pause'),
          reason
        })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        set({ notice: makeNotice('info', '已暂停该节点。') })
        await get().loadRunSnapshot(runId, { forceAuthoritative: true })
        void get().refreshRuns()
        return true
      }),

    resumeNode: async (
      runId: string,
      nodeId: string,
      opts: { acknowledgeUnverifiedWorkspace?: boolean } = {}
    ): Promise<boolean> =>
      await withActionGuard(`resume:${runId}:${nodeId}`, async () => {
        const res = await workflowRpcClient.resumeNode({
          ...buildNodeHeader(get(), runId, nodeId, 'resume'),
          acknowledgeUnverifiedWorkspace: opts.acknowledgeUnverifiedWorkspace
        })
        if (!res.ok) {
          if (res.code === 'WORKSPACE_UNVERIFIED') {
            set({
              safetyPrompt: {
                kind: 'workspace_unverified',
                action: 'resume',
                runId,
                nodeId,
                message: res.message
              }
            })
            return false
          }
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        set({ safetyPrompt: null, notice: makeNotice('success', '节点已恢复排队执行。') })
        await get().loadRunSnapshot(runId, { forceAuthoritative: true })
        void get().refreshRuns()
        return true
      }),

    forceExecuteNode: async (
      runId: string,
      nodeId: string,
      opts: { reason?: string; ignoreUpstreamErrors?: boolean; resetDownstream?: boolean } = {}
    ): Promise<boolean> =>
      await withActionGuard(`force:${runId}:${nodeId}`, async () => {
        const res = await workflowRpcClient.forceExecuteNode({
          ...buildNodeHeader(get(), runId, nodeId, 'force'),
          reason: opts.reason,
          ignoreUpstreamErrors: opts.ignoreUpstreamErrors ?? true,
          useAvailableUpstreamArtifacts: true,
          resetDownstream: opts.resetDownstream
        })
        if (!res.ok) {
          if (res.code === 'DOWNSTREAM_ALREADY_STARTED') {
            set({
              safetyPrompt: buildDownstreamPrompt(
                get(),
                'forceExecute',
                runId,
                nodeId,
                res.message,
                {
                  forceParams: {
                    reason: opts.reason,
                    ignoreUpstreamErrors: opts.ignoreUpstreamErrors
                  }
                }
              )
            })
            return false
          }
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        set({ safetyPrompt: null, notice: makeNotice('success', '已强制启动该节点。') })
        await get().loadRunSnapshot(runId, { forceAuthoritative: true })
        void get().refreshRuns()
        return true
      }),

    skipNode: async (runId: string, nodeId: string, reason?: string): Promise<boolean> =>
      await withActionGuard(`skip:${runId}:${nodeId}`, async () => {
        const res = await workflowRpcClient.skipNode({
          ...buildNodeHeader(get(), runId, nodeId, 'skip'),
          reason,
          cancelIfRunning: true,
          cleanupSandbox: true
        })
        if (!res.ok) {
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        set({ notice: makeNotice('info', '已跳过该节点。') })
        await get().loadRunSnapshot(runId, { forceAuthoritative: true })
        void get().refreshRuns()
        return true
      }),

    retryNode: async (
      runId: string,
      nodeId: string,
      opts: { abortIfRunning?: boolean; overridePrompt?: string; resetDownstream?: boolean } = {}
    ): Promise<boolean> =>
      await withActionGuard(`retry:${runId}:${nodeId}`, async () => {
        const res = await workflowRpcClient.retryNode({
          ...buildNodeHeader(get(), runId, nodeId, 'retry'),
          abortIfRunning: opts.abortIfRunning ?? true,
          overridePrompt: opts.overridePrompt,
          resetDownstream: opts.resetDownstream
        })
        if (!res.ok) {
          if (res.code === 'DOWNSTREAM_ALREADY_STARTED') {
            set({
              safetyPrompt: buildDownstreamPrompt(get(), 'retry', runId, nodeId, res.message, {
                retryParams: {
                  abortIfRunning: opts.abortIfRunning,
                  overridePrompt: opts.overridePrompt
                }
              })
            })
            return false
          }
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        set({ safetyPrompt: null, notice: makeNotice('success', '已清理旧现场并重新启动节点。') })
        await get().loadRunSnapshot(runId, { forceAuthoritative: true })
        void get().refreshRuns()
        return true
      }),

    updateNodeConfig: createUpdateNodeConfigAction(deps),

    injectNodePrompt: async (
      runId: string,
      nodeId: string,
      opts: {
        instruction: string
        attachments?: DraftAttachment[]
        deliveryMode: InjectionDeliveryMode
        autoResume?: boolean
        autoResumeOnInterrupted?: boolean
        acknowledgeUnverifiedWorkspace?: boolean
      }
    ): Promise<boolean> =>
      await withActionGuard(`inject:${runId}:${nodeId}`, async () => {
        const res = await workflowRpcClient.injectPrompt({
          ...buildNodeHeader(get(), runId, nodeId, 'inject'),
          instruction: opts.instruction.trim(),
          attachments:
            opts.attachments && opts.attachments.length > 0 ? opts.attachments : undefined,
          deliveryMode: opts.deliveryMode,
          autoResume: opts.autoResume ?? true,
          autoResumeOnInterrupted:
            opts.autoResumeOnInterrupted ?? opts.deliveryMode === 'interrupt_and_resume',
          acknowledgeUnverifiedWorkspace: opts.acknowledgeUnverifiedWorkspace
        })
        if (!res.ok) {
          if (res.code === 'WORKSPACE_UNVERIFIED') {
            set({
              safetyPrompt: {
                kind: 'workspace_unverified',
                action: 'injectPrompt',
                runId,
                nodeId,
                message: res.message,
                injectParams: {
                  instruction: opts.instruction.trim(),
                  attachments: opts.attachments,
                  deliveryMode: opts.deliveryMode,
                  autoResume: opts.autoResume,
                  autoResumeOnInterrupted: opts.autoResumeOnInterrupted
                }
              }
            })
            return false
          }
          set({ notice: makeNotice('error', res.message, res.code) })
          return false
        }
        set({
          safetyPrompt: null,
          notice: makeNotice('success', '追加指令已注入当前节点，准备继续执行。')
        })
        await get().loadRunSnapshot(runId, { forceAuthoritative: true })
        await get().loadNodeDetail(runId, nodeId)
        void get().refreshRuns()
        return true
      })
  }
}
