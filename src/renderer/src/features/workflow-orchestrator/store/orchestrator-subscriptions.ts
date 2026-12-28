import { workflowRpcClient } from '../rpc/workflow-rpc-client'
import { applyWorkflowEventToBundle } from './orchestrator-event-reducer'
import type { OrchestratorSnapshotBundle, OrchestratorStoreData } from './orchestrator-types'

type SubscriptionBridge = {
  getState: () => OrchestratorStoreData
  setBundle: (runId: string, bundle: OrchestratorSnapshotBundle) => void
  loadRunSnapshot: (
    runId: string,
    opts?: { forceAuthoritative?: boolean }
  ) => Promise<{
    latestSeq: number
    run: { mode: string }
    nodes: { nodeId: string }[]
  } | null>
  refreshRuns: () => Promise<void>
  loadNodeDetail: (runId: string, nodeId: string) => Promise<unknown>
  loadRunBoard?: (runId: string) => Promise<unknown>
}

type ActiveSubscription = {
  generation: number
  unsubscribe: () => void
}

const RECONNECT_DELAYS_MS = [1000, 3000, 8000]
const activeSubscriptions = new Map<string, ActiveSubscription>()
const reconnectAttempts = new Map<string, number>()
const reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>()
const pendingRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>()
let subGenCounter = 0

function clearReconnectTimer(runId: string): void {
  const timer = reconnectTimers.get(runId)
  if (timer) {
    clearTimeout(timer)
    reconnectTimers.delete(runId)
  }
}

export function unsubscribeRunStream(runId: string): void {
  clearReconnectTimer(runId)
  reconnectAttempts.delete(runId)
  const existing = activeSubscriptions.get(runId)
  if (!existing) {
    return
  }
  activeSubscriptions.delete(runId)
  try {
    existing.unsubscribe()
  } catch {
    // Ignore cleanup errors on already-closed streams.
  }
}

export function disposeAllRunStreams(): void {
  for (const timer of pendingRefreshTimers.values()) {
    clearTimeout(timer)
  }
  pendingRefreshTimers.clear()
  for (const runId of Array.from(reconnectTimers.keys())) {
    clearReconnectTimer(runId)
  }
  reconnectAttempts.clear()
  for (const runId of Array.from(activeSubscriptions.keys())) {
    unsubscribeRunStream(runId)
  }
}

export function getActiveSubscriptionCount(): number {
  return activeSubscriptions.size
}

function getDesiredRunIds(state: OrchestratorStoreData): Set<string> {
  const desired = new Set<string>()
  if (!state.consoleOpen) {
    return desired
  }
  if (state.panes.primary.runId) {
    desired.add(state.panes.primary.runId)
  }
  if (state.splitView && state.panes.secondary.runId) {
    desired.add(state.panes.secondary.runId)
  }
  if (state.inspectorTarget?.runId) {
    desired.add(state.inspectorTarget.runId)
  }
  const activeBpRunId = state.selectedBlueprintId
    ? state.activeBlueprintRunIdByBlueprintId[state.selectedBlueprintId]
    : null
  if (activeBpRunId) {
    desired.add(activeBpRunId)
  }
  return desired
}

function scheduleRunListRefresh(bridge: SubscriptionBridge): void {
  if (pendingRefreshTimers.has('__runs__')) {
    return
  }
  const timer = setTimeout(() => {
    pendingRefreshTimers.delete('__runs__')
    void bridge.refreshRuns()
  }, 180)
  pendingRefreshTimers.set('__runs__', timer)
}

function refreshVisibleDetailsForRun(
  runId: string,
  snap: { run: { mode: string }; nodes: { nodeId: string }[] },
  bridge: SubscriptionBridge
): void {
  const state = bridge.getState()
  if (state.inspectorTarget?.runId === runId) {
    void bridge.loadNodeDetail(runId, state.inspectorTarget.nodeId)
  }
  if (snap.run.mode === 'single_chat' && snap.nodes[0]) {
    const mainId = snap.nodes[0].nodeId
    if (state.inspectorTarget?.runId !== runId || state.inspectorTarget.nodeId !== mainId) {
      void bridge.loadNodeDetail(runId, mainId)
    }
  }
}

