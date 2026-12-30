import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const LowercaseRunId = lazyZodSchema(() => z.string().regex(/^run_[a-z0-9_-]{8,32}$/))
const LowercaseNodeId = lazyZodSchema(() => z.string().regex(/^[a-z][a-z0-9_-]{1,31}$/))
const IdempotencyKey = lazyZodSchema(() => z.string().trim().min(4).max(128))

const MutationHeaderFields = () => ({
  runId: LowercaseRunId,
  nodeId: LowercaseNodeId,
  idempotencyKey: IdempotencyKey,
  expectedAttemptSeq: z.number().int().min(0).optional(),
  expectedRevision: z.number().int().min(0).optional()
})

const ExpectedArtifactParam = lazyZodSchema(() =>
  z.strictObject({
    name: z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/),
    path: z.string().min(1).max(240),
    required: z.boolean().optional()
  })
)

const WorkflowCliIdEnum = lazyZodSchema(() =>
  z.enum(['agy', 'codex', 'gemini', 'claude', 'kiro', 'cursor', 'grok', 'shell', 'custom'])
)

const WorkflowNodeParam = lazyZodSchema(() =>
  z.strictObject({
    nodeId: LowercaseNodeId,
    title: z.string().min(1).max(120),
    cliId: WorkflowCliIdEnum,
    customCommandRef: z
      .string()
      .regex(/^[a-z0-9_-]{1,48}$/)
      .nullable()
      .optional(),
    model: z.string().max(80).nullable().optional(),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable().optional(),
    prompt: z.string().min(1).max(32_768),
    role: z.enum(['executor', 'reviewer', 'aggregator']).optional(),
    workspacePolicy: z
      .enum(['isolated_worktree', 'readonly_base', 'ephemeral_dir', 'none'])
      .optional(),
    approvalPolicy: z.enum(['auto', 'before_run', 'after_run', 'both']).optional(),
    mcpPolicy: z.enum(['inherit', 'disabled']).optional(),
    pinnedSkills: z.array(z.string().trim().min(1).max(120)).max(12).optional(),
    turnTimeoutMs: z.number().int().min(10_000).max(1_800_000).optional(),
    hardTimeoutMs: z.number().int().min(30_000).max(7_200_000).optional(),
    retryPolicy: z
      .strictObject({
        maxAutoRetries: z.number().int().min(0).max(3).optional(),
        backoffMs: z.number().int().min(1000).max(60_000).optional()
      })
      .optional(),
    expectedArtifacts: z.array(ExpectedArtifactParam).max(20).optional(),
    contextBudgetBytes: z.number().int().min(8192).max(524_288).optional()
  })
)

const WorkflowEdgeParam = lazyZodSchema(() =>
  z.strictObject({
    edgeId: z.string().regex(/^edge_[a-z0-9_-]{2,48}$/),
    from: LowercaseNodeId,
    to: LowercaseNodeId,
    kind: z.enum(['data_and_order', 'order_only']).optional(),
    transfer: z
      .strictObject({
        includeGitDiff: z.boolean().optional(),
        applyPatchToWorkspace: z.boolean().optional(),
        includeSummary: z.boolean().optional(),
        artifactNames: z.array(z.string().max(64)).max(20).optional(),
        maxDiffBytes: z.number().int().min(0).max(262_144).optional()
      })
      .optional()
  })
)

const AutonomousConfigParam = lazyZodSchema(() =>
  z.strictObject({
    cliId: WorkflowCliIdEnum,
    model: z.string().max(80).nullable().optional(),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable().optional(),
    goal: z.string().trim().min(1).max(16_384),
    workspacePolicy: z.enum(['isolated_worktree', 'readonly_base', 'ephemeral_dir', 'none'])
  })
)

