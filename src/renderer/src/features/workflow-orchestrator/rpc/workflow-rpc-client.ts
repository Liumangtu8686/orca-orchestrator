import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { WorkflowRpcResults } from '../../../../../shared/rpc-contract/workflow/workflow-rpc-results'
import type { RpcSendParams } from '../../../../../shared/rpc-contract/rpc-send-params'
import type { WorkflowEventRecord } from '../../../../../shared/workflow/workflow-types'

export type WorkflowRpcMethod = keyof WorkflowRpcResults

export type WorkflowEventsSubscribeInput = {
  runId: string
  afterSeq?: number
  includeLogs?: boolean
}

export type WorkflowEventSubscriptionHandlers = {
  onEvent: (event: WorkflowEventRecord) => void
  onError: (error: unknown) => void
  onClose: () => void
}

export type WorkflowRpcTransport = {
  call: <M extends WorkflowRpcMethod>(
    method: M,
    params: RpcSendParams<M>
  ) => Promise<WorkflowRpcResults[M]>
  subscribeEvents: (
    params: WorkflowEventsSubscribeInput,
    handlers: WorkflowEventSubscriptionHandlers
  ) => Promise<{ unsubscribe: () => void }>
  /** Kept optional so older test doubles still typecheck. Live solo traffic uses agentSession.subscribe. */
  subscribeSoloEvents?: (
    params: { threadId: string; afterSeq?: number },
    handlers: {
      onEvent: (event: unknown) => void
      onError: (error: unknown) => void
      onClose: () => void
    }
  ) => Promise<{ unsubscribe: () => void }>
}

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

function isWorkflowEventRecord(value: unknown): value is WorkflowEventRecord {
  if (!value || typeof value !== 'object') {
    return false
  }
  const rec = value as Record<string, unknown>
  return (
    typeof rec.seq === 'number' &&
    typeof rec.runId === 'string' &&
    typeof rec.type === 'string' &&
    typeof rec.payload === 'object' &&
    rec.payload !== null
  )
}

const defaultTransport: WorkflowRpcTransport = {
  call: async <M extends WorkflowRpcMethod>(
    method: M,
    params: RpcSendParams<M>
  ): Promise<WorkflowRpcResults[M]> => {
    // All 16 request/response workflow RPCs run over Orca's local runtime target.
    return await (
      callRuntimeRpc as (
        target: RuntimeClientTarget,
        m: M,
        p: RpcSendParams<M>
      ) => Promise<WorkflowRpcResults[M]>
    )(LOCAL_TARGET, method, params)
  },
  subscribeEvents: async (params, handlers) => {
    return await subscribeRuntimeRpc(LOCAL_TARGET, 'workflow.events.subscribe', params, {
      onEvent: (result) => {
        if (isWorkflowEventRecord(result)) {
          handlers.onEvent(result)
        }
      },
      onError: handlers.onError,
      onClose: handlers.onClose
    })
  }
}

let activeTransport: WorkflowRpcTransport = defaultTransport

export function setWorkflowRpcTransport(transport: WorkflowRpcTransport | null): void {
  activeTransport = transport ?? defaultTransport
}

let keyCounter = 0

export function createIdempotencyKey(prefix: string): string {
  keyCounter += 1
  const randomPart = createNonSecureContextUuid().replaceAll('-', '').slice(0, 12)
  return `${prefix}_${Date.now().toString(36)}_${keyCounter}_${randomPart}`
}

