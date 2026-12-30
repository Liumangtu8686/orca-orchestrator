import type { OrcaRuntimeService } from '../../orca-runtime'
import type {
  SoloJournalTurnRecord,
  SoloThreadHeaderRecord,
  SoloThreadSegmentRecord,
  SoloThreadSnapshot,
  SoloUnifiedThreadListItem
} from '../../../../shared/workflow/workflow-phase6d-types'
import { buildCompactHandoffSummary } from './solo-journal-store'
import { SoloJournalStore } from './solo-journal-store'
import { buildLegacyRunHandoffSummary, listUnifiedSoloThreads } from './solo-thread-queries'
import {
  createOrchestratorStructuredSession,
  deleteOrchestratorStructuredSession,
  readNativeSoloTurns,
  readNativeSoloView,
  type OpenedOrchestratorSession,
  type OrchestratorSessionOpenInput
} from './orchestrator-structured-session'
import {
  nativeJournalPointer,
  sessionIdFromNativeJournal,
  type ProjectedStructuredSolo
} from '../../../../shared/workflow/structured-session-projection'
import {
  formatFriendlyWorkflowError,
  publicSoloErrorDetail
} from '../../../../shared/workflow/workflow-error-copy'
import { generateLowercaseId } from '../../../../shared/workflow/workflow-validation'
import type {
  WorkflowCliId,
  WorkflowEffort,
  WorkflowErrorCode,
  WorkflowMutationResult
} from '../../../../shared/workflow/workflow-types'
import type { WorkflowDb } from '../db/workflow-db'

function failSolo<T>(
  code: WorkflowErrorCode,
  message: string,
  detail?: string | null
): WorkflowMutationResult<T> {
  return {
    ok: false,
    code,
    message,
    retryable: code !== 'SCHEMA_VALIDATION_FAILED',
    ...(detail ? { detail } : {})
  }
}

export type EnsureSoloSessionParams = {
  threadId?: string | null
  fromLegacyRunId?: string | null
  message: string
  cliId?: WorkflowCliId
  model?: string | null
  effort?: WorkflowEffort
  workspaceDir?: string | null
  openingTurnId?: string | null
}

export type SettleSoloThreadParams = {
  threadId: string
  status: 'idle' | 'error' | 'interrupted'
  message?: string
  detail?: string | null
}

export type SoloNativeHost = {
  openSession: (input: OrchestratorSessionOpenInput) => Promise<OpenedOrchestratorSession>
  deleteSession: (sessionId: string) => Promise<void>
  readNativeTurns: (segment: SoloThreadSegmentRecord) => Promise<SoloJournalTurnRecord[]>
  readNativeView?: (segment: SoloThreadSegmentRecord) => Promise<ProjectedStructuredSolo | null>
}

function makeTitle(message: string): string {
  return message.replace(/\s+/g, ' ').trim().slice(0, 36) || '新对话'
}

function sameTarget(
  segment: SoloThreadSegmentRecord | null,
  cliId: WorkflowCliId,
  model: string | null,
  effort: WorkflowEffort,
  workspaceDir: string | null
): boolean {
  return Boolean(
    segment &&
    sessionIdFromNativeJournal(segment.journalRelPath) &&
    segment.cliId === cliId &&
    (segment.model ?? null) === model &&
    (segment.effort ?? null) === (effort ?? null) &&
    (segment.workspaceDir ?? null) === workspaceDir
  )
}

export class OrchestratorNativeSoloService {
  readonly journalStore: SoloJournalStore
  private readonly runDataRoot: string
  private readonly threadLocks = new Map<string, Promise<unknown>>()
  private cleanupTail: Promise<void> = Promise.resolve()
  private readonly inflightCreates = new Map<
    string,
    Promise<WorkflowMutationResult<EnsureSoloSessionData>>
  >()

  constructor(
    private readonly db: WorkflowDb,
    options: { runDataRoot: string }
  ) {
    this.runDataRoot = options.runDataRoot
    this.journalStore = new SoloJournalStore(options.runDataRoot)
  }