export const WorkflowRunCreateParams = lazyZodSchema(() =>
  z.strictObject({
    schemaVersion: z.literal('1.1.0').optional(),
    sessionId: z.string().regex(/^sess_[a-z0-9_-]{8,48}$/),
    runId: LowercaseRunId.optional(),
    threadId: z
      .string()
      .regex(/^(?:thr|run)_[a-z0-9_-]{6,48}$/)
      .optional(),
    roundIndex: z.number().int().min(1).max(1000).optional(),
    title: z.string().max(160).optional(),
    mode: z.enum(['single_chat', 'dag_workflow']),
    orchestrationMode: z.enum(['plan', 'autonomous']).optional(),
    autonomousConfig: AutonomousConfigParam.nullable().optional(),
    repoPath: z.string().min(1).nullable().optional(),
    baseRef: z.string().min(1).nullable().optional(),
    baseCommitSha: z
      .string()
      .regex(/^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/)
      .nullable()
      .optional(),
    concurrencyLimit: z.number().int().min(1).max(8).optional(),
    globalConstraints: z.array(z.string().max(500)).max(16).optional(),
    nodes: z.array(WorkflowNodeParam).max(64),
    edges: z.array(WorkflowEdgeParam).max(128).optional()
  })
)

export const WorkflowRunStartParams = lazyZodSchema(() =>
  z.strictObject({
    runId: LowercaseRunId,
    idempotencyKey: IdempotencyKey
  })
)

export const WorkflowRunReadSnapshotParams = lazyZodSchema(() =>
  z.strictObject({
    runId: LowercaseRunId
  })
)

export const WorkflowRunDeleteParams = lazyZodSchema(() =>
  z.strictObject({
    runId: LowercaseRunId,
    includeThread: z.boolean().optional()
  })
)

export const WorkflowRunCancelParams = lazyZodSchema(() =>
  z.strictObject({
    runId: LowercaseRunId,
    idempotencyKey: IdempotencyKey,
    reason: z.string().max(500).optional()
  })
)

export const WorkflowNodeApproveParams = lazyZodSchema(() =>
  z.strictObject({
    ...MutationHeaderFields(),
    expectedManifestId: z.string().min(1).max(128).optional()
  })
)

export const WorkflowNodePauseParams = lazyZodSchema(() =>
  z.strictObject({
    ...MutationHeaderFields(),
    reason: z.string().max(500).optional()
  })
)

export const WorkflowNodeResumeParams = lazyZodSchema(() =>
  z.strictObject({
    ...MutationHeaderFields(),
    acknowledgeUnverifiedWorkspace: z.boolean().optional()
  })
)

export const WorkflowNodeForceExecuteParams = lazyZodSchema(() =>
  z.strictObject({
    ...MutationHeaderFields(),
    reason: z.string().max(500).optional(),
    ignoreUpstreamErrors: z.boolean().optional(),
    useAvailableUpstreamArtifacts: z.boolean().optional(),
    resetDownstream: z.boolean().optional()
  })
)

export const WorkflowNodeSkipParams = lazyZodSchema(() =>
  z.strictObject({
    ...MutationHeaderFields(),
    reason: z.string().max(500).optional(),
    cancelIfRunning: z.boolean().optional(),
    propagateToExclusiveDownstream: z.boolean().optional(),
    cleanupSandbox: z.boolean().optional()
  })
)

export const WorkflowNodeRetryParams = lazyZodSchema(() =>
  z.strictObject({
    ...MutationHeaderFields(),
    abortIfRunning: z.boolean().optional(),
    overridePrompt: z.string().min(1).max(32_768).optional(),
    resetDownstream: z.boolean().optional()
  })
)

export const WorkflowNodeUpdateConfigParams = lazyZodSchema(() =>
  z.strictObject({
    ...MutationHeaderFields(),
    cliId: WorkflowCliIdEnum,
    customCommandRef: z
      .string()
      .regex(/^[a-z0-9_-]{1,48}$/)
      .nullable()
      .optional(),
    model: z.string().max(80).nullable().optional(),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable().optional(),
    prompt: z.string().min(1).max(32_768).optional(),
    mcpPolicy: z.enum(['inherit', 'disabled']).optional(),
    pinnedSkills: z.array(z.string().trim().min(1).max(120)).max(12).optional()
  })
)

export const WorkflowNodeInjectPromptParams = lazyZodSchema(() =>
  z.strictObject({
    ...MutationHeaderFields(),
    instruction: z.string().min(1).max(65_536),
    attachments: z
      .array(
        z.strictObject({
          sourcePath: z.string().min(1).max(1024),
          displayName: z.string().min(1).max(120).optional()
        })
      )
      .max(8)
      .optional(),
    deliveryMode: z.enum(['graceful_turn_boundary', 'interrupt_and_resume']).optional(),
    autoResume: z.boolean().optional(),
    autoResumeOnInterrupted: z.boolean().optional(),
    acknowledgeUnverifiedWorkspace: z.boolean().optional()
  })
)

