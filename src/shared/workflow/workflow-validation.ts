import { randomBytes } from 'node:crypto'
import {
  WORKFLOW_SCHEMA_VERSION,
  type EdgeTransferSpec,
  type ExpectedArtifactSpec,
  type RetryPolicySpec,
  type WorkflowEdgeSpec,
  type WorkflowNodeSpec,
  type WorkflowSessionSpec
} from './workflow-types'

const SESSION_ID_RE = /^sess_[a-z0-9_-]{8,48}$/
const RUN_ID_RE = /^run_[a-z0-9_-]{8,32}$/
const THREAD_ID_RE = /^(?:thr|run)_[a-z0-9_-]{6,48}$/
const NODE_ID_RE = /^[a-z][a-z0-9_-]{1,31}$/
const EDGE_ID_RE = /^edge_[a-z0-9_-]{2,48}$/
const ARTIFACT_NAME_RE = /^[a-zA-Z0-9._-]{1,64}$/
const CUSTOM_REF_RE = /^[a-z0-9_-]{1,48}$/
const GIT_OID_RE = /^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/

export const SYSTEM_OVERHEAD_BYTES = 2048
export const MAX_NODES = 64
export const MAX_EDGES = 128

export type WorkflowAdmissionResult =
  | { ok: true; spec: WorkflowSessionSpec; topoOrder: string[] }
  | { ok: false; errors: string[] }

export type ValidationOptions = {
  registeredCustomRefs?: ReadonlySet<string>
}

export function generateLowercaseId(
  prefix:
    | 'sess'
    | 'run'
    | 'att'
    | 'exec'
    | 'op'
    | 'inj'
    | 'man'
    | 'mf'
    | 'cln'
    | 'brd'
    | 'cmp'
    | 'solo'
    | 'trn'
    | 'apr'
    | 'fb'
    | 'group'
    | 'blueprint'
): string {
  return `${prefix}_${randomBytes(6).toString('hex')}`
}

export function isSafeRelativeArtifactPath(relPath: string): boolean {
  if (!relPath || relPath.length > 240) {
    return false
  }
  if (relPath.startsWith('/') || relPath.startsWith('\\') || /^[a-zA-Z]:/.test(relPath)) {
    return false
  }
  const segments = relPath.split(/[\\/]/)
  return segments.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
}

function normalizeRetryPolicy(raw?: Partial<RetryPolicySpec>): RetryPolicySpec {
  return {
    maxAutoRetries: raw?.maxAutoRetries ?? 0,
    backoffMs: raw?.backoffMs ?? 3000
  }
}

function normalizeArtifact(raw: Partial<ExpectedArtifactSpec>): ExpectedArtifactSpec {
  return {
    name: String(raw.name ?? ''),
    path: String(raw.path ?? ''),
    required: raw.required ?? false
  }
}

export type RawWorkflowNodeInput = Omit<
  Partial<WorkflowNodeSpec>,
  'retryPolicy' | 'expectedArtifacts'
> & {
  retryPolicy?: Partial<RetryPolicySpec>
  expectedArtifacts?: Partial<ExpectedArtifactSpec>[]
}

export type RawWorkflowEdgeInput = Omit<Partial<WorkflowEdgeSpec>, 'transfer'> & {
  transfer?: Partial<EdgeTransferSpec>
}

export type RawAutonomousConfigInput = {
  cliId: WorkflowNodeSpec['cliId']
  model?: string | null
  effort?: WorkflowNodeSpec['effort']
  goal: string
  workspacePolicy: WorkflowNodeSpec['workspacePolicy']
}

export type RawWorkflowSessionInput = Omit<
  Partial<WorkflowSessionSpec>,
  'nodes' | 'edges' | 'repoPath' | 'baseRef' | 'baseCommitSha' | 'autonomousConfig'
> & {
  sessionId: string
  mode: WorkflowSessionSpec['mode']
  autonomousConfig?: RawAutonomousConfigInput | null
  repoPath?: string | null
  baseRef?: string | null
  baseCommitSha?: string | null
  nodes: RawWorkflowNodeInput[]
  edges?: RawWorkflowEdgeInput[]
}