export const workflowRpcClient = {
  createRun: (params: RpcSendParams<'workflow.run.create'>) =>
    activeTransport.call('workflow.run.create', params),
  startRun: (params: RpcSendParams<'workflow.run.start'>) =>
    activeTransport.call('workflow.run.start', params),
  readSnapshot: (params: RpcSendParams<'workflow.run.readSnapshot'>) =>
    activeTransport.call('workflow.run.readSnapshot', params),
  listRuns: (params: RpcSendParams<'workflow.run.list'> = {}) =>
    activeTransport.call('workflow.run.list', params),
  deleteRun: (params: RpcSendParams<'workflow.run.delete'>) =>
    activeTransport.call('workflow.run.delete', params),
  cancelRun: (params: RpcSendParams<'workflow.run.cancel'>) =>
    activeTransport.call('workflow.run.cancel', params),
  applyResult: (params: RpcSendParams<'workflow.run.applyResult'>) =>
    activeTransport.call('workflow.run.applyResult', params),
  listClis: (params: RpcSendParams<'workflow.cli.list'> = {}) =>
    activeTransport.call('workflow.cli.list', params),
  readNodeDetail: (params: RpcSendParams<'workflow.node.readDetail'>) =>
    activeTransport.call('workflow.node.readDetail', params),
  approveNode: (params: RpcSendParams<'workflow.node.approve'>) =>
    activeTransport.call('workflow.node.approve', params),
  pauseNode: (params: RpcSendParams<'workflow.node.pause'>) =>
    activeTransport.call('workflow.node.pause', params),
  resumeNode: (params: RpcSendParams<'workflow.node.resume'>) =>
    activeTransport.call('workflow.node.resume', params),
  forceExecuteNode: (params: RpcSendParams<'workflow.node.forceExecute'>) =>
    activeTransport.call('workflow.node.forceExecute', params),
  skipNode: (params: RpcSendParams<'workflow.node.skip'>) =>
    activeTransport.call('workflow.node.skip', params),
  retryNode: (params: RpcSendParams<'workflow.node.retry'>) =>
    activeTransport.call('workflow.node.retry', params),
  updateNodeConfig: (params: RpcSendParams<'workflow.node.updateConfig'>) =>
    activeTransport.call('workflow.node.updateConfig', params),
  injectPrompt: (params: RpcSendParams<'workflow.node.injectPrompt'>) =>
    activeTransport.call('workflow.node.injectPrompt', params),
  sendChatMessage: (params: RpcSendParams<'workflow.chat.sendMessage'>) =>
    activeTransport.call('workflow.chat.sendMessage', params),
  listTemplates: () => activeTransport.call('workflow.template.list', {}),
  saveTemplate: (params: RpcSendParams<'workflow.template.save'>) =>
    activeTransport.call('workflow.template.save', params),
  deleteTemplate: (params: RpcSendParams<'workflow.template.delete'>) =>
    activeTransport.call('workflow.template.delete', params),
  generatePlan: (params: RpcSendParams<'workflow.plan.generate'>) =>
    activeTransport.call('workflow.plan.generate', params),
  cancelPlan: (params: RpcSendParams<'workflow.plan.cancel'>) =>
    activeTransport.call('workflow.plan.cancel', params),
  getPlannerModelPref: () => activeTransport.call('workflow.prefs.getPlannerModel', {}),
  setPlannerModelPref: (params: RpcSendParams<'workflow.prefs.setPlannerModel'>) =>
    activeTransport.call('workflow.prefs.setPlannerModel', params),
  listSkills: (params: RpcSendParams<'workflow.skills.list'> = {}) =>
    activeTransport.call('workflow.skills.list', params),
  getRunBoard: (params: RpcSendParams<'workflow.run.getBoard'>) =>
    activeTransport.call('workflow.run.getBoard', params),
  appendBoardEntry: (params: RpcSendParams<'workflow.run.appendBoardEntry'>) =>
    activeTransport.call('workflow.run.appendBoardEntry', params),
  updateBoardEntry: (params: RpcSendParams<'workflow.run.updateBoardEntry'>) =>
    activeTransport.call('workflow.run.updateBoardEntry', params),
  compactChatContext: (params: RpcSendParams<'workflow.chat.compactContext'>) =>
    activeTransport.call('workflow.chat.compactContext', params),
  replyAutonomous: (params: RpcSendParams<'workflow.autonomous.reply'>) =>
    activeTransport.call('workflow.autonomous.reply', params),
  resumeAutonomous: (params: RpcSendParams<'workflow.autonomous.resume'>) =>
    activeTransport.call('workflow.autonomous.resume', params),
  retryAutonomous: (params: RpcSendParams<'workflow.autonomous.retry'>) =>
    activeTransport.call('workflow.autonomous.retry', params),
  saveAutonomousAsTemplate: (params: RpcSendParams<'workflow.autonomous.saveAsTemplate'>) =>
    activeTransport.call('workflow.autonomous.saveAsTemplate', params),
  listSoloThreads: (params: RpcSendParams<'workflow.solo.threads.list'> = {}) =>
    activeTransport.call('workflow.solo.threads.list', params),
  getSoloThread: (params: RpcSendParams<'workflow.solo.thread.get'>) =>
    activeTransport.call('workflow.solo.thread.get', params),
  ensureSoloSession: (params: RpcSendParams<'workflow.solo.session.ensure'>) =>
    activeTransport.call('workflow.solo.session.ensure', params),
  settleSoloThread: (params: RpcSendParams<'workflow.solo.thread.settle'>) =>
    activeTransport.call('workflow.solo.thread.settle', params),
  deleteSoloThread: (params: RpcSendParams<'workflow.solo.thread.delete'>) =>
    activeTransport.call('workflow.solo.thread.delete', params),
  setSoloThreadPinned: (params: RpcSendParams<'workflow.solo.thread.setPinned'>) =>
    activeTransport.call('workflow.solo.thread.setPinned', params),
  updateSoloThreadModel: (params: RpcSendParams<'workflow.solo.thread.updateModel'>) =>
    activeTransport.call('workflow.solo.thread.updateModel', params),
  distillSolo: (params: RpcSendParams<'workflow.solo.distill'>) =>
    activeTransport.call('workflow.solo.distill', params),
  listBlueprintGroups: () => activeTransport.call('workflow.blueprintGroup.list', {}),
  createBlueprintGroup: (params: RpcSendParams<'workflow.blueprintGroup.create'>) =>
    activeTransport.call('workflow.blueprintGroup.create', params),
  updateBlueprintGroup: (params: RpcSendParams<'workflow.blueprintGroup.update'>) =>
    activeTransport.call('workflow.blueprintGroup.update', params),
  deleteBlueprintGroup: (params: RpcSendParams<'workflow.blueprintGroup.delete'>) =>
    activeTransport.call('workflow.blueprintGroup.delete', params),
  listBlueprints: (params: RpcSendParams<'workflow.blueprint.list'> = {}) =>
    activeTransport.call('workflow.blueprint.list', params),
  getBlueprint: (params: RpcSendParams<'workflow.blueprint.get'>) =>
    activeTransport.call('workflow.blueprint.get', params),
  createBlueprint: (params: RpcSendParams<'workflow.blueprint.create'>) =>
    activeTransport.call('workflow.blueprint.create', params),
  updateBlueprint: (params: RpcSendParams<'workflow.blueprint.update'>) =>
    activeTransport.call('workflow.blueprint.update', params),
  deleteBlueprint: (params: RpcSendParams<'workflow.blueprint.delete'>) =>
    activeTransport.call('workflow.blueprint.delete', params),
  restoreBuiltinBlueprints: () => activeTransport.call('workflow.blueprint.restoreBuiltins', {}),
  runBlueprint: (params: RpcSendParams<'workflow.blueprint.run'>) =>
    activeTransport.call('workflow.blueprint.run', params),
  listBlueprintRuns: (params: RpcSendParams<'workflow.blueprint.listRuns'>) =>
    activeTransport.call('workflow.blueprint.listRuns', params),
  decideGate: (params: RpcSendParams<'workflow.gate.decide'>) =>
    activeTransport.call('workflow.gate.decide', params),
  setRunPinned: (params: RpcSendParams<'workflow.run.setPinned'>) =>
    activeTransport.call('workflow.run.setPinned', params),
  subscribeEvents: (
    params: WorkflowEventsSubscribeInput,
    handlers: WorkflowEventSubscriptionHandlers
  ) => activeTransport.subscribeEvents(params, handlers)
}
