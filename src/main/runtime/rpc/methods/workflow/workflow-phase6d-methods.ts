import {
  WorkflowAutonomousResumeParams,
  WorkflowAutonomousRetryParams,
  WorkflowSoloDistillParams,
  WorkflowSoloSessionEnsureParams,
  WorkflowSoloThreadDeleteParams,
  WorkflowSoloThreadGetParams,
  WorkflowSoloThreadSetPinnedParams,
  WorkflowSoloThreadSettleParams,
  WorkflowSoloThreadUpdateModelParams,
  WorkflowSoloThreadsListParams
} from '../../../../../shared/rpc-contract/workflow/workflow-phase6d-params'
import { defineMethod, type RpcContext } from '../../core'

const access = {
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' }
} as const

function callerTag(ctx: RpcContext): string {
  return ctx.caller?.kind ?? 'local'
}

export const WORKFLOW_PHASE6D_METHODS = [
  defineMethod({
    ...access,
    name: 'workflow.solo.threads.list',
    params: WorkflowSoloThreadsListParams,
    handler: async (params, { runtime }) => ({
      threads: (await runtime.getWorkflowControl()).solo.listUnifiedThreads(params)
    })
  }),
  defineMethod({
    ...access,
    name: 'workflow.solo.thread.get',
    params: WorkflowSoloThreadGetParams,
    handler: async ({ threadId }, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.solo.getThread(threadId, control.solo.nativeHost(runtime))
    }
  }),
  defineMethod({
    ...access,
    name: 'workflow.solo.session.ensure',
    params: WorkflowSoloSessionEnsureParams,
    handler: async (params, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.solo.ensureSession(params, control.solo.nativeHost(runtime))
    }
  }),
  defineMethod({
    ...access,
    name: 'workflow.solo.thread.settle',
    params: WorkflowSoloThreadSettleParams,
    handler: async (params, { runtime }) =>
      (await runtime.getWorkflowControl()).solo.settleThread(params)
  }),
  defineMethod({
    ...access,
    name: 'workflow.solo.thread.delete',
    params: WorkflowSoloThreadDeleteParams,
    handler: async ({ threadId }, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.solo.deleteThread(threadId, control.solo.nativeHost(runtime))
    }
  }),
  defineMethod({
    ...access,
    name: 'workflow.solo.thread.setPinned',
    params: WorkflowSoloThreadSetPinnedParams,
    handler: async ({ threadId, pinned }, { runtime }) =>
      (await runtime.getWorkflowControl()).solo.setThreadPinned(threadId, pinned)
  }),
  defineMethod({
    ...access,
    name: 'workflow.solo.thread.updateModel',
    params: WorkflowSoloThreadUpdateModelParams,
    handler: async (params, { runtime }) =>
      (await runtime.getWorkflowControl()).solo.updateThreadModel(params)
  }),
  defineMethod({
    ...access,
    name: 'workflow.solo.distill',
    params: WorkflowSoloDistillParams,
    handler: async (params, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.distillSolo(params, (segment) =>
        control.solo.nativeHost(runtime).readNativeTurns(segment)
      )
    }
  }),
  defineMethod({
    ...access,
    name: 'workflow.autonomous.resume',
    params: WorkflowAutonomousResumeParams,
    handler: async (params, ctx) =>
      (await ctx.runtime.getWorkflowControl()).resumeAutonomous(params, callerTag(ctx))
  }),
  defineMethod({
    ...access,
    name: 'workflow.autonomous.retry',
    params: WorkflowAutonomousRetryParams,
    handler: async (params, ctx) =>
      (await ctx.runtime.getWorkflowControl()).retryAutonomous(params, callerTag(ctx))
  })
] as const
