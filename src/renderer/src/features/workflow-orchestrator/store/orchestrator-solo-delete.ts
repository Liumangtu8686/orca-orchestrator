import type { StoreApi } from 'zustand'
import type { WorkflowErrorCode } from '../../../../../shared/workflow/workflow-types'
import { workflowRpcClient } from '../rpc/workflow-rpc-client'
import { holdSoloThreadDelete, releaseSoloThreadDelete } from './orchestrator-optimistic-deletes'
import { dropOrchestratorSoloSubscription } from './orchestrator-structured-solo-client'
import type { OrchestratorNotice, OrchestratorStore } from './orchestrator-types'

type SoloDeleteDeps = {
  get: StoreApi<OrchestratorStore>['getState']
  set: StoreApi<OrchestratorStore>['setState']
  makeNotice: (
    tone: OrchestratorNotice['tone'],
    text: string,
    code?: WorkflowErrorCode
  ) => OrchestratorNotice
  syncStreams: () => void
}

function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) {
    return record
  }
  const next = { ...record }
  delete next[key]
  return next
}

function neighborSoloThreadId(
  items: readonly { threadId: string | null }[],
  threadId: string
): string | null {
  const index = items.findIndex((item) => item.threadId === threadId)
  if (index === -1) {
    return null
  }
  for (let cursor = index + 1; cursor < items.length; cursor += 1) {
    const id = items[cursor]?.threadId
    if (id && id !== threadId) {
      return id
    }
  }
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const id = items[cursor]?.threadId
    if (id && id !== threadId) {
      return id
    }
  }
  return null
}

function retargetSoloPane(
  pane: OrchestratorStore['panes']['primary'],
  threadId: string,
  neighborId: string | null
): OrchestratorStore['panes']['primary'] {
  if (pane.soloThreadId !== threadId) {
    return pane
  }
  return { ...pane, soloThreadId: neighborId }
}

function restoreSoloPane(
  current: OrchestratorStore['panes']['primary'],
  previous: OrchestratorStore['panes']['primary'],
  threadId: string,
  neighborId: string | null
): OrchestratorStore['panes']['primary'] {
  if (previous.soloThreadId !== threadId) {
    return current
  }
  const stillOnReplacement = neighborId
    ? current.soloThreadId === neighborId
    : current.soloThreadId === null
  return stillOnReplacement ? previous : current
}

function mergeSoloThreads(
  current: OrchestratorStore['soloThreads'],
  removed: OrchestratorStore['soloThreads']
): OrchestratorStore['soloThreads'] {
  const seen = new Set(current.map((item) => item.id))
  const next = current.slice()
  for (const item of removed) {
    if (!seen.has(item.id)) {
      next.push(item)
    }
  }
  return next
}

export async function deleteSoloThreadNow(
  threadId: string,
  deps: SoloDeleteDeps
): Promise<boolean> {
  const { get, set, makeNotice, syncStreams } = deps
  const before = get()
  const removed = before.soloThreads.filter((item) => item.threadId === threadId)
  const neighborId = neighborSoloThreadId(before.soloThreads, threadId)
  const panesBefore = {
    primary: before.panes.primary,
    secondary: before.panes.secondary
  }
  holdSoloThreadDelete(threadId)
  dropOrchestratorSoloSubscription(threadId)
  set((state) => ({
    soloThreads: state.soloThreads.filter((item) => item.threadId !== threadId),
    soloSnapshotsByThreadId: omitKey(state.soloSnapshotsByThreadId, threadId),
    soloLastSeqByThreadId: omitKey(state.soloLastSeqByThreadId, threadId),
    panes: {
      primary: retargetSoloPane(state.panes.primary, threadId, neighborId),
      secondary: retargetSoloPane(state.panes.secondary, threadId, neighborId)
    }
  }))
  if (neighborId && panesBefore.primary.soloThreadId === threadId) {
    void get().loadSoloThread(neighborId)
  }
  if (neighborId && panesBefore.secondary.soloThreadId === threadId) {
    void get().loadSoloThread(neighborId)
  }
  syncStreams()

  const restore = (message: string, code?: WorkflowErrorCode): void => {
    releaseSoloThreadDelete(threadId)
    const previousSnapshot = before.soloSnapshotsByThreadId[threadId]
    const previousSeq = before.soloLastSeqByThreadId[threadId]
    set((state) => ({
      soloThreads: mergeSoloThreads(state.soloThreads, removed),
      soloSnapshotsByThreadId: previousSnapshot
        ? { ...state.soloSnapshotsByThreadId, [threadId]: previousSnapshot }
        : state.soloSnapshotsByThreadId,
      soloLastSeqByThreadId:
        previousSeq === undefined
          ? state.soloLastSeqByThreadId
          : { ...state.soloLastSeqByThreadId, [threadId]: previousSeq },
      panes: {
        primary: restoreSoloPane(state.panes.primary, panesBefore.primary, threadId, neighborId),
        secondary: restoreSoloPane(
          state.panes.secondary,
          panesBefore.secondary,
          threadId,
          neighborId
        )
      },
      notice: makeNotice('error', message, code)
    }))
  }

  try {
    const res = await workflowRpcClient.deleteSoloThread({ threadId })
    if (!res.ok) {
      restore(res.message, res.code)
      return false
    }
  } catch (err) {
    restore(err instanceof Error ? err.message : '删除会话失败')
    return false
  }
  return true
}