export const WorkflowChatSendMessageParams = lazyZodSchema(() =>
  z.strictObject({
    runId: LowercaseRunId,
    idempotencyKey: IdempotencyKey,
    message: z.string().min(1).max(65_536),
    attachments: z
      .array(
        z.strictObject({
          sourcePath: z.string().min(1).max(1024),
          displayName: z.string().min(1).max(120).optional()
        })
      )
      .max(8)
      .optional(),
    deliveryMode: z.enum(['graceful_turn_boundary', 'interrupt_and_resume']).optional(),
    expectedAttemptSeq: z.number().int().min(0).optional(),
    expectedRevision: z.number().int().min(0).optional()
  })
)

export const WorkflowRunListParams = lazyZodSchema(() =>
  z.strictObject({
    scope: z.enum(['solo_chat', 'blueprint', 'all']).optional(),
    blueprintId: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{1,63}$/)
      .optional(),
    search: z.string().max(1024).optional(),
    limit: z.number().int().min(1).max(200).optional(),
    offset: z.number().int().min(0).max(100_000).optional(),
    mode: z.enum(['single_chat', 'dag_workflow']).optional(),
    state: z
      .enum([
        'Created',
        'Running',
        'WaitingUserReply',
        'Paused',
        'Blocked',
        'Completed',
        'Failed',
        'Cancelled'
      ])
      .optional()
  })
)

export const WorkflowCliListParams = lazyZodSchema(() =>
  z.strictObject({
    refresh: z.boolean().optional()
  })
)

export const WorkflowNodeReadDetailParams = lazyZodSchema(() =>
  z.strictObject({
    runId: LowercaseRunId,
    nodeId: LowercaseNodeId,
    diffOffsetBytes: z.number().int().min(0).max(100_000_000).optional(),
    diffLimitBytes: z.number().int().min(0).max(262_144).optional(),
    artifactName: z
      .string()
      .regex(/^[a-zA-Z0-9._-]{1,64}$/)
      .optional(),
    artifactMaxBytes: z.number().int().min(1024).max(131_072).optional(),
    logOffset: z.number().int().min(0).max(100_000).optional(),
    logLimit: z.number().int().min(1).max(500).optional(),
    chatTurnOffset: z.number().int().min(0).max(100_000).optional(),
    chatTurnLimit: z.number().int().min(1).max(500).optional()
  })
)

export const WorkflowRunApplyResultParams = lazyZodSchema(() =>
  z.strictObject({
    runId: LowercaseRunId,
    nodeId: LowercaseNodeId,
    idempotencyKey: IdempotencyKey.optional(),
    mode: z.enum(['preview', 'apply_to_working_tree', 'create_branch']),
    branchName: z.string().min(1).max(120).optional(),
    expectedManifestId: z.string().min(1).max(128).optional()
  })
)

export const WorkflowEventsSubscribeParams = lazyZodSchema(() =>
  z.strictObject({
    runId: LowercaseRunId,
    afterSeq: z.number().int().min(0).optional(),
    includeLogs: z.boolean().optional()
  })
)

const WorkflowTemplateNodeParam = lazyZodSchema(() =>
  z.strictObject({
    title: z.string().min(1).max(120),
    cliId: WorkflowCliIdEnum,
    model: z.string().max(80).nullable(),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable(),
    role: z.enum(['executor', 'reviewer', 'aggregator']),
    prompt: z.string().max(32_768),
    workspacePolicy: z
      .enum(['isolated_worktree', 'readonly_base', 'ephemeral_dir', 'none'])
      .optional(),
    approvalPolicy: z.enum(['auto', 'before_run', 'after_run', 'both']),
    mcpPolicy: z.enum(['inherit', 'disabled']).optional(),
    pinnedSkills: z.array(z.string().trim().min(1).max(120)).max(12).optional()
  })
)

const WorkflowTemplateStageParam = lazyZodSchema(() =>
  z.strictObject({
    edgeTransferMode: z.enum(['summary_diff', 'inherit_patch']),
    nodes: z.array(WorkflowTemplateNodeParam).min(1).max(6)
  })
)

