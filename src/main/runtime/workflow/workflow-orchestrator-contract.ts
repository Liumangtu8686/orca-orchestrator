import type { RuntimeHost } from '../construction/runtime-host-contract'
import type { WorkflowControlService } from './engine/workflow-control-service'
import type { WorkflowEngine } from './engine/workflow-engine'

export type WorkflowOrchestrator = {
  getWorkflowControl(): Promise<WorkflowControlService>
  getWorkflowEngine(): Promise<WorkflowEngine>
  disposeWorkflowOrchestrator(): void
}

export type WorkflowOrchestratorDeps = {
  host: RuntimeHost
}

export const WORKFLOW_ORCHESTRATOR_API = [
  'getWorkflowControl',
  'getWorkflowEngine',
  'disposeWorkflowOrchestrator'
] as const satisfies readonly (keyof WorkflowOrchestrator)[]
