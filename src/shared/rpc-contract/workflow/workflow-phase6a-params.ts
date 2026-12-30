import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  BlueprintDefinitionSchema,
  BlueprintIdSchema,
  BlueprintNodeSchema
} from '../../workflow/workflow-blueprint-validation'

const runId = z.string().regex(/^run_[a-z0-9_-]{8,32}$/)
const key = z.string().trim().min(4).max(128)
const groupFields = {
  name: z.string().trim().min(1).max(120),
  description: z.string().max(4096).optional(),
  sortOrder: z.number().int().min(-100000).max(100000).optional()
}
export const WorkflowBlueprintGroupListParams = lazyZodSchema(() => z.strictObject({}))
export const WorkflowBlueprintGroupCreateParams = lazyZodSchema(() => z.strictObject(groupFields))
export const WorkflowBlueprintGroupUpdateParams = lazyZodSchema(() =>
  z.strictObject({
    groupId: BlueprintIdSchema,
    name: groupFields.name.optional(),
    description: groupFields.description,
    sortOrder: groupFields.sortOrder
  })
)
export const WorkflowBlueprintGroupDeleteParams = lazyZodSchema(() =>
  z.strictObject({ groupId: BlueprintIdSchema })
)
export const WorkflowBlueprintListParams = lazyZodSchema(() =>
  z.strictObject({ groupId: BlueprintIdSchema.optional() })
)
export const WorkflowBlueprintGetParams = lazyZodSchema(() =>
  z.strictObject({ blueprintId: BlueprintIdSchema })
)
export const WorkflowBlueprintCreateParams = lazyZodSchema(() => BlueprintDefinitionSchema)
export const WorkflowBlueprintUpdateParams = lazyZodSchema(() =>
  z
    .strictObject({
      blueprintId: BlueprintIdSchema,
      expectedRevision: z.number().int().min(1),
      definition: BlueprintDefinitionSchema.optional(),
      node: BlueprintNodeSchema.optional()
    })
    .refine(
      (value) => Boolean(value.definition) !== Boolean(value.node),
      'Provide exactly one definition or node'
    )
)
export const WorkflowBlueprintDeleteParams = lazyZodSchema(() =>
  z.strictObject({ blueprintId: BlueprintIdSchema })
)
export const WorkflowBlueprintRestoreBuiltinsParams = lazyZodSchema(() => z.strictObject({}))
export const WorkflowBlueprintRunParams = lazyZodSchema(() =>
  z
    .strictObject({
      blueprintId: BlueprintIdSchema,
      inputs: z.record(z.string().max(64), z.string().max(16384)),
      repoPath: z.string().max(4096).nullable().optional(),
      title: z.string().trim().min(1).max(120).optional(),
      idempotencyKey: key,
      continueFromRunId: runId.optional(),
      replyToRunId: runId.optional()
    })
    .refine(
      (value) => !(value.continueFromRunId && value.replyToRunId),
      'Choose one session action'
    )
)
export const WorkflowBlueprintListRunsParams = lazyZodSchema(() =>
  z.strictObject({
    blueprintId: BlueprintIdSchema,
    limit: z.number().int().min(1).max(200).optional(),
    offset: z.number().int().min(0).max(100000).optional(),
    search: z.string().max(1024).optional()
  })
)
export const WorkflowGateDecideParams = lazyZodSchema(() =>
  z.strictObject({
    runId,
    nodeId: z.string().regex(/^[a-z][a-z0-9_-]{1,31}$/),
    decision: z.enum(['approve', 'reject']),
    comment: z.string().max(8192).optional(),
    idempotencyKey: key,
    expectedRevision: z.number().int().min(0).optional(),
    expectedAttemptSeq: z.number().int().min(0).optional()
  })
)
export const WorkflowRunSetPinnedParams = lazyZodSchema(() =>
  z.strictObject({ runId, pinned: z.boolean() })
)
