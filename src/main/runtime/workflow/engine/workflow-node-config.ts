import type {
  NodeMcpPolicy,
  NodeRuntimeRecord,
  WorkflowCliId,
  WorkflowEffort,
  WorkflowEventRecord,
  WorkflowMutationHeader,
  WorkflowMutationResult,
  WorkflowNodeSpec,
  WorkflowSessionSpec
} from '../../../../shared/workflow/workflow-types'
import { normalizeEffortForModel } from '../../../../shared/workflow/workflow-effort'
import type { CliAdapter } from '../adapters/cli-adapter-types'
import type { CliRadarService } from '../adapters/cli-radar-service'
import type { WorkflowEngine } from './workflow-engine'
import {
  checkMutationHeaderGuards,
  failMutation,
  type WorkflowMutationFailure
} from './workflow-interventions'

const CUSTOM_REF_RE = /^[a-z0-9_-]{1,48}$/
const EDITABLE_NODE_STATUSES = new Set(['Idle', 'Error', 'Paused'])

export type UpdateNodeConfigParams = WorkflowMutationHeader & {
  cliId: WorkflowCliId
  customCommandRef?: string | null
  model?: string | null
  effort?: WorkflowEffort
  prompt?: string
  mcpPolicy?: NodeMcpPolicy
  pinnedSkills?: string[]
}

type ValidatedTargetConfig =
  | {
      ok: true
      adapter: CliAdapter
      customCommandRef: string | null
      model: string | null
      effort: WorkflowEffort
      prompt?: string
      effortAdjusted: boolean
    }
  | WorkflowMutationFailure

async function validateTargetCliAndEffort(
  engine: WorkflowEngine,
  radar: CliRadarService,
  params: UpdateNodeConfigParams
): Promise<ValidatedTargetConfig> {
  const isShell = params.cliId === 'shell'
  const requestedModel = isShell ? null : params.model?.trim() ? params.model.trim() : null
  const requestedCustomRef = params.cliId === 'custom' ? (params.customCommandRef ?? null) : null
  const requestedEffort: WorkflowEffort = isShell ? null : (params.effort ?? null)
  let validatedPrompt: string | undefined
  if (params.prompt !== undefined) {
    if (!params.prompt.trim() || params.prompt.length > 32_768) {
      return failMutation(
        'SCHEMA_VALIDATION_FAILED',
        'Node prompt/command must be 1..32768 non-empty characters'
      )
    }
    validatedPrompt = params.prompt
  }

  if (
    params.cliId === 'custom' &&
    (!requestedCustomRef || !CUSTOM_REF_RE.test(requestedCustomRef))
  ) {
    return failMutation(
      'SCHEMA_VALIDATION_FAILED',
      'cliId="custom" requires a valid customCommandRef'
    )
  }

  const adapter = engine.adapters.resolve(params.cliId, requestedCustomRef)
  if (!adapter) {
    return failMutation('CLI_UNAVAILABLE', `CLI adapter for "${params.cliId}" is not registered`)
  }

  let resolvedEffort: WorkflowEffort = requestedEffort
  if (!isShell && params.cliId !== 'custom') {
    const radarRes = await radar.listClis(false)
    const cliEntry = radarRes.clis.find((c) => c.id === params.cliId)
    if (cliEntry && !cliEntry.adapterRegistered) {
      return failMutation('CLI_UNAVAILABLE', `CLI "${params.cliId}" adapter is not registered`)
    }
    if (cliEntry) {
      if (
        requestedModel !== null &&
        cliEntry.availableModels.length > 0 &&
        !cliEntry.availableModels.some((m) => m.id === requestedModel)
      ) {
        return failMutation(
          'SCHEMA_VALIDATION_FAILED',
          `Model "${requestedModel}" is not available for CLI "${params.cliId}"`
        )
      }
      resolvedEffort = normalizeEffortForModel(cliEntry, requestedModel, requestedEffort)
    }
  }

  return {
    ok: true,
    adapter,
    customCommandRef: requestedCustomRef,
    model: requestedModel,
    effort: resolvedEffort,
    ...(validatedPrompt !== undefined ? { prompt: validatedPrompt } : {}),
    effortAdjusted: resolvedEffort !== requestedEffort
  }
}

