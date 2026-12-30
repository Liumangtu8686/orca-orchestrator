import { spawnSync, type ChildProcess } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import type { ProcessExitProof } from './cli-adapter-types'

export type WindowsJobLike = {
  readonly assignedBeforeRun: boolean
  spawnContained(spec: ProcessSpec): ChildProcess
  terminate(): boolean
}

type WindowsJobCtor = { create(): WindowsJobLike | null }

let cachedJobCtor: WindowsJobCtor | null | undefined

export function spawnContainedChild(processSpec: ProcessSpec): {
  child: ChildProcess
  job: WindowsJobLike | null
  containment: 'windows_job' | 'best_effort'
} {
  const cachedJobCtor = getCachedWindowsJobCtor()
  if (process.platform === 'win32' && cachedJobCtor) {
    try {
      const job = cachedJobCtor.create()
      if (job) {
        return {
          child: job.spawnContained(processSpec),
          job,
          containment: job.assignedBeforeRun ? 'windows_job' : 'best_effort'
        }
      }
      return { child: spawnProcess(processSpec), job: null, containment: 'best_effort' }
    } catch {
      return { child: spawnProcess(processSpec), job: null, containment: 'best_effort' }
    }
  }
  return { child: spawnProcess(processSpec), job: null, containment: 'best_effort' }
}

export function getCachedWindowsJobCtor(): WindowsJobCtor | null {
  return cachedJobCtor ?? null
}

export async function resolveWindowsJobCtor(): Promise<WindowsJobCtor | null> {
  if (cachedJobCtor !== undefined) {
    return cachedJobCtor
  }
  if (process.platform !== 'win32') {
    cachedJobCtor = null
    return null
  }
  try {
    const mod = await import('../../../windows/windows-kill-on-close-job')
    cachedJobCtor = (mod.WindowsKillOnCloseJob as WindowsJobCtor | undefined) ?? null
  } catch {
    cachedJobCtor = null
  }
  return cachedJobCtor
}

export const MAX_LOG_CHUNK_BYTES = 32 * 1024
export const TAIL_LIMIT_CHARS = 8192

export function splitUtf8Chunks(text: string, maxBytes = MAX_LOG_CHUNK_BYTES): string[] {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return [text]
  }
  const chunks: string[] = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + maxBytes)
    while (end > start && Buffer.byteLength(text.slice(start, end), 'utf8') > maxBytes) {
      end -= Math.max(1, Math.floor((end - start) / 4))
    }
    chunks.push(text.slice(start, end))
    start = end
  }
  return chunks
}

export function appendTail(current: string, addition: string, limit = TAIL_LIMIT_CHARS): string {
  const combined = current + addition
  return combined.length <= limit ? combined : combined.slice(-limit)
}

export function readWindowsProxyEnv(baseEnv: NodeJS.ProcessEnv): Record<string, string> {
  const merged: Record<string, string> = {}
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v !== undefined) {
      merged[k] = v
    }
  }
  merged.NO_COLOR = merged.NO_COLOR ?? '1'
  merged.CI = merged.CI ?? 'true'
  return merged
}

export function killTreeFallback(pid: number, rootAlreadyClosed: boolean): ProcessExitProof {
  if (rootAlreadyClosed) {
    // Once root exited without a Windows Job, descendants may have been reparented and cannot be proven dead.
    return 'unproven'
  }
  if (process.platform === 'win32') {
    const res = spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], {
      stdio: 'ignore',
      windowsHide: true
    })
    return res.status === 0 ? 'verified_tree_taskkill' : 'unproven'
  }
  try {
    process.kill(-pid, 'SIGKILL')
    return 'verified_tree_taskkill'
  } catch {
    return 'unproven'
  }
}

export function isStructuredProtocolJsonObject(trimmed: string): boolean {
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    return false
  }
  try {
    const obj = JSON.parse(trimmed) as unknown
    return Boolean(
      obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      ('session_id' in obj ||
        'thread_id' in obj ||
        'type' in obj ||
        'subtype' in obj ||
        'event' in obj ||
        'item' in obj)
    )
  } catch {
    return false
  }
}

export function emitLogText(
  onLogChunk: (stream: 'stdout' | 'stderr' | 'structured', chunk: string) => void,
  stream: 'stdout' | 'stderr' | 'structured',
  text: string
): void {
  for (const part of splitUtf8Chunks(text)) {
    onLogChunk(stream, part)
  }
}

export function stepMarkdownFence(
  current: { char: string; len: number } | null,
  trimmedLine: string
): { next: { char: string; len: number } | null; toggled: boolean } {
  const m = /^(`{3,}|~{3,})(.*)$/.exec(trimmedLine)
  if (!m) {
    return { next: current, toggled: false }
  }
  const marker = m[1]
  const rest = m[2].trim()
  if (!current) {
    return { next: { char: marker[0], len: marker.length }, toggled: true }
  }
  if (marker[0] === current.char && marker.length >= current.len && rest === '') {
    return { next: null, toggled: true }
  }
  return { next: current, toggled: false }
}
