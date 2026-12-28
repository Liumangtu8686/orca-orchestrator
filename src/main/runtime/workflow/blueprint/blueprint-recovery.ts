import type { WorkflowEventRecord } from '#shared/workflow/workflow-types'
import type { WorkflowEngine } from '../engine/workflow-engine'
import { saveBlueprintState } from './blueprint-scheduler'

export async function recoverBlueprintRuns(engine: WorkflowEngine): Promise<void> {
  for (const run of engine.db.listRuns()) {
    const state = run.blueprintState
    if (!state || run.state === 'Cancelled' || run.state === 'Completed') {
      continue
    }
    if (state.pendingReject || state.transitioning) {
      const now = new Date().toISOString()
      const events: WorkflowEventRecord[] = []
      engine.db.transaction(() => {
        state.circuitBreaker = {
          nodeId:
            state.pendingReject?.fromNodeId ??
            state.circuitBreaker?.nodeId ??
            run.spec.nodes[0].nodeId,
          reason:
            'Process teardown was interrupted by runtime restart; cancel this run before retrying.',
          createdAt: now
        }
        const node = engine.db.getNode(run.runId, state.circuitBreaker.nodeId)!
        const previous = node.status
        node.status = 'WaitingApproval'
        node.activeExecutionId = null
        node.pendingRunIntent = 'none'
        state.pendingReject = null
        state.transitioning = false
        engine.recordStatusTransition(
          node,
          previous,
          'blueprint_recovery_confirmation',
          now,
          events
        )
        saveBlueprintState(engine, run.runId, state, now, events)
      })
      engine.broadcastEvents(events)
    }
    if (!engine.db.listNodes(run.runId).some((node) => node.status === 'Error')) {
      await engine.pumpScheduler(run.runId)
    }
  }
}