  /** Production host binding. Tests pass their own `SoloNativeHost` instead. */
  nativeHost(runtime: OrcaRuntimeService): SoloNativeHost {
    return {
      openSession: (input) => createOrchestratorStructuredSession(runtime, this.runDataRoot, input),
      deleteSession: (sessionId) => deleteOrchestratorStructuredSession(runtime, sessionId),
      readNativeTurns: (segment) => readNativeSoloTurns(runtime, segment),
      readNativeView: (segment) => readNativeSoloView(runtime, segment)
    }
  }

  recoverOnStartup(): number {
    return this.db.solo.markInterruptedOnStartup(new Date().toISOString())
  }

  async dispose(): Promise<void> {
    await this.cleanupTail
  }

  /** Session and journal removal hit the agent host and the disk. Callers already committed SQLite. */
  private enqueueThreadCleanup(work: () => Promise<void>): void {
    this.cleanupTail = this.cleanupTail.then(work, work).catch(() => undefined)
  }

  listUnifiedThreads(
    params: { search?: string; limit?: number } = {}
  ): SoloUnifiedThreadListItem[] {
    return listUnifiedSoloThreads(this.db, new Map(), params)
  }

  private withThreadLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.threadLocks.get(key) ?? Promise.resolve()
    const next = prev.catch(() => {}).then(fn)
    this.threadLocks.set(key, next)
    void next.finally(() => {
      if (this.threadLocks.get(key) === next) {
        this.threadLocks.delete(key)
      }
    })
    return next
  }

  async getThread(
    threadId: string,
    host?: SoloNativeHost | null
  ): Promise<SoloThreadSnapshot | null> {
    const header = this.db.solo.getThread(threadId)
    if (!header) {
      return null
    }
    const segments = this.db.solo.listSegments(threadId)
    return this.snapshotOf(header, segments, host ?? null)
  }

  async ensureSession(
    params: EnsureSoloSessionParams,
    host: SoloNativeHost | null
  ): Promise<WorkflowMutationResult<EnsureSoloSessionData>> {
    const trimmed = params.message.trim()
    if (!trimmed) {
      return failSolo('SCHEMA_VALIDATION_FAILED', '请输入消息内容。')
    }
    if (!host) {
      return failSolo('INTERNAL_ERROR', '原生会话主机不可用。')
    }
    const run = (): Promise<WorkflowMutationResult<EnsureSoloSessionData>> =>
      this.ensureUnlocked(params, trimmed, host)
    const opening = params.openingTurnId?.trim()
    if (!params.threadId && opening) {
      const existing = this.inflightCreates.get(opening)
      if (existing) {
        return existing
      }
      const created = run().finally(() => this.inflightCreates.delete(opening))
      this.inflightCreates.set(opening, created)
      return created
    }
    return params.threadId ? this.withThreadLock(params.threadId, run) : run()
  }

  settleThread(params: SettleSoloThreadParams): WorkflowMutationResult<{ settled: boolean }> {
    const existing = this.db.solo.getThread(params.threadId)
    if (!existing) {
      return { ok: true, data: { settled: false } }
    }
    const now = new Date().toISOString()
    const error =
      params.status === 'idle'
        ? null
        : {
            code: params.status === 'interrupted' ? 'INTERRUPTED' : 'INTERNAL_ERROR',
            message: formatFriendlyWorkflowError(params.message || 'internal', existing.cliId)
              .message,
            detail: params.detail ? publicSoloErrorDetail(params.detail) : null,
            recoverable: true
          }
    this.db.solo.settleThreadState(params.threadId, params.status, error, now)
    return { ok: true, data: { settled: true } }
  }

  async updateThreadModel(params: {
    threadId: string
    cliId: WorkflowCliId
    model?: string | null
    effort?: WorkflowEffort
    workspaceDir?: string | null
  }): Promise<WorkflowMutationResult<{ thread: SoloThreadHeaderRecord }>> {
    const existing = this.db.solo.getThread(params.threadId)
    if (!existing) {
      return failSolo('RUN_NOT_FOUND', `未找到会话 ${params.threadId}`)
    }
    const updated = this.db.solo.updateThreadModel(
      params.threadId,
      {
        cliId: params.cliId,
        model: params.model !== undefined ? params.model : existing.model,
        effort: params.effort !== undefined ? params.effort : existing.effort,
        workspaceDir:
          params.workspaceDir !== undefined ? params.workspaceDir : existing.workspaceDir
      },
      new Date().toISOString()
    )
    return updated
      ? { ok: true, data: { thread: updated } }
      : failSolo('RUN_NOT_FOUND', `未找到会话 ${params.threadId}`)
  }

  setThreadPinned(
    threadId: string,
    pinned: boolean
  ): WorkflowMutationResult<{ thread: SoloThreadHeaderRecord }> {
    const updated = this.db.solo.setThreadPinned(threadId, pinned, new Date().toISOString())
    return updated
      ? { ok: true, data: { thread: updated } }
      : failSolo('RUN_NOT_FOUND', `未找到会话 ${threadId}`)
  }

  async deleteThread(
    threadId: string,
    host?: SoloNativeHost | null
  ): Promise<WorkflowMutationResult<{ deleted: boolean }>> {
    const outcome = await this.withThreadLock(threadId, async () => {
      const existing = this.db.solo.getThread(threadId)
      if (!existing) {
        return { deleted: false, segments: [] as SoloThreadSegmentRecord[] }
      }
      const segments = this.db.solo.listSegments(threadId)
      const deleted = this.db.transaction(() => this.db.solo.deleteThread(threadId))
      return { deleted, segments }
    })
    if (outcome.deleted) {
      const segments = outcome.segments
      this.enqueueThreadCleanup(async () => {
        if (host) {
          await Promise.all(
            segments.map(async (segment) => {
              const sessionId = sessionIdFromNativeJournal(segment.journalRelPath)
              if (!sessionId) {
                return
              }
              await host.deleteSession(sessionId).catch(() => undefined)
            })
          )
        }
        await this.journalStore.deleteThreadJournals(threadId, segments).catch(() => undefined)
      })
    }
    return { ok: true, data: { deleted: outcome.deleted } }
  }

  private async ensureUnlocked(
    params: EnsureSoloSessionParams,
    trimmed: string,
    host: SoloNativeHost
  ): Promise<WorkflowMutationResult<EnsureSoloSessionData>> {
    const now = new Date().toISOString()
    let header = params.threadId ? this.db.solo.getThread(params.threadId) : null
    if (params.threadId && !header) {
      return failSolo('RUN_NOT_FOUND', `未找到会话 ${params.threadId}`)
    }
    const legacy =
      !header && params.fromLegacyRunId
        ? buildLegacyRunHandoffSummary(this.db, params.fromLegacyRunId)
        : null
    const threadId = header?.threadId ?? generateLowercaseId('solo')
    const cliId = params.cliId ?? header?.cliId ?? legacy?.cliId ?? 'agy'
    const model =
      params.model !== undefined ? params.model : (header?.model ?? legacy?.model ?? null)
    const effort =
      params.effort !== undefined ? params.effort : (header?.effort ?? legacy?.effort ?? null)
    const workspaceDir =
      params.workspaceDir !== undefined
        ? params.workspaceDir
        : (header?.workspaceDir ?? legacy?.workspaceDir ?? null)
    const prior = header ? this.db.solo.listSegments(threadId) : []
    const latest = prior.at(-1) ?? null
    const reuse = sameTarget(latest, cliId, model, effort, workspaceDir)
    let handoffPrefix: string | null = legacy?.summary ?? null
    let segment = latest
    let runtimeFence: number | null = null
    if (!reuse || !segment) {
      if (!handoffPrefix && header && prior.length > 0) {
        handoffPrefix = buildCompactHandoffSummary(await this.readTurns(prior, host))
      }
      const opened = await host.openSession({
        cliId,
        model,
        effort,
        workspaceDir,
        title: header?.title || legacy?.title || makeTitle(trimmed)
      })
      if (!opened.ok) {
        return failSolo('INTERNAL_ERROR', opened.message, opened.detail)
      }
      runtimeFence = opened.runtimeFence
      const seq = (latest?.seq ?? 0) + 1
      const createdSegment: SoloThreadSegmentRecord = {
        threadId,
        seq,
        nativeSessionId: opened.sessionId,
        cliId,
        model,
        effort,
        workspaceDir,
        journalRelPath: nativeJournalPointer(opened.sessionId),
        createdAt: now
      }
      segment = createdSegment
      if (!header) {
        const createdHeader: SoloThreadHeaderRecord = {
          threadId,
          kind: 'structured_session',
          activeNativeSessionId: opened.sessionId,
          runId: null,
          supersededRunId: params.fromLegacyRunId ?? null,
          title: legacy?.title || makeTitle(trimmed),
          cliId,
          model,
          effort,
          workspaceDir,
          lastStatus: 'idle',
          lastError: null,
          pinned: false,
          createdAt: now,
          updatedAt: now
        }
        header = createdHeader
        this.db.transaction(() => {
          this.db.solo.insertThread(createdHeader, null)
          this.db.solo.appendSegment(createdSegment)
        })
      } else {
        const existing = header
        this.db.transaction(() => {
          this.db.solo.appendSegment(createdSegment)
          this.db.solo.updateThreadActiveSession(
            threadId,
            opened.sessionId,
            { cliId, model, effort, workspaceDir },
            now
          )
          this.db.solo.setThreadKind(threadId, 'structured_session', now)
        })
        header = this.db.solo.getThread(threadId) ?? existing
      }
    } else if (header && header.kind !== 'structured_session') {
      this.db.solo.setThreadKind(threadId, 'structured_session', now)
      header = this.db.solo.getThread(threadId) ?? header
    }
    if (!header || !segment) {
      return failSolo('INTERNAL_ERROR', '没能记下这次单聊。')
    }
    if (params.openingTurnId) {
      this.db.solo.markTurnOpen(threadId, params.openingTurnId, now)
      header = this.db.solo.getThread(threadId) ?? header
    }
    const segments = this.db.solo.listSegments(threadId)
    const sessionId = sessionIdFromNativeJournal(segment.journalRelPath) ?? segment.nativeSessionId
    return {
      ok: true,
      data: {
        threadId,
        sessionId,
        runtimeFence,
        handoffPrefix,
        segmentSeq: segment.seq,
        snapshot: await this.snapshotOf(header, segments, host)
      }
    }
  }

  private async readTurns(
    segments: readonly SoloThreadSegmentRecord[],
    host: SoloNativeHost
  ): Promise<SoloJournalTurnRecord[]> {
    const legacy = await this.journalStore.readThreadTurns(segments)
    const native: SoloJournalTurnRecord[] = []
    for (const segment of segments) {
      if (sessionIdFromNativeJournal(segment.journalRelPath)) {
        native.push(...(await host.readNativeTurns(segment)))
      }
    }
    return [...legacy, ...native]
  }

  private async snapshotOf(
    header: SoloThreadHeaderRecord,
    segments: readonly SoloThreadSegmentRecord[],
    host: SoloNativeHost | null
  ): Promise<SoloThreadSnapshot> {
    const turns = await this.journalStore.readThreadTurns(segments)
    let activeTurn: SoloThreadSnapshot['activeTurn'] = null
    const latest = segments.at(-1) ?? null
    if (host) {
      for (const segment of segments) {
        if (!sessionIdFromNativeJournal(segment.journalRelPath)) {
          continue
        }
        const view = host.readNativeView ? await host.readNativeView(segment) : null
        const nativeTurns = view ? view.turns : await host.readNativeTurns(segment)
        if (segment === latest && view?.activeTurn) {
          activeTurn = view.activeTurn
          turns.push(...nativeTurns)
        } else {
          turns.push(...nativeTurns)
          if (view?.activeTurn) {
            turns.push({
              turnId: view.activeTurn.turnId,
              clientTurnId: view.activeTurn.clientTurnId,
              segmentSeq: segment.seq,
              cliId: segment.cliId,
              model: segment.model,
              effort: segment.effort,
              userMessage: view.activeTurn.userMessage,
              attachments: view.activeTurn.attachments,
              assistantText: view.activeTurn.assistantText,
              toolActions: view.activeTurn.toolActions,
              usage: view.activeTurn.usage,
              durationMs: 0,
              status: 'interrupted',
              error: null,
              createdAt: view.activeTurn.startedAt,
              completedAt: null
            })
          }
        }
      }
    }
    return { thread: header, segments: [...segments], turns, activeTurn, latestSeq: turns.length }
  }
}

type EnsureSoloSessionData = {
  threadId: string
  sessionId: string
  runtimeFence: number | null
  handoffPrefix: string | null
  segmentSeq: number
  snapshot: SoloThreadSnapshot
}
