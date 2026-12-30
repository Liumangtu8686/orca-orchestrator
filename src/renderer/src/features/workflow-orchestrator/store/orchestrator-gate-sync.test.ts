import { describe, expect, it } from 'vitest'
import type { WorkflowRunSnapshot } from '../../../../../shared/workflow/workflow-types'
import {
  blueprintRunsGeneration,
  invalidateBlueprintRuns,
  nextBlueprintRunsGeneration
} from './orchestrator-blueprint-run-generation'
import {
  GATE_NOT_PERSISTED_MESSAGE,
  approvePersisted,
  patchBlueprintRunFromSnapshot
} from './orchestrator-gate-sync'
import type { OrchestratorStore } from './orchestrator-types'

describe('gate approve re-read', () => {
  it('treats a missing snapshot or a still-waiting gate as not persisted', () => {
    expect(approvePersisted(null, 'approve_gate')).toBe(false)
    expect(
      approvePersisted(
        { nodes: [{ nodeId: 'approve_gate', status: 'WaitingApproval' }] },
        'approve_gate'
      )
    ).toBe(false)
    expect(
      approvePersisted({ nodes: [{ nodeId: 'approve_gate', status: 'Done' }] }, 'approve_gate')
    ).toBe(true)
    expect(GATE_NOT_PERSISTED_MESSAGE).toContain('直接删除')
  })

  it('patches the blueprint run list from the authoritative snapshot', () => {
    const snapshot = {
      run: { state: 'Completed' },
      nodes: [{ status: 'Done' }]
    } as WorkflowRunSnapshot
    const state = {
      blueprintRunsByBlueprintId: {
        blueprint_development: [
          {
            runId: 'run_approved01',
            state: 'Running',
            waitingGateCount: 1,
            waitingApprovalCount: 1,
            runningNodeCount: 0,
            waitingUserReply: false
          }
        ]
      }
    } as unknown as Pick<OrchestratorStore, 'blueprintRunsByBlueprintId'>
    const patch = patchBlueprintRunFromSnapshot(state, 'run_approved01', snapshot)
    expect(patch?.blueprintRunsByBlueprintId?.blueprint_development?.[0]).toMatchObject({
      state: 'Completed',
      waitingGateCount: 0,
      waitingApprovalCount: 0
    })
  })

  it('drops a stale blueprint run list response after a newer read or delete', () => {
    const blueprintId = 'blueprint_generation_guard'
    const first = nextBlueprintRunsGeneration(blueprintId)
    invalidateBlueprintRuns(blueprintId)
    expect(blueprintRunsGeneration(blueprintId)).not.toBe(first)
    const second = nextBlueprintRunsGeneration(blueprintId)
    expect(blueprintRunsGeneration(blueprintId)).toBe(second)
  })
})
