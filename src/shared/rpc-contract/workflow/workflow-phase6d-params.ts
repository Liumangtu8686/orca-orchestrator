import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const SoloThreadId = z.string().regex(/^[a-z0-9][a-z0-9_-]{2,63}$/)
const LowercaseRunId = z.string().regex(/^run_[a-z0-9_-]{6,64}$/)
const IdempotencyKey = z.string().min(4).max(128)
const SoloCliIdEnum = z.enum(['agy', 'codex', 'gemini', 'claude', 'kiro', 'cursor', 'grok'])
const EffortEnum = z.enum(['low', 'medium', 'high', 'xhigh', 'max'])

export const WorkflowSoloThreadsListParams = lazyZodSchema(() =>
  z.strictObject({
    search: z.string().max(1024).optional(),
    limit: z.number().int().min(1).max(200).optional()
  })
)

export const WorkflowSoloThreadGetParams = lazyZodSchema(() =>
  z.strictObject({
    threadId: SoloThreadId
  })
)

export const WorkflowSoloSessionEnsureParams = lazyZodSchema(() =>
  z.strictObject({
    threadId: SoloThreadId.nullable().optional(),
    fromLegacyRunId: LowercaseRunId.nullable().optional(),
    message: z.string().min(1).max(65_536),
    cliId: SoloCliIdEnum.optional(),
    model: z.string().max(120).nullable().optional(),
    effort: EffortEnum.nullable().optional(),
    workspaceDir: z.string().max(1024).nullable().optional(),
    openingTurnId: IdempotencyKey.nullable().optional()
  })
)

export const WorkflowSoloThreadSettleParams = lazyZodSchema(() =>
  z.strictObject({
    threadId: SoloThreadId,
    status: z.enum(['idle', 'error', 'interrupted']),
    message: z.string().max(8_000).optional(),
    detail: z.string().max(8_000).nullable().optional()
  })
)

export const WorkflowSoloThreadDeleteParams = lazyZodSchema(() =>
  z.strictObject({
    threadId: SoloThreadId
  })
)

export const WorkflowSoloThreadSetPinnedParams = lazyZodSchema(() =>
  z.strictObject({
    threadId: SoloThreadId,
    pinned: z.boolean()
  })
)

export const WorkflowSoloThreadUpdateModelParams = lazyZodSchema(() =>
  z.strictObject({
    threadId: SoloThreadId,
    cliId: SoloCliIdEnum,
    model: z.string().max(120).nullable().optional(),
    effort: EffortEnum.nullable().optional(),
    workspaceDir: z.string().max(1024).nullable().optional()
  })
)

export const WorkflowSoloDistillParams = lazyZodSchema(() =>
  z.strictObject({
    source: z.discriminatedUnion('kind', [
      z.strictObject({
        kind: z.literal('native_acp'),
        threadId: SoloThreadId
      }),
      z.strictObject({
        kind: z.literal('workflow_run'),
        runId: LowercaseRunId
      })
    ]),
    groupId: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{1,63}$/)
      .optional()
  })
)

export const WorkflowAutonomousResumeParams = lazyZodSchema(() =>
  z.strictObject({
    runId: LowercaseRunId,
    idempotencyKey: IdempotencyKey,
    cliId: SoloCliIdEnum.optional(),
    model: z.string().max(120).nullable().optional(),
    effort: EffortEnum.nullable().optional(),
    /** Present when the user continues a finished or cancelled autonomous run. */
    followUp: z.string().trim().min(1).max(8_000).optional()
  })
)

export const WorkflowAutonomousRetryParams = lazyZodSchema(() =>
  z.strictObject({
    runId: LowercaseRunId,
    idempotencyKey: IdempotencyKey,
    cliId: SoloCliIdEnum.optional(),
    model: z.string().max(120).nullable().optional(),
    effort: EffortEnum.nullable().optional()
  })
)
