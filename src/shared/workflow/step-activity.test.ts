import { describe, expect, it } from 'vitest'
import {
  classifyStepActivity,
  formatSilenceWarning,
  formatStepActivityLine,
  nextStepClock,
  STEP_SILENCE_WARNING_MS
} from './step-activity'

describe('step activity', () => {
  it('labels the current action and resets the step clock when the action changes', () => {
    expect(formatStepActivityLine('思考中', 28_000)).toBe('思考中 · 28s')
    expect(formatStepActivityLine('执行 shell: …', 75_000)).toBe('执行 shell: … · 1m15s')
    expect(formatStepActivityLine('调用工具 reference_to_video', 124_000)).toBe(
      '调用工具 reference_to_video · 2m04s'
    )
    expect(classifyStepActivity(['{"event":"thinking","text":"想"}']).label).toBe('思考中')
    expect(classifyStepActivity(['{"event":"tool_call","name":"shell"}']).label).toBe(
      '执行 shell: …'
    )
    expect(classifyStepActivity(['{"event":"tool_call","name":"reference_to_video"}']).label).toBe(
      '调用工具 reference_to_video'
    )

    const thinking = nextStepClock(null, {
      key: 'thinking',
      token: '1',
      nowMs: 1_000,
      running: true
    })
    const still = nextStepClock(thinking, {
      key: 'thinking',
      token: '1',
      nowMs: 29_000,
      running: true
    })
    expect(still.stepElapsedMs).toBe(28_000)
    const tool = nextStepClock(still, {
      key: 'tool:reference_to_video',
      token: '2',
      nowMs: 30_000,
      running: true
    })
    expect(tool.stepElapsedMs).toBe(0)
    expect(tool.silentWarning).toBe(false)
  })

  it('warns after three quiet minutes and does not describe a forced stop', () => {
    const started = nextStepClock(null, {
      key: 'tool:reference_to_video',
      token: '1',
      nowMs: 0,
      running: true
    })
    const quiet = nextStepClock(started, {
      key: 'tool:reference_to_video',
      token: '1',
      nowMs: STEP_SILENCE_WARNING_MS,
      running: true
    })
    expect(quiet.silentWarning).toBe(true)
    expect(formatSilenceWarning(quiet.silentMs)).toBe('已静默 3m，可能无响应，可手动停止')
    expect(formatSilenceWarning(quiet.silentMs - 1)).toBeNull()
    expect(quiet).not.toHaveProperty('terminate')
  })
})
