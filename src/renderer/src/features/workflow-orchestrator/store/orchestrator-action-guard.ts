import type { OrchestratorStore } from './orchestrator-types'

export function createOrchestratorActionGuard(
  get: () => OrchestratorStore,
  set: (update: (state: OrchestratorStore) => Partial<OrchestratorStore>) => void
): {
  releaseActionGuard: (key: string) => void
  withActionGuard: (key: string, fn: () => Promise<boolean>) => Promise<boolean>
} {
  const actionGuardOwners = new Map<string, number>()
  let actionGuardSeq = 0
  const releaseActionGuard = (key: string): void => {
    actionGuardOwners.delete(key)
    set((state) => {
      if (!state.inFlightActions[key]) {
        return state
      }
      const next = { ...state.inFlightActions }
      delete next[key]
      return { inFlightActions: next }
    })
  }
  const withActionGuard = async (key: string, fn: () => Promise<boolean>): Promise<boolean> => {
    if (get().inFlightActions[key]) {
      return false
    }
    const owner = ++actionGuardSeq
    actionGuardOwners.set(key, owner)
    set((state) => ({ inFlightActions: { ...state.inFlightActions, [key]: true } }))
    try {
      return await fn()
    } finally {
      if (actionGuardOwners.get(key) === owner) {
        actionGuardOwners.delete(key)
        set((state) => {
          const next = { ...state.inFlightActions }
          delete next[key]
          return { inFlightActions: next }
        })
      }
    }
  }
  return { releaseActionGuard, withActionGuard }
}
