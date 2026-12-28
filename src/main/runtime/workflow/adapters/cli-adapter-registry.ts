import { spawnSync, type ChildProcess } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import type { WorkflowCliId } from '../../../../shared/workflow/workflow-types'
import { resolveModelContextWindow } from '../../../../shared/workflow/cli-context-limits'
import {
  buildBoundedSummaryPreservingTail,
  cleanStructuredStreamText,
  isTruncatedProtocolFragment
} from '../../../../shared/workflow/workflow-output-sanitizer'
import type {
  CliAdapter,
  CliAdapterRunRequest,
  CliCommandSpec,
  CliExecutionExitResult,
  CliExecutionHandle,
  ProcessExitProof
} from './cli-adapter-types'
import { createAgyAdapter, createCodexAdapter, createKiroAdapter } from './cli-builtin-adapters'
import { createShellAdapter } from './cli-shell-adapter'

type WindowsJobLike = {
  readonly assignedBeforeRun: boolean
  spawnContained(spec: ProcessSpec): ChildProcess
  terminate(): boolean
}

type WindowsJobCtor = { create(): WindowsJobLike | null }

let cachedJobCtor: WindowsJobCtor | null | undefined

async function resolveWindowsJobCtor(): Promise<WindowsJobCtor | null> {
  if (cachedJobCtor !== undefined) {
    return cachedJobCtor
  }
  if (process.platform !== 'win32') {
    cachedJobCtor = null
    return null
  }
  try {
    const mod = await import('../../../windows/windows-kill-on-close-job')
    cachedJobCtor = (mod.WindowsKillOnCloseJob as WindowsJobCtor | undefined) ?? null
  } catch {
    cachedJobCtor = null
  }
  return cachedJobCtor
}

export const MAX_LOG_CHUNK_BYTES = 32 * 1024
const TAIL_LIMIT_CHARS = 8192

function splitUtf8Chunks(text: string, maxBytes = MAX_LOG_CHUNK_BYTES): string[] {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return [text]
  }
  const chunks: string[] = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + maxBytes)
    while (end > start && Buffer.byteLength(text.slice(start, end), 'utf8') > maxBytes) {
      end -= Math.max(1, Math.floor((end - start) / 4))
    }
    chunks.push(text.slice(start, end))
    start = end
  }
  return chunks
}

function appendTail(current: string, addition: string, limit = TAIL_LIMIT_CHARS): string {
  const combined = current + addition
  return combined.length <= limit ? combined : combined.slice(-limit)
}

function readWindowsProxyEnv(baseEnv: NodeJS.ProcessEnv): Record<string, string> {
  const merged: Record<string, string> = {}
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v !== undefined) {
      merged[k] = v
    }
  }
  merged.NO_COLOR = merged.NO_COLOR ?? '1'
  merged.CI = merged.CI ?? 'true'
  return merged
}

function killTreeFallback(pid: number, rootAlreadyClosed: boolean): ProcessExitProof {
  if (rootAlreadyClosed) {
    // Once root exited without a Windows Job, descendants may have been reparented and cannot be proven dead.
    return 'unproven'
  }
  if (process.platform === 'win32') {
    const res = spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], {
      stdio: 'ignore',
      windowsHide: true
    })
    return res.status === 0 ? 'verified_tree_taskkill' : 'unproven'
  }
  try {
    process.kill(-pid, 'SIGKILL')
    return 'verified_tree_taskkill'
  } catch {
    return 'unproven'
  }
}

export class CliAdapterRegistry {
  private readonly builtIn = new Map<WorkflowCliId, CliAdapter>()
  private readonly custom = new Map<string, CliAdapter>()

  constructor() {
    this.builtIn.set('codex', createCodexAdapter())
    this.builtIn.set('agy', createAgyAdapter())
    this.builtIn.set('kiro', createKiroAdapter())
    this.builtIn.set('shell', createShellAdapter())
  }

  registerCustomAdapter(ref: string, adapter: Omit<CliAdapter, 'id' | 'customRef'>): void {
    this.custom.set(ref, { ...adapter, id: 'custom', customRef: ref })
  }