function normalizePinnedSkills(raw?: readonly string[]): string[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return []
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const trimmed = String(item ?? '').trim()
    if (!trimmed || seen.has(trimmed)) {
      continue
    }
    seen.add(trimmed)
    out.push(trimmed)
    if (out.length >= 12) {
      break
    }
  }
  return out
}

function normalizeNode(
  raw: RawWorkflowNodeInput,
  defaultWorkspacePolicy: WorkflowNodeSpec['workspacePolicy']
): WorkflowNodeSpec {
  const cliId = raw.cliId ?? 'codex'
  const isShell = cliId === 'shell'
  const workspacePolicy = raw.workspacePolicy ?? defaultWorkspacePolicy
  const defaultMcpPolicy = workspacePolicy === 'readonly_base' ? 'disabled' : 'inherit'
  return {
    nodeId: String(raw.nodeId ?? ''),
    title: String(raw.title ?? ''),
    cliId,
    customCommandRef: isShell ? null : (raw.customCommandRef ?? null),
    model: isShell ? null : (raw.model ?? null),
    effort: isShell ? null : (raw.effort ?? null),
    prompt: String(raw.prompt ?? ''),
    role: raw.role ?? 'executor',
    workspacePolicy,
    approvalPolicy: raw.approvalPolicy ?? 'auto',
    ...(isShell ? {} : { mcpPolicy: raw.mcpPolicy ?? defaultMcpPolicy }),
    ...(isShell ? {} : { pinnedSkills: normalizePinnedSkills(raw.pinnedSkills) }),
    turnTimeoutMs: raw.turnTimeoutMs ?? 300_000,
    hardTimeoutMs: raw.hardTimeoutMs ?? 1_800_000,
    retryPolicy: normalizeRetryPolicy(raw.retryPolicy),
    expectedArtifacts: (raw.expectedArtifacts ?? []).map(normalizeArtifact),
    contextBudgetBytes: raw.contextBudgetBytes ?? 131_072
  }
}

function normalizeTransfer(raw?: Partial<EdgeTransferSpec>): EdgeTransferSpec {
  return {
    includeGitDiff: raw?.includeGitDiff ?? true,
    applyPatchToWorkspace: raw?.applyPatchToWorkspace ?? false,
    includeSummary: raw?.includeSummary ?? true,
    artifactNames: [...(raw?.artifactNames ?? [])],
    maxDiffBytes: raw?.maxDiffBytes ?? 65_536
  }
}

function normalizeEdge(raw: RawWorkflowEdgeInput): WorkflowEdgeSpec {
  return {
    edgeId: String(raw.edgeId ?? ''),
    from: String(raw.from ?? ''),
    to: String(raw.to ?? ''),
    kind: raw.kind ?? 'data_and_order',
    transfer: normalizeTransfer(raw.transfer)
  }
}

/** Returns true if any node or autonomous config requires a Git repository. */
export function specRequiresGitRepo(
  spec: Pick<WorkflowSessionSpec, 'nodes' | 'orchestrationMode' | 'autonomousConfig'>
): boolean {
  if (spec.orchestrationMode === 'autonomous' && spec.autonomousConfig) {
    const p = spec.autonomousConfig.workspacePolicy
    if (p === 'isolated_worktree' || p === 'readonly_base') {
      return true
    }
  }
  return spec.nodes.some(
    (n) => n.workspacePolicy === 'isolated_worktree' || n.workspacePolicy === 'readonly_base'
  )
}

