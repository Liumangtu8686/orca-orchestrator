import { describe, expect, it } from 'vitest'
import { showHeaderBackToEdit } from './blueprint-header-back'

describe('showHeaderBackToEdit', () => {
  const waiting = [{ status: 'WaitingApproval', approvalPhase: null }]
  const running = [{ status: 'Running', approvalPhase: null }]

  it('keeps the header control only while a human gate owns the bottom bar', () => {
    expect(showHeaderBackToEdit('run_live', waiting)).toBe(true)
    expect(showHeaderBackToEdit('run_live', running)).toBe(false)
    expect(showHeaderBackToEdit('run_history', waiting)).toBe(false)
    expect(showHeaderBackToEdit('edit', waiting)).toBe(false)
  })
})
