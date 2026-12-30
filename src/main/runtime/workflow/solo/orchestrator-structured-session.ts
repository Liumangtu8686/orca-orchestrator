import { randomUUID } from 'node:crypto'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { supportedStructuredSeedOptions } from '../../agent-session/installation/structured-agent-runtime-metadata'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { deleteOrcaChat } from '../../../native-chat/chat-deletion/orca-chat-delete'
import { mintAgentSessionOperationId } from '../../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  commitStructuredAgentSessionCreate,
  prepareStructuredAgentSessionCreateForWorktree,
  structuredAgentSessionCreateIntentFingerprint
} from '../../rpc/methods/structured-sessions/creation/structured-agent-session-create'
import { resolveUncommittedStructuredCreate } from '../../rpc/methods/structured-sessions/creation/structured-agent-session-precommit-refusal'
import type { WorkflowCliId, WorkflowEffort } from '../../../../shared/workflow/workflow-types'
import type {
  SoloJournalTurnRecord,
  SoloThreadSegmentRecord
} from '../../../../shared/workflow/workflow-phase6d-types'
import {
  formatFriendlyWorkflowError,
  publicSoloErrorDetail
} from '../../../../shared/workflow/workflow-error-copy'
import {
  projectStructuredJournal,
  sessionIdFromNativeJournal,
  type ProjectedStructuredSolo
} from '../../../../shared/workflow/structured-session-projection'
import {
  resolveSoloSafeCwd,
  selectOrchestratorLaunch,
  structuredAgentForWorkflowCli
} from './solo-workspace'

const CALLER = { callerKey: 'orchestrator-solo' }

export type OpenedOrchestratorSession =
  | { ok: true; sessionId: string; runtimeFence: number }
  | { ok: false; message: string; detail: string | null }

export type OrchestratorSessionOpenInput = {
  cliId: WorkflowCliId
  model: string | null
  effort: WorkflowEffort
  workspaceDir: string | null
  title: string
}

async function installedHost(runtime: OrcaRuntimeService) {
  await runtime.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new Error('structured agent host unavailable')
  }
  return host
}

function seedOptions(agent: string, input: OrchestratorSessionOpenInput): Record<string, string> {
  const seed: Record<string, string> = {}
  if (input.model) {
    seed.model = input.model
  }
  if (input.effort) {
    seed.effort = input.effort
  }
  return supportedStructuredSeedOptions(agent, seed)
}

function refused(message: string): OpenedOrchestratorSession {
  const friendly = formatFriendlyWorkflowError(message, null)
  return { ok: false, message: friendly.message, detail: publicSoloErrorDetail(message) }
}

async function commitAt(
  runtime: OrcaRuntimeService,
  agent: string,
  input: OrchestratorSessionOpenInput,
  worktree: string,
  launchDirectory: string | null
): Promise<OpenedOrchestratorSession> {
  const sessionId = randomUUID()
  const options = seedOptions(agent, input)
  const optionsMode = options.model ? ('replace-model-selection' as const) : undefined
  const userConversationName = input.title.slice(0, 80)
  const base = {
    sessionId,
    clientOperationId: mintAgentSessionOperationId(Date.now()),
    expectedRuntimeFence: null,
    payloadFingerprint: ''
  }
  const envelope = {
    ...base,
    payloadFingerprint: structuredAgentSessionCreateIntentFingerprint({
      envelope: base,
      worktree,
      agent,
      options,
      optionsMode,
      userConversationName
    })
  }
  const prepared = await resolveUncommittedStructuredCreate(
    () =>
      prepareStructuredAgentSessionCreateForWorktree({
        runtime,
        ensureHost: () => installedHost(runtime),
        caller: CALLER,
        envelope,
        worktree,
        agent: agent as StructuredAgentId,
        atRest: true,
        ...(Object.keys(options).length > 0 ? { options } : {}),
        ...(optionsMode ? { optionsMode } : {}),
        userConversationName
      }),
    agent
  )
  if ('refusal' in prepared) {
    return refused(prepared.refusal.message)
  }
  const created = await commitStructuredAgentSessionCreate({
    runtime,
    caller: CALLER,
    prepared: launchDirectory ? { ...prepared, hostLaunchDirectory: launchDirectory } : prepared,
    activate: false,
    person: 'no-one'
  })
  if (!created.ok) {
    return refused(created.refusal.message)
  }
  const host = await installedHost(runtime)
  await host.tabs.setSessionTabVisibility(sessionId, false, undefined, { background: true })
  host.deps.store.updateRecord(sessionId, { kind: 'orchestrator-origin', now: Date.now() })
  return {
    ok: true,
    sessionId,
    runtimeFence: host.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? 1
  }
}

/** Background structured session: no classic tab, full tool launch, origin stamped after create. */
export async function createOrchestratorStructuredSession(
  runtime: OrcaRuntimeService,
  runDataRoot: string,
  input: OrchestratorSessionOpenInput
): Promise<OpenedOrchestratorSession> {
  const agent = structuredAgentForWorkflowCli(input.cliId)
  if (!agent) {
    return refused(`${input.cliId} 不能用于原生单聊，请换一个已安装的执行器。`)
  }
  const cwd = await resolveSoloSafeCwd(runDataRoot, input.workspaceDir, input.cliId)
  const plan = selectOrchestratorLaunch(input.workspaceDir, cwd)
  const opened = await commitAt(runtime, agent, input, plan.worktree, plan.launchDirectory)
  if (opened.ok || !input.workspaceDir?.trim()) {
    return opened
  }
  const scratch = await resolveSoloSafeCwd(runDataRoot, null, input.cliId)
  const fallback = selectOrchestratorLaunch(null, scratch)
  return commitAt(runtime, agent, input, fallback.worktree, fallback.launchDirectory)
}

export async function deleteOrchestratorStructuredSession(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<void> {
  await deleteOrcaChat(runtime, sessionId)
}

/** Read-only journal projection for one native segment. Missing sessions yield null. */
export async function readNativeSoloView(
  runtime: OrcaRuntimeService,
  segment: SoloThreadSegmentRecord
): Promise<ProjectedStructuredSolo | null> {
  const sessionId = sessionIdFromNativeJournal(segment.journalRelPath) ?? segment.nativeSessionId
  if (!sessionId) {
    return null
  }
  const host = getStructuredAgentSessionHost() ?? (await installedHost(runtime))
  try {
    const history = await host.history({ sessionId, direction: 'tail', limit: 400 })
    return projectStructuredJournal({
      segment,
      items: history.page.items,
      submissions: history.page.submissions
    })
  } catch {
    return null
  }
}

/** Flat turns for distill, including the in-flight bubble as a running record. */
export async function readNativeSoloTurns(
  runtime: OrcaRuntimeService,
  segment: SoloThreadSegmentRecord
): Promise<SoloJournalTurnRecord[]> {
  const view = await readNativeSoloView(runtime, segment)
  if (!view) {
    return []
  }
  if (!view.activeTurn) {
    return view.turns
  }
  const active = view.activeTurn
  return [
    ...view.turns,
    {
      turnId: active.turnId,
      clientTurnId: active.clientTurnId,
      segmentSeq: segment.seq,
      cliId: segment.cliId,
      model: segment.model,
      effort: segment.effort,
      userMessage: active.userMessage,
      attachments: active.attachments,
      assistantText: active.assistantText,
      toolActions: active.toolActions,
      usage: active.usage,
      durationMs: 0,
      status: 'running',
      error: view.error,
      createdAt: active.startedAt,
      completedAt: null
    }
  ]
}