export const WorkflowTemplateListParams = lazyZodSchema(() => z.strictObject({}))

export const WorkflowTemplateSaveParams = lazyZodSchema(() =>
  z.strictObject({
    templateId: z
      .string()
      .regex(/^[a-z0-9_-]{4,64}$/)
      .optional(),
    name: z.string().trim().min(1).max(80),
    description: z.string().max(200).optional(),
    mode: z.enum(['single_chat', 'dag_workflow']).optional(),
    stages: z.array(WorkflowTemplateStageParam).min(1).max(12)
  })
)

export const WorkflowTemplateDeleteParams = lazyZodSchema(() =>
  z.strictObject({
    templateId: z.string().trim().min(1).max(64)
  })
)

export const WorkflowPlanGenerateParams = lazyZodSchema(() =>
  z.strictObject({
    requestId: z
      .string()
      .regex(/^[a-z0-9_-]{4,64}$/)
      .optional(),
    prompt: z.string().trim().min(1).max(16_384),
    workspacePolicy: z.enum(['isolated_worktree', 'readonly_base', 'ephemeral_dir', 'none']),
    repoPath: z.string().min(1).nullable().optional(),
    preferredCliId: WorkflowCliIdEnum.optional(),
    preferredModel: z.string().max(80).nullable().optional(),
    preferredEffort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable().optional(),
    draftGoal: z.string().max(8192).nullable().optional(),
    currentTrackSummary: z.string().max(4096).nullable().optional(),
    quotaHints: z.record(z.string().max(32), z.string().max(120)).optional(),
    previousRoundSummary: z.string().max(4096).nullable().optional()
  })
)

export const WorkflowPlanCancelParams = lazyZodSchema(() =>
  z.strictObject({
    requestId: z.string().trim().min(1).max(64)
  })
)

export const WorkflowPrefsGetPlannerModelParams = lazyZodSchema(() => z.strictObject({}))

export const WorkflowPrefsSetPlannerModelParams = lazyZodSchema(() =>
  z.strictObject({
    cliId: WorkflowCliIdEnum,
    model: z.string().max(80).nullable(),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable()
  })
)

export const WorkflowSkillsListParams = lazyZodSchema(() =>
  z.strictObject({
    cwd: z.string().min(1).nullable().optional(),
    refresh: z.boolean().optional()
  })
)

const RunBoardEntryKindEnum = lazyZodSchema(() =>
  z.enum(['decision', 'contract', 'risk', 'artifact', 'note'])
)

export const WorkflowRunGetBoardParams = lazyZodSchema(() =>
  z.strictObject({
    runId: LowercaseRunId
  })
)

export const WorkflowRunAppendBoardEntryParams = lazyZodSchema(() =>
  z.strictObject({
    runId: LowercaseRunId,
    kind: RunBoardEntryKindEnum,
    content: z.string().trim().min(1).max(4096),
    authorLabel: z.string().trim().min(1).max(80).optional(),
    artifactPath: z.string().trim().min(1).max(1024).nullable().optional(),
    artifactMime: z.string().trim().min(1).max(120).nullable().optional(),
    pinned: z.boolean().optional()
  })
)

export const WorkflowRunUpdateBoardEntryParams = lazyZodSchema(() =>
  z.strictObject({
    runId: LowercaseRunId,
    entryId: z.string().trim().min(1).max(64),
    pinned: z.boolean().optional(),
    delete: z.boolean().optional()
  })
)

export const WorkflowChatCompactContextParams = lazyZodSchema(() =>
  z.strictObject({
    runId: LowercaseRunId,
    idempotencyKey: IdempotencyKey
  })
)

export const WorkflowAutonomousReplyParams = lazyZodSchema(() =>
  z.strictObject({
    runId: LowercaseRunId,
    idempotencyKey: IdempotencyKey,
    selectedOption: z.string().trim().min(1).max(400).nullable().optional(),
    optionIntent: z.enum(['continue', 'pause', 'cancel']).nullable().optional(),
    freeText: z.string().trim().max(8192).nullable().optional()
  })
)

export const WorkflowAutonomousSaveAsTemplateParams = lazyZodSchema(() =>
  z.strictObject({
    runId: LowercaseRunId,
    name: z.string().trim().min(1).max(80),
    description: z.string().max(200).optional()
  })
)
