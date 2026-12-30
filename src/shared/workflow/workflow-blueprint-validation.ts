import { z } from 'zod'
import { isSafeRelativeArtifactPath } from './workflow-validation'
import type { WorkflowBlueprintDefinition } from './workflow-phase6a-types'

export const BlueprintIdSchema = z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/)
const nodeId = z.string().regex(/^[a-z][a-z0-9_-]{1,31}$/)
const workspace = z.enum(['isolated_worktree', 'readonly_base', 'ephemeral_dir', 'none'])
const base = {
  expectedArtifacts: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[a-zA-Z0-9._-]{1,64}$/),
        path: z
          .string()
          .min(1)
          .max(240)
          .refine(isSafeRelativeArtifactPath, 'Artifact path must stay within the node workspace'),
        required: z.boolean()
      })
    )
    .max(20)
    .optional(),
  nodeId,
  title: z.string().trim().min(1).max(120),
  rejectPolicy: z
    .strictObject({ targetNodeId: nodeId, maxLoops: z.number().int().min(1).max(10).default(2) })
    .nullable()
    .optional()
}
export const BlueprintNodeSchema = z.discriminatedUnion('nodeKind', [
  z.strictObject({
    ...base,
    nodeKind: z.literal('ai'),
    cliId: z.enum(['agy', 'codex', 'gemini', 'claude', 'kiro', 'cursor', 'grok', 'custom']),
    customCommandRef: z
      .string()
      .regex(/^[a-z0-9_-]{1,48}$/)
      .nullable()
      .optional(),
    model: z.string().max(80).nullable(),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable(),
    prompt: z.string().min(1).max(32768),
    readonly: z.boolean(),
    workspacePolicy: workspace.optional()
  }),
  z.strictObject({
    ...base,
    nodeKind: z.literal('shell'),
    command: z.string().min(1).max(32768),
    workspacePolicy: z.enum(['isolated_worktree', 'ephemeral_dir', 'none']).optional()
  }),
  z.strictObject({
    ...base,
    nodeKind: z.literal('human_gate'),
    instructions: z.string().max(32768).optional()
  })
])
export const BlueprintDefinitionSchema = z
  .strictObject({
    groupId: BlueprintIdSchema,
    name: z.string().trim().min(1).max(120),
    description: z.string().max(4096).default(''),
    sortOrder: z.number().int().min(-100000).max(100000).default(0),
    inputs: z
      .array(
        z.strictObject({
          key: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
          label: z.string().min(1).max(120),
          kind: z.enum(['text', 'textarea', 'directory']),
          required: z.boolean(),
          placeholder: z.string().max(1024).optional(),
          defaultValue: z.string().max(16384).optional()
        })
      )
      .max(30),
    stages: z
      .array(
        z.strictObject({
          stageId: BlueprintIdSchema,
          title: z.string().min(1).max(120),
          nodes: z.array(BlueprintNodeSchema).min(1).max(16)
        })
      )
      .min(1)
      .max(32)
  })
  .superRefine((value, ctx) => {
    for (const message of validateBlueprintStructure(value)) {
      ctx.addIssue({ code: 'custom', message })
    }
  })

export function validateBlueprintStructure(value: WorkflowBlueprintDefinition): string[] {
  const errors: string[] = []
  const locations = new Map<string, number>()
  const stageIds = new Set<string>()
  const inputKeys = new Set<string>()
  for (const input of value.inputs) {
    if (inputKeys.has(input.key)) {
      errors.push(`Duplicate input key: ${input.key}`)
    }
    inputKeys.add(input.key)
    if (input.kind === 'directory' && input.required) {
      errors.push('Directory inputs must be optional')
    }
  }
  value.stages.forEach((stage, index) => {
    if (stageIds.has(stage.stageId)) {
      errors.push(`Duplicate stageId: ${stage.stageId}`)
    }
    stageIds.add(stage.stageId)
    for (const node of stage.nodes) {
      if (locations.has(node.nodeId)) {
        errors.push(`Duplicate nodeId: ${node.nodeId}`)
      }
      locations.set(node.nodeId, index)
      if (node.nodeKind === 'ai' && node.cliId === 'custom' && !node.customCommandRef) {
        errors.push(`Custom AI node requires customCommandRef: ${node.nodeId}`)
      }
    }
  })
  value.stages.forEach((stage, index) => {
    for (const node of stage.nodes) {
      if (node.rejectPolicy) {
        const target = locations.get(node.rejectPolicy.targetNodeId)
        if (target === undefined || target >= index) {
          errors.push(`Reject target must be in a strictly upstream stage: ${node.nodeId}`)
        }
      }
      const template =
        node.nodeKind === 'ai'
          ? node.prompt
          : node.nodeKind === 'shell'
            ? node.command
            : (node.instructions ?? '')
      for (const match of template.matchAll(/\{\{([^{}]+)\}\}/g)) {
        const variable = match[1].trim()
        if (variable === 'prev.summary' || variable === 'reject.reason') {
          continue
        }
        if (!variable.startsWith('input.') || !inputKeys.has(variable.slice(6))) {
          errors.push(`Unknown template variable: ${variable}`)
        }
      }
    }
  })
  if (locations.size > 64) {
    errors.push('Blueprint supports at most 64 nodes')
  }
  return errors
}
