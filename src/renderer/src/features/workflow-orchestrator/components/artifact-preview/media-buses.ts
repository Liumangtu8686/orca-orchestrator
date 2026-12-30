import { useSyncExternalStore } from 'react'

type Bus = {
  activeId: string | null
  listeners: Set<() => void>
}

function createBus(): Bus & {
  claim: (id: string) => void
  release: (id: string) => void
  reset: () => void
  subscribe: (listener: () => void) => () => void
  get: () => string | null
} {
  const bus: Bus = { activeId: null, listeners: new Set() }
  const emit = (): void => {
    for (const listener of bus.listeners) {
      listener()
    }
  }
  return {
    ...bus,
    get listeners() {
      return bus.listeners
    },
    get activeId() {
      return bus.activeId
    },
    claim(id: string) {
      bus.activeId = id
      emit()
    },
    release(id: string) {
      if (bus.activeId === id) {
        bus.activeId = null
        emit()
      }
    },
    reset() {
      bus.activeId = null
      emit()
    },
    subscribe(listener: () => void) {
      bus.listeners.add(listener)
      return () => {
        bus.listeners.delete(listener)
      }
    },
    get() {
      return bus.activeId
    }
  }
}

const audioBus = createBus()
const videoBus = createBus()

export function claimAudio(id: string): void {
  audioBus.claim(id)
}

export function releaseAudio(id: string): void {
  audioBus.release(id)
}

export function resetAudioBus(): void {
  audioBus.reset()
}

export function claimVideo(id: string): void {
  videoBus.claim(id)
}

export function releaseVideo(id: string): void {
  videoBus.release(id)
}

export function resetVideoBus(): void {
  videoBus.reset()
}

export function useActiveAudioId(): string | null {
  return useSyncExternalStore(audioBus.subscribe, audioBus.get, audioBus.get)
}

export function useActiveVideoId(): string | null {
  return useSyncExternalStore(videoBus.subscribe, videoBus.get, videoBus.get)
}
