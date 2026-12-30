import { describe, expect, it } from 'vitest'
import { resolveCliKillDelayMs } from './cli-kill-delay'

describe('cli kill delay', () => {
  it('does not kill a live node at the 5 minute turn timeout', () => {
    const nowMs = 1_000
    const turnTimeoutMs = 300_000
    const hardDeadlineMs = nowMs + 1_800_000
    expect(
      resolveCliKillDelayMs({
        nowMs,
        turnTimeoutMs,
        hardDeadlineMs,
        armTurnTimeout: false
      })
    ).toBe(1_800_000)
    expect(
      resolveCliKillDelayMs({
        nowMs,
        turnTimeoutMs,
        hardDeadlineMs,
        armTurnTimeout: true
      })
    ).toBe(300_000)
  })
})