  getRegisteredCustomRefs(): ReadonlySet<string> {
    return new Set(this.custom.keys())
  }

  resolve(cliId: WorkflowCliId, customCommandRef: string | null): CliAdapter | null {
    if (cliId === 'custom') {
      return customCommandRef ? (this.custom.get(customCommandRef) ?? null) : null
    }
    return this.builtIn.get(cliId) ?? null
  }

  async warmupWindowsJobSupport(): Promise<boolean> {
    const ctor = await resolveWindowsJobCtor()
    return ctor !== null
  }

  spawnExecution(req: CliAdapterRunRequest): CliExecutionHandle {
    const adapter = this.resolve(req.cliId, req.customCommandRef)
    if (!adapter) {
      throw new Error(
        `No CLI adapter registered for ${req.cliId} (${req.customCommandRef ?? 'built-in'})`
      )
    }
    if (req.workspacePolicy === 'readonly_base' && !adapter.supportsReadonly) {
      throw new Error(`READONLY_UNSUPPORTED:${req.cliId}`)
    }
    try {
      const spec = adapter.buildCommand(req)
      return launchContainedProcess(adapter, spec, req)
    } catch (error) {
      void req.onCleanup?.().catch(() => {})
      throw error
    }
  }

  async spawnExecutionAsync(req: CliAdapterRunRequest): Promise<CliExecutionHandle> {
    const adapter = this.resolve(req.cliId, req.customCommandRef)
    if (!adapter) {
      await req.onCleanup?.().catch(() => {})
      throw new Error(
        `No CLI adapter registered for ${req.cliId} (${req.customCommandRef ?? 'built-in'})`
      )
    }
    if (!adapter.prepareCommand) {
      return this.spawnExecution(req)
    }
    if (req.workspacePolicy === 'readonly_base' && !adapter.supportsReadonly) {
      await req.onCleanup?.().catch(() => {})
      throw new Error(`READONLY_UNSUPPORTED:${req.cliId}`)
    }
    let spec: CliCommandSpec
    try {
      spec = await adapter.prepareCommand(req)
    } catch (error) {
      await req.onCleanup?.().catch(() => {})
      throw error
    }
    try {
      return launchContainedProcess(adapter, spec, req)
    } catch (error) {
      await spec.cleanup?.().catch(() => {})
      await req.onCleanup?.().catch(() => {})
      throw error
    }
  }
}

