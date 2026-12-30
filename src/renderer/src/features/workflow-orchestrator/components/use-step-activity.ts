import { useState } from 'react'
import {
  classifyStepActivity,
  formatSilenceWarning,
  formatStepActivityLine,
  nextStepClock,
  type StepClock
} from '../../../../../shared/workflow/step-activity'

export function useStepActivity(
  chunks: readonly string[],
  running: boolean,
  nowMs: number
): { line: string; warning: string | null } {
  const activity = classifyStepActivity(chunks)
  const token = `${chunks.length}:${chunks.at(-1) ?? ''}`
  const [clock, setClock] = useState<StepClock>(() => ({
    key: activity.key,
    token,
    stepStartedAtMs: nowMs,
    lastEventAtMs: nowMs
  }))
  const current =
    clock.key === activity.key && clock.token === token
      ? clock
      : {
          key: activity.key,
          token,
          stepStartedAtMs: clock.key === activity.key ? clock.stepStartedAtMs : nowMs,
          lastEventAtMs: nowMs
        }
  if (current !== clock) {
    setClock(current)
  }
  const snapshot = nextStepClock(current, {
    key: activity.key,
    token,
    nowMs,
    running
  })
  return {
    line: formatStepActivityLine(activity.label, snapshot.stepElapsedMs),
    warning: snapshot.silentWarning ? formatSilenceWarning(snapshot.silentMs) : null
  }
}