function scheduleBoundedReconnect(runId: string, bridge: SubscriptionBridge): void {
  if (!getDesiredRunIds(bridge.getState()).has(runId) || reconnectTimers.has(runId)) {
    return
  }
  const attempt = reconnectAttempts.get(runId) ?? 0
  if (attempt >= RECONNECT_DELAYS_MS.length) {
    return
  }
  reconnectAttempts.set(runId, attempt + 1)
  const delay = RECONNECT_DELAYS_MS[attempt]
  const timer = setTimeout(() => {
    reconnectTimers.delete(runId)
    if (!getDesiredRunIds(bridge.getState()).has(runId) || activeSubscriptions.has(runId)) {
      return
    }
    void bridge.loadRunSnapshot(runId, { forceAuthoritative: true }).then((snap) => {
      if (
        !snap ||
        !getDesiredRunIds(bridge.getState()).has(runId) ||
        activeSubscriptions.has(runId)
      ) {
        return
      }
      refreshVisibleDetailsForRun(runId, snap, bridge)
      subscribeRunStream(runId, snap.latestSeq, bridge)
    })
  }, delay)
  reconnectTimers.set(runId, timer)
}

function releaseFailedSubscription(
  runId: string,
  generation: number,
  bridge: SubscriptionBridge
): void {
  const currentSub = activeSubscriptions.get(runId)
  if (!currentSub || currentSub.generation !== generation) {
    return
  }
  activeSubscriptions.delete(runId)
  try {
    currentSub.unsubscribe()
  } catch {
    // Ignore double-close errors from transport.
  }
  scheduleBoundedReconnect(runId, bridge)
}

function subscribeRunStream(runId: string, afterSeq: number, bridge: SubscriptionBridge): void {
  const prevAttempts = reconnectAttempts.get(runId) ?? 0
  unsubscribeRunStream(runId)
  if (prevAttempts > 0) {
    reconnectAttempts.set(runId, prevAttempts)
  }
  subGenCounter += 1
  const generation = subGenCounter
  let disposedEarly = false

  activeSubscriptions.set(runId, {
    generation,
    unsubscribe: () => {
      disposedEarly = true
    }
  })

  void workflowRpcClient
    .subscribeEvents(
      { runId, afterSeq, includeLogs: true },
      {
        onEvent: (event) => {
          const currentSub = activeSubscriptions.get(runId)
          if (!currentSub || currentSub.generation !== generation) {
            return
          }
          reconnectAttempts.delete(runId)
          const existingBundle = bridge.getState().snapshotsByRunId[runId]
          if (!existingBundle) {
            return
          }
          const outcome = applyWorkflowEventToBundle(existingBundle, event)
          if (outcome.cursorExpired) {
            void bridge.loadRunSnapshot(runId, { forceAuthoritative: true }).then((snap) => {
              const stillActive = activeSubscriptions.get(runId)
              if (snap && stillActive && stillActive.generation === generation) {
                refreshVisibleDetailsForRun(runId, snap, bridge)
                subscribeRunStream(runId, snap.latestSeq, bridge)
              }
            })
            return
          }
          bridge.setBundle(runId, outcome.bundle)
          if (outcome.shouldRefreshSnapshot) {
            void bridge.loadRunSnapshot(runId, { forceAuthoritative: true })
          }
          if (outcome.shouldRefreshRunList) {
            scheduleRunListRefresh(bridge)
          }
          if (outcome.shouldRefreshBoard) {
            void bridge.loadRunBoard?.(runId)
          }
          if (outcome.detailRefreshNodeId) {
            const state = bridge.getState()
            const isVisibleRun =
              state.panes.primary.runId === runId ||
              (state.splitView && state.panes.secondary.runId === runId)
            const isInspected =
              state.inspectorTarget?.runId === runId &&
              state.inspectorTarget.nodeId === outcome.detailRefreshNodeId
            if (isInspected || isVisibleRun) {
              void bridge.loadNodeDetail(runId, outcome.detailRefreshNodeId)
            }
          }
        },
        onError: () => releaseFailedSubscription(runId, generation, bridge),
        onClose: () => releaseFailedSubscription(runId, generation, bridge)
      }
    )
    .then((handle) => {
      const currentSub = activeSubscriptions.get(runId)
      if (disposedEarly || !currentSub || currentSub.generation !== generation) {
        handle.unsubscribe()
        return
      }
      activeSubscriptions.set(runId, { generation, unsubscribe: handle.unsubscribe })
    })
    .catch(() => releaseFailedSubscription(runId, generation, bridge))
}

export function syncDesiredRunStreams(bridge: SubscriptionBridge): void {
  const state = bridge.getState()
  const desired = getDesiredRunIds(state)
  for (const existingRunId of Array.from(activeSubscriptions.keys())) {
    if (!desired.has(existingRunId)) {
      unsubscribeRunStream(existingRunId)
    }
  }
  for (const runId of Array.from(reconnectTimers.keys())) {
    if (!desired.has(runId)) {
      clearReconnectTimer(runId)
      reconnectAttempts.delete(runId)
    }
  }
  for (const runId of desired) {
    if (!activeSubscriptions.has(runId)) {
      const lastSeq = state.snapshotsByRunId[runId]?.lastSeq ?? 0
      subscribeRunStream(runId, lastSeq, bridge)
    }
  }
}