function launchContainedProcess(
  adapter: CliAdapter,
  spec: CliCommandSpec,
  req: CliAdapterRunRequest
): CliExecutionHandle {
  const env = { ...readWindowsProxyEnv(process.env), ...req.extraEnv, ...spec.env }
  let job: WindowsJobLike | null = null
  let child: ChildProcess
  let containment: 'windows_job' | 'best_effort' = 'best_effort'

  const processSpec: ProcessSpec = {
    program: spec.command,
    args: spec.args,
    cwd: req.cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    ...(process.platform !== 'win32' ? { detached: true } : {})
  }

  if (process.platform === 'win32' && cachedJobCtor) {
    try {
      job = cachedJobCtor.create()
      if (job) {
        child = job.spawnContained(processSpec)
        containment = job.assignedBeforeRun ? 'windows_job' : 'best_effort'
      } else {
        child = spawnProcess(processSpec)
      }
    } catch {
      job = null
      child = spawnProcess(processSpec)
    }
  } else {
    child = spawnProcess(processSpec)
  }

  let resolveSpawned!: (ok: boolean) => void
  const spawned = new Promise<boolean>((r) => {
    resolveSpawned = r
  })
  let spawnSettled = false
  const settleSpawn = (ok: boolean): void => {
    if (!spawnSettled) {
      spawnSettled = true
      resolveSpawned(ok)
    }
  }
  child.once('spawn', () => settleSpawn(true))

  if (child.stdin) {
    if (spec.stdinText !== undefined) {
      child.stdin.write(spec.stdinText, 'utf8')
    }
    child.stdin.end()
  }

  const startedAtMs = Date.now()
  const usedNativeSession = Boolean(
    req.mode === 'single_chat' &&
    req.isFollowUpTurn &&
    req.nativeSessionId &&
    adapter.supportsNativeSession
  )
  let capturedSessionId: string | null = req.nativeSessionId ?? null
  let inputTokens: number | null = spec.zeroTokenUsage ? 0 : null
  let outputTokens: number | null = spec.zeroTokenUsage ? 0 : null
  let cachedInputTokens: number | null = spec.zeroTokenUsage ? 0 : null
  let contextUsedTokens: number | null = spec.zeroTokenUsage ? 0 : null
  let contextWindowTokens: number | null = spec.zeroTokenUsage
    ? null
    : resolveModelContextWindow(req.model)

  let rawStdoutTail = ''
  let rawStderrTail = ''
  const orderedSegments: string[] = []
  let pendingPlainLines: string[] = []
  let lastEventText: string | null = null
  let hadResultEventWithEmptyText = false
  const deniedActions: string[] = []
  let structuredProtocolSeen = false
  let activeFence: { char: string; len: number } | null = null
  let authBlocked = false
  let authMessage: string | undefined
  let cancelled = false
  let timedOut = false
  let silentTimedOut = false
  let closed = false
  let lastTerminateProof: ProcessExitProof | null = null
  let terminatePromise: Promise<ProcessExitProof> | null = null

  const flushPlainLines = (): void => {
    const joined = pendingPlainLines.join('\n').trim()
    if (joined) {
      orderedSegments.push(joined)
    }
    pendingPlainLines = []
  }

  const updateFenceState = (trimmedLine: string): boolean => {
    const m = /^(`{3,}|~{3,})(.*)$/.exec(trimmedLine)
    if (!m) {
      return false
    }
    const marker = m[1]
    const rest = m[2].trim()
    if (!activeFence) {
      activeFence = { char: marker[0], len: marker.length }
      return true
    }
    if (marker[0] === activeFence.char && marker.length >= activeFence.len && rest === '') {
      activeFence = null
      return true
    }
    return false
  }

  const applyParsedLine = (
    stream: 'stdout' | 'stderr',
    rawLine: string,
    parsed: ReturnType<NonNullable<CliAdapter['parseLine']>> | undefined
  ): void => {
    if (parsed) {
      if (parsed.sessionId) {
        capturedSessionId = parsed.sessionId
      }
      if (parsed.deniedActions?.length) {
        for (const name of parsed.deniedActions) {
          if (!deniedActions.includes(name)) {
            deniedActions.push(name)
          }
        }
        if (!parsed.assistantText?.trim()) {
          hadResultEventWithEmptyText = true
        }
      }
      if (parsed.assistantText) {
        const trimmedMsg = parsed.assistantText.trim()
        if (trimmedMsg && trimmedMsg !== lastEventText) {
          flushPlainLines()
          orderedSegments.push(trimmedMsg)
          lastEventText = trimmedMsg
        }
      }
      if (parsed.usage) {
        if (typeof parsed.usage.inputTokens === 'number') {
          inputTokens = (inputTokens ?? 0) + parsed.usage.inputTokens
        }
        if (typeof parsed.usage.outputTokens === 'number') {
          outputTokens = (outputTokens ?? 0) + parsed.usage.outputTokens
        }
        if (typeof parsed.usage.cachedInputTokens === 'number') {
          cachedInputTokens = (cachedInputTokens ?? 0) + parsed.usage.cachedInputTokens
        }
        // Context window occupancy reflects the latest turn's prompt size, not a cumulative sum.
        if (typeof parsed.usage.contextUsedTokens === 'number') {
          contextUsedTokens = parsed.usage.contextUsedTokens
        } else if (typeof parsed.usage.inputTokens === 'number') {
          contextUsedTokens = parsed.usage.inputTokens
        }
        if (typeof parsed.usage.contextWindowTokens === 'number') {
          contextWindowTokens = parsed.usage.contextWindowTokens
        }
      }
      if (parsed.authBlocked && !authBlocked) {
        authBlocked = true
        authMessage = parsed.authBlocked
        void terminate()
      }
      if (parsed.isProtocolEvent || parsed.assistantText || parsed.deniedActions?.length) {
        structuredProtocolSeen = true
        return
      }
    }

    if (stream !== 'stdout' || !adapter.supportsStructuredStream) {
      return
    }
    const trimmed = rawLine.trim()
    if (updateFenceState(trimmed) || activeFence) {
      pendingPlainLines.push(rawLine)
      return
    }
    if (!trimmed) {
      if (pendingPlainLines.length > 0) {
        pendingPlainLines.push('')
      }
      return
    }
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        JSON.parse(trimmed)
        // Complete valid JSON not recognized by adapter.parseLine as a protocol event: keep as prose.
        pendingPlainLines.push(rawLine)
        return
      } catch {
        // Malformed/truncated JSON line; fall through to truncated-protocol check.
      }
    }
    if (isTruncatedProtocolFragment(trimmed)) {
      structuredProtocolSeen = true
      return
    }
    pendingPlainLines.push(rawLine)
  }

  const destroyPipes = (): void => {
    child.stdin?.destroy()
    child.stdout?.destroy()
    child.stderr?.destroy()
  }

  const terminate = async (): Promise<ProcessExitProof> => {
    if (terminatePromise) {
      return terminatePromise
    }
    terminatePromise = (async () => {
      cancelled = true
      let proof: ProcessExitProof = 'unproven'
      if (job && containment === 'windows_job') {
        proof = job.terminate() ? 'verified_job' : 'unproven'
      } else if (child.pid) {
        proof = killTreeFallback(child.pid, closed)
      }
      lastTerminateProof = proof
      destroyPipes()
      return proof
    })()
    return terminatePromise
  }

  const maxSummaryChars = Math.max(4096, Math.min(req.maxSummaryChars ?? 4096, 131_072))
  const tailLimitChars = Math.max(TAIL_LIMIT_CHARS, maxSummaryChars)

  let silentTimer: ReturnType<typeof setTimeout> | null = null
  const resetSilentTimer = (): void => {
    if (!req.silentTimeoutMs || req.silentTimeoutMs <= 0 || closed) {
      return
    }
    if (silentTimer) {
      clearTimeout(silentTimer)
    }
    silentTimer = setTimeout(() => {
      timedOut = true
      silentTimedOut = true
      void terminate()
    }, req.silentTimeoutMs)
  }

  const handleLines = (
    stream: 'stdout' | 'stderr',
    bufferRef: { text: string },
    data: Buffer
  ): void => {
    resetSilentTimer()
    const chunk = spec.decodeChunk ? spec.decodeChunk(data) : data.toString('utf8')
    if (stream === 'stdout') {
      rawStdoutTail = appendTail(rawStdoutTail, chunk, tailLimitChars)
    } else {
      rawStderrTail = appendTail(rawStderrTail, chunk, tailLimitChars)
    }
    for (const part of splitUtf8Chunks(chunk)) {
      req.onLogChunk(stream, part)
    }
    bufferRef.text += chunk
    const lines = bufferRef.text.split(/\r?\n/)
    bufferRef.text = lines.pop() ?? ''
    for (const line of lines) {
      const trimmed = line.trim()
      const parsed =
        stream === 'stdout' && activeFence ? undefined : adapter.parseLine?.(stream, trimmed)
      applyParsedLine(stream, line, parsed)
    }
  }

  const outBuf = { text: '' }
  const errBuf = { text: '' }
  child.stdout?.on('data', (d: Buffer) => handleLines('stdout', outBuf, d))
  child.stderr?.on('data', (d: Buffer) => handleLines('stderr', errBuf, d))

  const remainingHardMs = Math.max(1000, req.hardDeadlineMs - Date.now())
  const effectiveTimeoutMs = Math.min(req.turnTimeoutMs, remainingHardMs)
  const timer = setTimeout(() => {
    timedOut = true
    void terminate()
  }, effectiveTimeoutMs)
  resetSilentTimer()

  const done = new Promise<CliExecutionExitResult>((resolve) => {
    const finalize = (exitCode: number | null, err?: Error): void => {
      if (closed) {
        return
      }
      closed = true
      clearTimeout(timer)
      if (silentTimer) {
        clearTimeout(silentTimer)
        silentTimer = null
      }
      settleSpawn(false)
      if (outBuf.text.trim()) {
        const trimmed = outBuf.text.trim()
        const parsed = activeFence ? undefined : adapter.parseLine?.('stdout', trimmed)
        applyParsedLine('stdout', outBuf.text, parsed)
      }
      if (errBuf.text.trim()) {
        applyParsedLine('stderr', errBuf.text, adapter.parseLine?.('stderr', errBuf.text.trim()))
      }
      flushPlainLines()
      let exitProof: ProcessExitProof
      if (job && containment === 'windows_job') {
        exitProof = job.terminate() ? 'verified_job' : 'unproven'
      } else if (cancelled) {
        exitProof = lastTerminateProof ?? 'unproven'
      } else if (err) {
        rawStderrTail = appendTail(rawStderrTail, `\n${err.message}`)
        exitProof = 'verified_root_only'
      } else {
        // Without a Windows Job, natural root exit can only prove the root exited.
        exitProof = 'verified_root_only'
      }
      destroyPipes()
      void spec.cleanup?.().catch(() => {})
      void req.onCleanup?.().catch(() => {})
      const streamCombined = orderedSegments.join('\n\n').trim()
      let rawAssistant: string
      if (adapter.supportsStructuredStream) {
        if (streamCombined) {
          rawAssistant =
            deniedActions.length > 0 && hadResultEventWithEmptyText
              ? `${streamCombined}\n\n受只读权限限制，部分操作被拦截：${deniedActions.join('、')}`
              : streamCombined
        } else if (deniedActions.length > 0) {
          rawAssistant = `未返回正文结论（受只读权限限制，部分操作被拦截：${deniedActions.join('、')}）`
        } else if (structuredProtocolSeen) {
          rawAssistant = '任务已结束，未输出正文结论。'
        } else {
          rawAssistant = cleanStructuredStreamText(rawStdoutTail)
        }
      } else {
        rawAssistant = streamCombined || rawStdoutTail.trim()
      }
      const sanitizedAssistant = adapter.supportsStructuredStream
        ? cleanStructuredStreamText(rawAssistant)
        : rawAssistant
      const boundedFull = req.plannerMode
        ? sanitizedAssistant.slice(0, 262_144)
        : buildBoundedSummaryPreservingTail(sanitizedAssistant, 262_144)
      const fullAssistantText =
        boundedFull || (spec.zeroTokenUsage && exitCode === 0 ? '(命令执行成功，无输出)' : '')
      const summary = req.plannerMode
        ? fullAssistantText.slice(0, maxSummaryChars)
        : buildBoundedSummaryPreservingTail(fullAssistantText, maxSummaryChars)
      resolve({
        exitCode,
        timedOut,
        ...(silentTimedOut ? { silentTimedOut: true } : {}),
        cancelled,
        authBlocked,
        authMessage,
        exitProof,
        assistantSummary: summary,
        fullAssistantText,
        rawStdoutTail,
        rawStderrTail,
        nativeSessionId: capturedSessionId,
        usedNativeSession,
        usage: {
          inputTokens,
          outputTokens,
          cachedInputTokens,
          contextUsedTokens,
          contextWindowTokens,
          durationMs: Math.max(0, Date.now() - startedAtMs)
        }
      })
    }
    child.once('error', (err) => finalize(null, err))
    child.once('close', (code) => finalize(code))
  })

  return {
    executionId: req.executionId,
    pid: child.pid ?? null,
    containment,
    spawned,
    done,
    terminate
  }
}