/** Explicitly materializes all default values before validation and persistence. */
export function normalizeWorkflowSessionSpec(raw: RawWorkflowSessionInput): WorkflowSessionSpec {
  const repoPath = raw.repoPath?.trim() ? raw.repoPath.trim() : null
  const baseRef = raw.baseRef?.trim() ? raw.baseRef.trim() : null
  const defaultPolicy: WorkflowNodeSpec['workspacePolicy'] =
    repoPath && baseRef ? 'isolated_worktree' : repoPath ? 'ephemeral_dir' : 'none'
  const runId = raw.runId ?? generateLowercaseId('run')
  const orchestrationMode =
    raw.mode === 'dag_workflow' ? (raw.orchestrationMode ?? 'plan') : undefined
  const autonomousConfig =
    orchestrationMode === 'autonomous' && raw.autonomousConfig
      ? {
          cliId: raw.autonomousConfig.cliId,
          model: raw.autonomousConfig.model ?? null,
          effort: raw.autonomousConfig.effort ?? null,
          goal: raw.autonomousConfig.goal.trim(),
          workspacePolicy: raw.autonomousConfig.workspacePolicy ?? defaultPolicy
        }
      : undefined
  return {
    schemaVersion: WORKFLOW_SCHEMA_VERSION,
    sessionId: raw.sessionId,
    runId,
    ...(raw.threadId?.trim() ? { threadId: raw.threadId.trim() } : {}),
    ...(typeof raw.roundIndex === 'number' ? { roundIndex: raw.roundIndex } : {}),
    title: raw.title ?? `${raw.mode}:${raw.sessionId}`,
    mode: raw.mode,
    ...(orchestrationMode ? { orchestrationMode } : {}),
    ...(autonomousConfig ? { autonomousConfig } : {}),
    repoPath,
    baseRef,
    ...(raw.baseCommitSha ? { baseCommitSha: raw.baseCommitSha } : {}),
    concurrencyLimit: raw.concurrencyLimit ?? 3,
    globalConstraints: [...(raw.globalConstraints ?? [])],
    nodes: raw.nodes.map((n) => normalizeNode(n, defaultPolicy)),
    edges: (raw.edges ?? []).map(normalizeEdge)
  }
}

function validateNodeBasics(
  node: WorkflowNodeSpec,
  constraintsBytes: number,
  options: ValidationOptions,
  errors: string[]
): void {
  if (!NODE_ID_RE.test(node.nodeId)) {
    errors.push(`Invalid nodeId "${node.nodeId}": must match lowercase ${NODE_ID_RE}`)
  }
  if (!node.title.trim() || node.title.length > 120) {
    errors.push(`Node "${node.nodeId}" title must be 1..120 characters`)
  }
  if (!node.prompt.trim() || node.prompt.length > 32_768) {
    errors.push(`Node "${node.nodeId}" prompt must be 1..32768 characters`)
  }
  if (node.cliId === 'shell') {
    if (node.model !== null || node.effort !== null) {
      errors.push(`Node "${node.nodeId}" with cliId="shell" must have model=null and effort=null`)
    }
    if (node.workspacePolicy === 'readonly_base') {
      errors.push(
        `Node "${node.nodeId}" with cliId="shell" cannot run on readonly_base; use isolated_worktree, ephemeral_dir, or none`
      )
    }
  }
  if (node.cliId === 'custom') {
    if (!node.customCommandRef || !CUSTOM_REF_RE.test(node.customCommandRef)) {
      errors.push(`Node "${node.nodeId}" with cliId="custom" requires valid customCommandRef`)
    } else if (
      options.registeredCustomRefs &&
      !options.registeredCustomRefs.has(node.customCommandRef)
    ) {
      errors.push(
        `Node "${node.nodeId}" customCommandRef "${node.customCommandRef}" is not registered`
      )
    }
  }
  if (node.turnTimeoutMs < 10_000 || node.turnTimeoutMs > 1_800_000) {
    errors.push(`Node "${node.nodeId}" turnTimeoutMs out of bounds (10s..30m)`)
  }
  if (node.hardTimeoutMs < node.turnTimeoutMs || node.hardTimeoutMs > 7_200_000) {
    errors.push(`Node "${node.nodeId}" hardTimeoutMs must be >= turnTimeoutMs and <= 2h`)
  }
  if (node.contextBudgetBytes < 8192 || node.contextBudgetBytes > 524_288) {
    errors.push(`Node "${node.nodeId}" contextBudgetBytes out of bounds (8KB..512KB)`)
  }
  if (node.cliId !== 'shell') {
    const requiredBytes =
      Buffer.byteLength(node.prompt, 'utf8') + constraintsBytes + SYSTEM_OVERHEAD_BYTES
    if (requiredBytes > node.contextBudgetBytes) {
      errors.push(
        `Node "${node.nodeId}" prompt + constraints (${requiredBytes}B) exceed contextBudgetBytes (${node.contextBudgetBytes}B)`
      )
    }
  }
  if (
    node.mcpPolicy !== undefined &&
    node.mcpPolicy !== 'inherit' &&
    node.mcpPolicy !== 'disabled'
  ) {
    errors.push(`Node "${node.nodeId}" has invalid mcpPolicy "${String(node.mcpPolicy)}"`)
  }
  if (node.pinnedSkills !== undefined) {
    if (!Array.isArray(node.pinnedSkills) || node.pinnedSkills.length > 12) {
      errors.push(`Node "${node.nodeId}" pinnedSkills must be an array of at most 12 entries`)
    } else if (
      node.pinnedSkills.some((s) => typeof s !== 'string' || !s.trim() || s.length > 120)
    ) {
      errors.push(`Node "${node.nodeId}" pinnedSkills entries must be 1..120 non-empty characters`)
    }
  }
  for (const art of node.expectedArtifacts) {
    if (!ARTIFACT_NAME_RE.test(art.name)) {
      errors.push(`Node "${node.nodeId}" has invalid artifact name "${art.name}"`)
    }
    if (!isSafeRelativeArtifactPath(art.path)) {
      errors.push(`Node "${node.nodeId}" artifact "${art.name}" path "${art.path}" is unsafe`)
    }
  }
}