export async function executeUpdateNodeConfig(
  engine: WorkflowEngine,
  radar: CliRadarService,
  params: UpdateNodeConfigParams
): Promise<WorkflowMutationResult<{ nodeSpec: WorkflowNodeSpec; effortAdjusted: boolean }>> {
  const validated = await validateTargetCliAndEffort(engine, radar, params)
  if (!validated.ok) {
    return validated
  }

  const emitted: WorkflowEventRecord[] = []
  let updatedNode: NodeRuntimeRecord | undefined
  let updatedNodeSpec: WorkflowNodeSpec | undefined

  const err = await engine.withRunLock(params.runId, () => {
    const run = engine.db.getRun(params.runId)
    const node = engine.db.getNode(params.runId, params.nodeId)
    if (!run) {
      return failMutation('RUN_NOT_FOUND', `Run ${params.runId} not found`)
    }
    if (!node) {
      return failMutation('NODE_NOT_FOUND', `Node ${params.nodeId} not found`)
    }
    const specIdx = run.spec.nodes.findIndex((n) => n.nodeId === params.nodeId)
    if (specIdx === -1) {
      return failMutation('NODE_NOT_FOUND', `Node spec ${params.nodeId} not found`)
    }
    const guard = checkMutationHeaderGuards(params, node)
    if (guard) {
      return guard
    }
    if (run.state === 'Cancelled') {
      return failMutation(
        'INVALID_STATE_TRANSITION',
        'Cannot update node config on a Cancelled run',
        false,
        node
      )
    }
    if (
      engine.hasActiveNodeOp(run.runId, node.nodeId) ||
      engine.isNodeSealed(run.runId, node.nodeId)
    ) {
      return failMutation(
        'REVISION_CONFLICT',
        'Another control operation is currently mutating this node',
        true,
        node
      )
    }
    if (node.status === 'Running') {
      return failMutation(
        'INVALID_STATE_TRANSITION',
        'Node is already Running and its configuration cannot be modified',
        false,
        node
      )
    }
    if (!EDITABLE_NODE_STATUSES.has(node.status)) {
      return failMutation(
        'INVALID_STATE_TRANSITION',
        `Node in state ${node.status} is locked and its configuration cannot be modified`,
        false,
        node
      )
    }

    const currentSpec = run.spec.nodes[specIdx]
    const hasSuspendedSession = Boolean(
      node.nativeSessionId && node.nativeSessionId.trim().length > 0
    )
    if (node.status === 'Paused' && hasSuspendedSession && params.cliId !== currentSpec.cliId) {
      return failMutation(
        'INVALID_STATE_TRANSITION',
        'Paused node has an active session; switching CLI requires retry',
        false,
        node
      )
    }
    if (currentSpec.workspacePolicy === 'readonly_base' && !validated.adapter.supportsReadonly) {
      return failMutation(
        'READONLY_UNSUPPORTED',
        `Adapter ${params.cliId} cannot enforce readonly_base`,
        false,
        node
      )
    }

    const now = new Date().toISOString()
    const isShell = params.cliId === 'shell'
    const nextPinnedSkills = isShell
      ? []
      : params.pinnedSkills !== undefined
        ? [...new Set(params.pinnedSkills.map((s) => s.trim()).filter(Boolean))].slice(0, 12)
        : currentSpec.pinnedSkills
    const nextMcpPolicy = isShell
      ? undefined
      : (params.mcpPolicy ??
        currentSpec.mcpPolicy ??
        (currentSpec.workspacePolicy === 'readonly_base' ? 'disabled' : 'inherit'))
    const nextNodeSpec: WorkflowNodeSpec = {
      ...currentSpec,
      cliId: params.cliId,
      customCommandRef: validated.customCommandRef,
      model: validated.model,
      effort: validated.effort,
      ...(validated.prompt !== undefined ? { prompt: validated.prompt } : {}),
      ...(isShell
        ? { mcpPolicy: undefined, pinnedSkills: undefined }
        : { mcpPolicy: nextMcpPolicy, pinnedSkills: nextPinnedSkills })
    }
    const nextRunSpec: WorkflowSessionSpec = {
      ...run.spec,
      nodes: run.spec.nodes.map((item, idx) => (idx === specIdx ? nextNodeSpec : item))
    }

    engine.db.transaction(() => {
      engine.db.updateRunSpec(run.runId, nextRunSpec, now)
      node.revision += 1
      if (params.cliId !== currentSpec.cliId) {
        node.nativeSessionId = null
      }
      if (validated.prompt !== undefined) {
        node.promptOverride = null
      }
      engine.db.upsertNode(node, now)
      emitted.push(
        engine.db.appendEvent(
          run.runId,
          'node.config_updated',
          {
            nodeId: node.nodeId,
            cliId: nextNodeSpec.cliId,
            customCommandRef: nextNodeSpec.customCommandRef,
            model: nextNodeSpec.model,
            effort: nextNodeSpec.effort,
            prompt: nextNodeSpec.prompt,
            mcpPolicy: nextNodeSpec.mcpPolicy ?? null,
            pinnedSkills: nextNodeSpec.pinnedSkills ?? [],
            revision: node.revision
          },
          now
        )
      )
    })

    updatedNode = { ...node }
    updatedNodeSpec = nextNodeSpec
    return null
  })

  if (err) {
    return err
  }
  engine.broadcastEvents(emitted)
  return {
    ok: true,
    node: updatedNode,
    data: {
      nodeSpec: updatedNodeSpec!,
      effortAdjusted: validated.effortAdjusted
    }
  }
}
