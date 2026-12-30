import {
  WorkflowAutonomousReplyParams,
  WorkflowAutonomousSaveAsTemplateParams,
  WorkflowChatCompactContextParams,
  WorkflowChatSendMessageParams,
  WorkflowCliListParams,
  WorkflowEventsSubscribeParams,
  WorkflowNodeApproveParams,
  WorkflowNodeForceExecuteParams,
  WorkflowNodeInjectPromptParams,
  WorkflowNodePauseParams,
  WorkflowNodeReadDetailParams,
  WorkflowNodeResumeParams,
  WorkflowNodeRetryParams,
  WorkflowNodeSkipParams,
  WorkflowNodeUpdateConfigParams,
  WorkflowPlanCancelParams,
  WorkflowPlanGenerateParams,
  WorkflowPrefsGetPlannerModelParams,
  WorkflowPrefsSetPlannerModelParams,
  WorkflowRunAppendBoardEntryParams,
  WorkflowRunApplyResultParams,
  WorkflowRunCancelParams,
  WorkflowRunCreateParams,
  WorkflowRunDeleteParams,
  WorkflowRunGetBoardParams,
  WorkflowRunListParams,
  WorkflowRunReadSnapshotParams,
  WorkflowRunStartParams,
  WorkflowRunUpdateBoardEntryParams,
  WorkflowSkillsListParams,
  WorkflowTemplateDeleteParams,
  WorkflowTemplateListParams,
  WorkflowTemplateSaveParams
} from '../../../../../shared/rpc-contract/workflow/workflow-params'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../../core'
import { WORKFLOW_PHASE6A_METHODS } from './workflow-phase6a-methods'
import { WORKFLOW_PHASE6D_METHODS } from './workflow-phase6d-methods'

const LOCAL_ONLY_CALLERS = { phone: 'refused', teammate: 'refused' } as const

function callerTag(ctx: RpcContext): string {
  return ctx.caller?.kind ?? 'local'
}