function kahnTopologicalSort(
  nodes: WorkflowNodeSpec[],
  edges: WorkflowEdgeSpec[]
): string[] | null {
  const inDegree = new Map<string, number>()
  const adj = new Map<string, string[]>()
  for (const n of nodes) {
    inDegree.set(n.nodeId, 0)
    adj.set(n.nodeId, [])
  }
  for (const e of edges) {
    adj.get(e.from)?.push(e.to)
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1)
  }
  const queue = [...inDegree.entries()].filter(([, d]) => d === 0).map(([id]) => id)
  const order: string[] = []
  while (queue.length > 0) {
    const current = queue.shift()!
    order.push(current)
    for (const next of adj.get(current) ?? []) {
      const deg = (inDegree.get(next) ?? 0) - 1
      inDegree.set(next, deg)
      if (deg === 0) {
        queue.push(next)
      }
    }
  }
  return order.length === nodes.length ? order : null
}

/** Full Phase 1 v1.1 Admission validation (schema + DAG + uniqueness + budgets + linear patch guards). */
export function validateWorkflowSessionSpec(
  spec: WorkflowSessionSpec,
  options: ValidationOptions = {}
): WorkflowAdmissionResult {
  const errors: string[] = []
  if (spec.schemaVersion !== WORKFLOW_SCHEMA_VERSION) {
    errors.push(`Unsupported schemaVersion "${spec.schemaVersion}"`)
  }
  if (!SESSION_ID_RE.test(spec.sessionId)) {
    errors.push(`Invalid sessionId "${spec.sessionId}" (must be lowercase)`)
  }
  if (!RUN_ID_RE.test(spec.runId)) {
    errors.push(`Invalid runId "${spec.runId}" (must be lowercase)`)
  }
  if (spec.threadId !== undefined && !THREAD_ID_RE.test(spec.threadId)) {
    errors.push(`Invalid threadId "${spec.threadId}"`)
  }
  if (
    spec.roundIndex !== undefined &&
    (!Number.isInteger(spec.roundIndex) || spec.roundIndex < 1 || spec.roundIndex > 1000)
  ) {
    errors.push('roundIndex must be an integer in 1..1000')
  }
  const requiresGit = specRequiresGitRepo(spec)
  if (requiresGit && (!spec.repoPath?.trim() || !spec.baseRef?.trim())) {
    errors.push(
      'repoPath and baseRef must be non-empty when any node uses isolated_worktree or readonly_base'
    )
  }
  if (spec.baseCommitSha && !GIT_OID_RE.test(spec.baseCommitSha)) {
    errors.push(`Invalid baseCommitSha "${spec.baseCommitSha}" (expected 40 or 64 hex chars)`)
  }
  if (
    !Number.isInteger(spec.concurrencyLimit) ||
    spec.concurrencyLimit < 1 ||
    spec.concurrencyLimit > 8
  ) {
    errors.push('concurrencyLimit must be an integer in 1..8')
  }
  if (spec.mode === 'single_chat' && (spec.nodes.length !== 1 || spec.edges.length !== 0)) {
    errors.push('single_chat mode requires exactly 1 node and 0 edges')
  }
  const isAutonomous = spec.mode === 'dag_workflow' && spec.orchestrationMode === 'autonomous'
  if (isAutonomous) {
    if (!spec.autonomousConfig?.goal?.trim()) {
      errors.push('autonomous mode requires autonomousConfig.goal')
    }
    if (spec.autonomousConfig?.cliId === 'shell') {
      errors.push('autonomous coordinator cannot use cliId="shell"')
    }
    if (spec.nodes.length > MAX_NODES) {
      errors.push(`nodes count must be in 0..${MAX_NODES}`)
    }
  } else if (spec.nodes.length < 1 || spec.nodes.length > MAX_NODES) {
    errors.push(`nodes count must be in 1..${MAX_NODES}`)
  }
  if (spec.edges.length > MAX_EDGES) {
    errors.push(`edges count must be <= ${MAX_EDGES}`)
  }

  const constraintsBytes = Buffer.byteLength(spec.globalConstraints.join('\n'), 'utf8')
  const nodeMap = new Map<string, WorkflowNodeSpec>()
  for (const node of spec.nodes) {
    if (nodeMap.has(node.nodeId)) {
      errors.push(`Duplicate nodeId "${node.nodeId}"`)
    } else {
      nodeMap.set(node.nodeId, node)
    }
    validateNodeBasics(node, constraintsBytes, options, errors)
  }

  const edgeIds = new Set<string>()
  const edgePairs = new Set<string>()
  const patchApplyCount = new Map<string, number>()
  const inEdgeCount = new Map<string, number>()
  for (const edge of spec.edges) {
    if (!EDGE_ID_RE.test(edge.edgeId)) {
      errors.push(`Invalid edgeId "${edge.edgeId}"`)
    }
    if (edgeIds.has(edge.edgeId)) {
      errors.push(`Duplicate edgeId "${edge.edgeId}"`)
    }
    edgeIds.add(edge.edgeId)
    if (!nodeMap.has(edge.from) || !nodeMap.has(edge.to)) {
      errors.push(`Edge "${edge.edgeId}" references unknown node(s): ${edge.from} -> ${edge.to}`)
      continue
    }
    if (edge.from === edge.to) {
      errors.push(`Self-loop detected on node "${edge.from}"`)
    }
    const pairKey = `${edge.from}->${edge.to}`
    if (edgePairs.has(pairKey)) {
      errors.push(`Duplicate edge between ${edge.from} and ${edge.to}`)
    }
    edgePairs.add(pairKey)
    inEdgeCount.set(edge.to, (inEdgeCount.get(edge.to) ?? 0) + 1)
    if (edge.transfer.applyPatchToWorkspace) {
      patchApplyCount.set(edge.to, (patchApplyCount.get(edge.to) ?? 0) + 1)
      const target = nodeMap.get(edge.to)!
      if (target.workspacePolicy !== 'isolated_worktree') {
        errors.push(
          `Edge "${edge.edgeId}" cannot set applyPatchToWorkspace on readonly_base node "${edge.to}"`
        )
      }
    }
  }
  for (const [nodeId, count] of patchApplyCount) {
    if (count > 1 || (inEdgeCount.get(nodeId) ?? 0) > 1) {
      errors.push(
        `Fan-in node "${nodeId}" cannot enable applyPatchToWorkspace (allowed only on single-incoming linear edge)`
      )
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors }
  }
  const topoOrder = kahnTopologicalSort(spec.nodes, spec.edges)
  if (!topoOrder) {
    return { ok: false, errors: ['Workflow graph contains a cycle; strict DAG required'] }
  }
  return { ok: true, spec, topoOrder }
}
