import { displayToolName } from './tool-display-name'
import { readWorkflowChunk } from './workflow-stream-channels'

export const STEP_SILENCE_WARNING_MS = 180_000

const SHELL_TOOLS = new Set(['shell', 'bash', 'powershell', 'cmd', 'execute'])

export type StepActivityKey = {
  key: string
  label: string
}

export type StepClock = {
  key: string
  token: string
  stepStartedAtMs: number
  lastEventAtMs: number
}

export type StepClockSnapshot = StepClock & {
  stepElapsedMs: number
  silentMs: number
  silentWarning: boolean
}

export function toolActionLabel(name: string): string {
  const shown = displayToolName(name)
  const key = name.trim().toLowerCase()
  if (SHELL_TOOLS.has(key)) {
    return '执行 shell: …'
  }
  return `调用工具 ${shown}`
}

export function classifyStepActivity(chunks: readonly string[]): StepActivityKey {
  for (let index = chunks.length - 1; index >= 0; index -= 1) {
    const read = readWorkflowChunk(chunks[index] ?? '')
    if (read.kind === 'tool') {
      return { key: `tool:${read.name}`, label: toolActionLabel(read.name) }
    }
    if (read.kind === 'thinking') {
      return { key: 'thinking', label: '思考中' }
    }
    if (read.kind === 'text' && read.text.length > 0) {
      return { key: 'writing', label: '思考中' }
    }
  }
  return { key: 'wait', label: '等待执行器返回' }
}

export function formatStepElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000))
  if (sec < 60) {
    return `${sec}s`
  }
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return `${min}m${rem.toString().padStart(2, '0')}s`
}

export function formatStepActivityLine(label: string, elapsedMs: number): string {
  return `${label} · ${formatStepElapsed(elapsedMs)}`
}

export function formatSilenceWarning(silentMs: number): string | null {
  if (silentMs < STEP_SILENCE_WARNING_MS) {
    return null
  }
  const minutes = Math.max(3, Math.floor(silentMs / 60_000))
  return `已静默 ${minutes}m，可能无响应，可手动停止`
}

/** Advances the step clock. Silence only raises a warning; it never stops the process. */
export function nextStepClock(
  previous: StepClock | null,
  args: { key: string; token: string; nowMs: number; running: boolean }
): StepClockSnapshot {
  const keyChanged = !previous || previous.key !== args.key
  const tokenChanged = !previous || previous.token !== args.token
  const stepStartedAtMs = keyChanged ? args.nowMs : previous.stepStartedAtMs
  const lastEventAtMs = keyChanged || tokenChanged ? args.nowMs : previous.lastEventAtMs
  const stepElapsedMs = Math.max(0, args.nowMs - stepStartedAtMs)
  const silentMs = Math.max(0, args.nowMs - lastEventAtMs)
  return {
    key: args.key,
    token: args.token,
    stepStartedAtMs,
    lastEventAtMs,
    stepElapsedMs,
    silentMs,
    silentWarning: args.running && silentMs >= STEP_SILENCE_WARNING_MS
  }
}
