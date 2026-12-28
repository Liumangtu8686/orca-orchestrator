import type {
  WorkflowRunRecord,
  NodeRuntimeRecord,
  WorkflowEventRecord
} from '#shared/workflow/workflow-types'
import type { WorkflowEngine } from './workflow-engine'
import { arePredecessorsSettled, findNodeSpec } from './workflow-graph-helpers'
import { blueprintNodeAdmissible } from '../blueprint/blueprint-scheduler'

export function queueReadyNodes(
  engine: WorkflowEngine,
  run: WorkflowRunRecord,
  nodes: NodeRuntimeRecord[],
  nodeMap: Map<string, NodeRuntimeRecord>,
  now: string,
  emitted: WorkflowEventRecord[]
): void {
  const runId = run.runId
  for (const node of nodes) {
    if (
      node.status !== 'Idle' ||
      node.pendingRunIntent !== 'none' ||
      !blueprintNodeAdmissible(run, node.nodeId) ||
      engine.isNodeSealed(runId, node.nodeId)
    ) {
      continue
    }
    if (!arePredecessorsSettled(run.spec.edges, node.nodeId, nodeMap)) {
      continue
    }
    const spec = findNodeSpec(run, node.nodeId)
    if (!spec) {
      continue
    }
    if (spec.approvalPolicy === 'before_run' || spec.approvalPolicy === 'both') {
      node.status = 'WaitingApproval'
      node.approvalPhase = 'pre_run'
      engine.recordStatusTransition(node, 'Idle', 'deps_ready_pre_run_approval', now, emitted)
    } else {
      node.pendingRunIntent = 'queued_start'
      engine.db.upsertNode(node, now)
    }
  }
}