export const WORKFLOW_METHODS = [
  ...WORKFLOW_PHASE6A_METHODS,
  ...WORKFLOW_PHASE6D_METHODS,
  defineMethod({
    name: 'workflow.run.create',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowRunCreateParams,
    handler: async (params, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.createRun(params)
    }
  }),
  defineMethod({
    name: 'workflow.run.start',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowRunStartParams,
    handler: async (params, ctx) => {
      const control = await ctx.runtime.getWorkflowControl()
      return control.startRun(params, callerTag(ctx))
    }
  }),
  defineMethod({
    name: 'workflow.run.readSnapshot',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowRunReadSnapshotParams,
    handler: async ({ runId }, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.readSnapshot(runId)
    }
  }),
  defineMethod({
    name: 'workflow.run.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowRunListParams,
    handler: async (params, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.listRuns(params)
    }
  }),
  defineMethod({
    name: 'workflow.run.delete',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowRunDeleteParams,
    handler: async (params, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.deleteRun(params)
    }
  }),
  defineMethod({
    name: 'workflow.run.applyResult',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowRunApplyResultParams,
    handler: async (params, ctx) => {
      const control = await ctx.runtime.getWorkflowControl()
      return control.applyResult(params, callerTag(ctx))
    }
  }),
  defineMethod({
    name: 'workflow.cli.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowCliListParams,
    handler: async (params, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.listClis(params)
    }
  }),
  defineMethod({
    name: 'workflow.node.readDetail',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowNodeReadDetailParams,
    handler: async (params, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.readNodeDetail(params)
    }
  }),
  defineMethod({
    name: 'workflow.run.cancel',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowRunCancelParams,
    handler: async (params, ctx) => {
      const control = await ctx.runtime.getWorkflowControl()
      return control.cancelRun(params, callerTag(ctx))
    }
  }),
  defineMethod({
    name: 'workflow.node.approve',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowNodeApproveParams,
    handler: async (params, ctx) => {
      const control = await ctx.runtime.getWorkflowControl()
      return control.approveNode(params, callerTag(ctx))
    }
  }),
  defineMethod({
    name: 'workflow.node.pause',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowNodePauseParams,
    handler: async (params, ctx) => {
      const control = await ctx.runtime.getWorkflowControl()
      return control.pauseNode(params, callerTag(ctx))
    }
  }),
  defineMethod({
    name: 'workflow.node.resume',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowNodeResumeParams,
    handler: async (params, ctx) => {
      const control = await ctx.runtime.getWorkflowControl()
      return control.resumeNode(params, callerTag(ctx))
    }
  }),
  defineMethod({
    name: 'workflow.node.forceExecute',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowNodeForceExecuteParams,
    handler: async (params, ctx) => {
      const control = await ctx.runtime.getWorkflowControl()
      return control.forceExecuteNode(params, callerTag(ctx))
    }
  }),
  defineMethod({
    name: 'workflow.node.skip',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowNodeSkipParams,
    handler: async (params, ctx) => {
      const control = await ctx.runtime.getWorkflowControl()
      return control.skipNode(params, callerTag(ctx))
    }
  }),
  defineMethod({
    name: 'workflow.node.retry',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowNodeRetryParams,
    handler: async (params, ctx) => {
      const control = await ctx.runtime.getWorkflowControl()
      return control.retryNode(params, callerTag(ctx))
    }
  }),
  defineMethod({
    name: 'workflow.node.updateConfig',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowNodeUpdateConfigParams,
    handler: async (params, ctx) => {
      const control = await ctx.runtime.getWorkflowControl()
      return control.updateNodeConfig(params, callerTag(ctx))
    }
  }),
  defineMethod({
    name: 'workflow.node.injectPrompt',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowNodeInjectPromptParams,
    handler: async (params, ctx) => {
      const control = await ctx.runtime.getWorkflowControl()
      return control.injectPrompt(params, callerTag(ctx))
    }
  }),
  defineMethod({
    name: 'workflow.chat.sendMessage',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowChatSendMessageParams,
    handler: async (params, ctx) => {
      const control = await ctx.runtime.getWorkflowControl()
      return control.sendChatMessage(params, callerTag(ctx))
    }
  }),
  defineMethod({
    name: 'workflow.template.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowTemplateListParams,
    handler: async (_params, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.listTemplates()
    }
  }),
  defineMethod({
    name: 'workflow.template.save',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowTemplateSaveParams,
    handler: async (params, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.saveTemplate(params)
    }
  }),
  defineMethod({
    name: 'workflow.template.delete',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowTemplateDeleteParams,
    handler: async ({ templateId }, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.deleteTemplate(templateId)
    }
  }),
  defineMethod({
    name: 'workflow.plan.generate',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowPlanGenerateParams,
    handler: async (params, ctx) => {
      const control = await ctx.runtime.getWorkflowControl()
      return control.generatePlan(params, ctx.signal)
    }
  }),
  defineMethod({
    name: 'workflow.plan.cancel',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowPlanCancelParams,
    handler: async ({ requestId }, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.cancelPlan(requestId)
    }
  }),
  defineMethod({
    name: 'workflow.prefs.getPlannerModel',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowPrefsGetPlannerModelParams,
    handler: async (_params, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.getPlannerModelPref()
    }
  }),
  defineMethod({
    name: 'workflow.prefs.setPlannerModel',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowPrefsSetPlannerModelParams,
    handler: async (params, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.setPlannerModelPref(params)
    }
  }),
  defineMethod({
    name: 'workflow.skills.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowSkillsListParams,
    handler: async (params, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.listSkills(params)
    }
  }),
  defineMethod({
    name: 'workflow.run.getBoard',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowRunGetBoardParams,
    handler: async ({ runId }, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.getRunBoard(runId)
    }
  }),
  defineMethod({
    name: 'workflow.run.appendBoardEntry',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowRunAppendBoardEntryParams,
    handler: async (params, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.appendBoardEntry(params)
    }
  }),
  defineMethod({
    name: 'workflow.run.updateBoardEntry',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowRunUpdateBoardEntryParams,
    handler: async (params, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.updateBoardEntry(params)
    }
  }),
  defineMethod({
    name: 'workflow.chat.compactContext',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowChatCompactContextParams,
    handler: async (params, ctx) => {
      const control = await ctx.runtime.getWorkflowControl()
      return control.compactChatContext(params, callerTag(ctx))
    }
  }),
  defineMethod({
    name: 'workflow.autonomous.reply',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowAutonomousReplyParams,
    handler: async (params, ctx) => {
      const control = await ctx.runtime.getWorkflowControl()
      return control.replyAutonomous(params, callerTag(ctx))
    }
  }),
  defineMethod({
    name: 'workflow.autonomous.saveAsTemplate',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowAutonomousSaveAsTemplateParams,
    handler: async (params, { runtime }) => {
      const control = await runtime.getWorkflowControl()
      return control.saveAutonomousAsTemplate(params)
    }
  }),
  defineStreamingMethod({
    name: 'workflow.events.subscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: LOCAL_ONLY_CALLERS,
    params: WorkflowEventsSubscribeParams,
    handler: async (params, ctx, emit) => {
      const control = await ctx.runtime.getWorkflowControl()
      if (ctx.signal?.aborted) {
        return
      }
      let closed = false
      const unsubscribe = control.subscribeEvents(params, (evt) => {
        if (!closed && !ctx.signal?.aborted) {
          emit(evt)
        }
      })
      const onClose = (): void => {
        if (!closed) {
          closed = true
          unsubscribe()
        }
      }
      if (ctx.signal?.aborted) {
        onClose()
        return
      }
      ctx.signal?.addEventListener('abort', onClose, { once: true })
    }
  })
] as const
