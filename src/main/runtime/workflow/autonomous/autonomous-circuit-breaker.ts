import { createHash } from 'node:crypto'
import type {
  AutonomousAskUserPrompt,
  AutonomousCircuitBreakerReason,
  AutonomousRuntimeState,
  WorkflowRunRecord
} from '../../../../shared/workflow/workflow-types'
import type { WorkflowDb } from '../db/workflow-db'

export const DEFAULT_AUTONOMOUS_SAFETY_VALVE = 25

export type CircuitBreakerEvaluation = {
  tripped: boolean
  reason: AutonomousCircuitBreakerReason | null
  prompt: AutonomousAskUserPrompt | null
  nextStatePatch: Pick<
    AutonomousRuntimeState,
    | 'consecutiveErrorSignature'
    | 'consecutiveErrorCount'
    | 'consecutiveStagnantSteps'
    | 'lastKnownDiffFingerprint'
    | 'lastKnownConclusionHash'
  >
}

/** Normalizes volatile error strings (timestamps, temp paths, digits) into a stable signature. */
export function normalizeErrorSignature(raw: string): string {
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed) {
    return ''
  }
  const normalized = trimmed
    .replace(/\b\d{4}-\d{2}-\d{2}t\d{2}:\d{2}:\d{2}(?:\.\d+)?z?\b/g, '<ts>')
    .replace(/[a-z]:\\[^\s:'"]+/gi, '<path>')
    .replace(/\/(?:tmp|var|users|home|private)[^\s:'"]+/gi, '<path>')
    .replace(/\b(?:run|att|exec|op|man)_[a-z0-9_-]+\b/g, '<id>')
    .replace(/\s+/g, ' ')
    .slice(0, 260)
  return createHash('sha256').update(normalized).digest('hex').slice(0, 16)
}

const HARD_PERMISSION_REFUSAL_RE =
  /rejected\("approval request failed"\)|client approval request failed|未返回正文结论（受只读权限限制|受只读权限限制，部分操作被拦截|被当前只读沙箱.{0,16}拦截|仅获工作区.{0,140}只读权限.{0,30}无法|请为.{0,120}开放.{0,20}(?:只读|命令|目录)?权限|(?:^|[\n.!?]\s*)(?:i\s+(?:cannot|can't|am\s+unable\s+to|could\s+not)|unable\s+to|cannot|failed\s+to)\s+(?:read|access|open|list|inspect|scan)\b[^\n]{0,100}\b(?:permission\s+denied|access\s+(?:is\s+)?denied|eacces|eperm|read-?only|outside\s+(?:the\s+)?workspace|approval\s+request\s+failed)\b/i

const ZH_SELF_BLOCKED_SENTENCE_RE =
  /(?:当前(?:任务|工作区|沙箱|环境)|本任务|子任务|工作区|沙箱).{0,24}(?:无法|未能|不能).{0,20}(?:读取|访问|完成).{0,48}(?:权限|沙箱|approval request failed|permission denied|access denied|eacces|eperm)/i

const ZH_HYPOTHETICAL_CLAUSE_RE =
  /(?:^|[，,])\s*(?:当(?!前)|如果|若|假如|假设|一旦|在[^，。]{0,12}情况下)|时[，,]?\s*(?:会|将|应|应当|应该|需要|建议|返回|抛出|提示)/

const ERROR_PERMISSION_BLOCK_RE =
  /\b(?:EACCES|EPERM)\b|access is denied|permission denied|approval request failed|outside (?:the )?workspace|non-workspace access|read-only file system|拒绝访问|无权访问|只读权限受限|目录权限受限|权限受限/i

/** Detects sandbox / readonly-directory permission blocks without false-triggering on analytical prose. */
export function detectReadonlyPermissionBlock(text: string, isErrorContext = false): boolean {
  const trimmed = text.trim()
  if (!trimmed) {
    return false
  }
  if (HARD_PERMISSION_REFUSAL_RE.test(trimmed)) {
    return true
  }
  for (const sentence of trimmed.split(/[\r\n。！？]+/)) {
    const s = sentence.trim()
    if (!s || ZH_HYPOTHETICAL_CLAUSE_RE.test(s)) {
      continue
    }
    if (ZH_SELF_BLOCKED_SENTENCE_RE.test(s)) {
      return true
    }
  }
  return isErrorContext && ERROR_PERMISSION_BLOCK_RE.test(trimmed)
}

export function buildPermissionBlockedPrompt(
  stepIndex: number,
  detail: string,
  now: string
): AutonomousAskUserPrompt {
  return buildBreakerPrompt(stepIndex, 'permission_blocked', detail, now)
}

function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

function buildBreakerPrompt(
  stepIndex: number,
  reason: AutonomousCircuitBreakerReason,
  detail: string,
  now: string
): AutonomousAskUserPrompt {
  if (reason === 'permission_blocked') {
    return {
      stepIndex,
      title: '目录读取权限受限，已暂停等你确认',
      question: `执行步骤在访问目标目录时权限受限，已暂停等待确认（未终止整条推进）：\n\n${detail}`,
      options: ['重新尝试当前步骤', '换一种方式继续推进', '基于当前进展直接收尾'],
      recommendedIndex: 0,
      breakerReason: reason,
      createdAt: now
    }
  }
  if (reason === 'same_error_twice') {
    return {
      stepIndex,
      title: '连续遇到相同报错，已暂停等你决定方向',
      question: `连续 2 次尝试均遇到相同报错，自动修复未能消除该问题：\n\n${detail}`,
      options: ['换一种思路继续尝试修复', '基于当前进展直接整理总结', '让我先补充排查线索'],
      recommendedIndex: 0,
      breakerReason: reason,
      createdAt: now
    }
  }
  if (reason === 'stagnant_two_steps') {
    return {
      stepIndex,
      title: '连续 2 步未产生新进展，已自动暂停',
      question: `最近连续 2 个执行步骤既没有新的文件改动，也没有推进新的有效结论，为避免空转已暂停：\n\n${detail}`,
      options: ['调整目标或范围后继续推进', '基于当前结果直接收尾总结'],
      recommendedIndex: 0,
      breakerReason: reason,
      createdAt: now
    }
  }
  if (reason === 'silent_timeout') {
    return {
      stepIndex,
      title: '子任务长时间无输出，已自动暂停',
      question: `检测到执行节点超过静默超时阈值未产生任何输出（疑似卡住或等待交互）：\n\n${detail}`,
      options: ['换更轻量的任务拆解后重试', '跳过该卡住环节并继续收尾'],
      recommendedIndex: 0,
      breakerReason: reason,
      createdAt: now
    }
  }
  return {
    stepIndex,
    title: '已连续推进较多步骤，是否继续？',
    question: `当前全自动流程已连续执行 ${stepIndex} 步。为防止意外死循环已自动暂停，你可以确认继续推进或直接收尾。`,
    options: ['继续推进直到目标完成', '基于当前成果直接汇总交付'],
    recommendedIndex: 0,
    breakerReason: 'safety_valve',
    createdAt: now
  }
}

/** Evaluates all 3 objective circuit breakers after a dispatched step batch settles. */
export function evaluateStepCircuitBreakers(args: {
  db: WorkflowDb
  run: WorkflowRunRecord
  state: AutonomousRuntimeState
  stepNodeIds: string[]
  now: string
}): CircuitBreakerEvaluation {
  const { db, run, state, stepNodeIds, now } = args
  const stepIndex = state.currentStepIndex
  let consecutiveErrorSignature = state.consecutiveErrorSignature
  let consecutiveErrorCount = state.consecutiveErrorCount
  let consecutiveStagnantSteps = state.consecutiveStagnantSteps
  let lastKnownDiffFingerprint = state.lastKnownDiffFingerprint
  let lastKnownConclusionHash = state.lastKnownConclusionHash

  const nodes = stepNodeIds.map((id) => ({
    spec: run.spec.nodes.find((s) => s.nodeId === id),
    rt: db.getNode(run.runId, id)
  }))

  // 1. Silent timeout / execution timeout breaker
  const timedOutNode = nodes.find(
    ({ rt }) =>
      rt?.status === 'Error' &&
      (rt.lastError?.code === 'PROCESS_TEARDOWN_TIMEOUT' ||
        /timed out|静默超时|无任何输出/i.test(rt.lastError?.message ?? ''))
  )
  if (timedOutNode) {
    const label = timedOutNode.spec?.title ?? timedOutNode.rt?.nodeId ?? '任务节点'
    const msg = timedOutNode.rt?.lastError?.message ?? '执行超时无响应'
    return {
      tripped: true,
      reason: 'silent_timeout',
      prompt: buildBreakerPrompt(stepIndex, 'silent_timeout', `${label}：${msg}`, now),
      nextStatePatch: {
        consecutiveErrorSignature,
        consecutiveErrorCount,
        consecutiveStagnantSteps,
        lastKnownDiffFingerprint,
        lastKnownConclusionHash
      }
    }
  }

  // 1b. Readonly directory / sandbox permission block (recoverable pause instead of aborting)
  for (const { spec, rt } of nodes) {
    const label = spec?.title ?? rt?.nodeId ?? '任务节点'
    if (
      rt?.status === 'Error' &&
      detectReadonlyPermissionBlock(rt.lastError?.message ?? '', true)
    ) {
      return {
        tripped: true,
        reason: 'permission_blocked',
        prompt: buildBreakerPrompt(
          stepIndex,
          'permission_blocked',
          `${label}：${(rt.lastError?.message ?? '目录读取受限').slice(0, 420)}`,
          now
        ),
        nextStatePatch: {
          consecutiveErrorSignature,
          consecutiveErrorCount,
          consecutiveStagnantSteps,
          lastKnownDiffFingerprint,
          lastKnownConclusionHash
        }
      }
    }
    if (rt?.status === 'Done') {
      const manifestId = rt.currentManifestId ?? rt.pendingApprovalManifestId
      const manifest = manifestId ? db.getManifest(manifestId) : null
      if (
        manifest &&
        manifest.changedFiles.length === 0 &&
        detectReadonlyPermissionBlock(manifest.summary, false)
      ) {
        return {
          tripped: true,
          reason: 'permission_blocked',
          prompt: buildBreakerPrompt(
            stepIndex,
            'permission_blocked',
            `${label}：${manifest.summary.slice(0, 420)}`,
            now
          ),
          nextStatePatch: {
            consecutiveErrorSignature,
            consecutiveErrorCount,
            consecutiveStagnantSteps,
            lastKnownDiffFingerprint,
            lastKnownConclusionHash
          }
        }
      }
    }
  }

  // 2. Same error signature 2 consecutive times breaker
  const erroredNodes = nodes.filter(({ rt }) => rt?.status === 'Error')
  if (erroredNodes.length > 0) {
    const combinedErr = erroredNodes
      .map(({ spec, rt }) => `${spec?.title ?? rt?.nodeId}: ${rt?.lastError?.message ?? 'Error'}`)
      .join(' | ')
    const sig = normalizeErrorSignature(combinedErr)
    if (sig && sig === consecutiveErrorSignature) {
      consecutiveErrorCount += 1
    } else if (sig) {
      consecutiveErrorSignature = sig
      consecutiveErrorCount = 1
    }
    consecutiveStagnantSteps = 0
    if (consecutiveErrorCount >= 2) {
      return {
        tripped: true,
        reason: 'same_error_twice',
        prompt: buildBreakerPrompt(stepIndex, 'same_error_twice', combinedErr.slice(0, 500), now),
        nextStatePatch: {
          consecutiveErrorSignature,
          consecutiveErrorCount,
          consecutiveStagnantSteps,
          lastKnownDiffFingerprint,
          lastKnownConclusionHash
        }
      }
    }
    return {
      tripped: false,
      reason: null,
      prompt: null,
      nextStatePatch: {
        consecutiveErrorSignature,
        consecutiveErrorCount,
        consecutiveStagnantSteps,
        lastKnownDiffFingerprint,
        lastKnownConclusionHash
      }
    }
  }

  // No errors in this step: if a verification/shell step succeeded cleanly, clear tracked error.
  const ranVerificationOrShell = nodes.some(
    ({ spec, rt }) =>
      rt?.status === 'Done' &&
      (spec?.cliId === 'shell' ||
        spec?.role === 'reviewer' ||
        /测试|校验|验证|build|lint|test|check/i.test(spec?.title ?? ''))
  )
  if (ranVerificationOrShell) {
    consecutiveErrorSignature = null
    consecutiveErrorCount = 0
  }

  // 3. Two consecutive stagnant steps breaker (no new file changes AND no meaningful new conclusion)
  const diffParts: string[] = []
  const conclusionParts: string[] = []
  let hasChangedFiles = false
  for (const { rt } of nodes) {
    const manifestId = rt?.currentManifestId ?? rt?.pendingApprovalManifestId
    const manifest = manifestId ? db.getManifest(manifestId) : null
    if (!manifest) {
      continue
    }
    if (manifest.changedFiles.length > 0 || manifest.patchBytes > 0) {
      hasChangedFiles = true
      diffParts.push(
        `${manifest.patchBytes}:${manifest.changedFiles.map((f) => `${f.status}:${f.path}:${f.sha256 ?? ''}`).join(',')}`
      )
    }
    const cleanSummary = manifest.summary.replace(/\s+/g, ' ').trim()
    if (cleanSummary && cleanSummary !== '(命令执行成功，无输出)') {
      conclusionParts.push(cleanSummary.slice(0, 400))
    }
  }

  const diffFp = diffParts.length > 0 ? hashText(diffParts.join('|')) : null
  const conclusionHash = conclusionParts.length > 0 ? hashText(conclusionParts.join('|')) : null
  const hasNewFiles = hasChangedFiles && diffFp !== null && diffFp !== lastKnownDiffFingerprint
  const hasNewConclusion = conclusionHash !== null && conclusionHash !== lastKnownConclusionHash

  if (diffFp) {
    lastKnownDiffFingerprint = diffFp
  }
  if (conclusionHash) {
    lastKnownConclusionHash = conclusionHash
  }

  if (!hasNewFiles && !hasNewConclusion) {
    consecutiveStagnantSteps += 1
  } else {
    consecutiveStagnantSteps = 0
  }

  if (consecutiveStagnantSteps >= 2) {
    return {
      tripped: true,
      reason: 'stagnant_two_steps',
      prompt: buildBreakerPrompt(
        stepIndex,
        'stagnant_two_steps',
        '最近两步均未产出新改动或新的结论推进。',
        now
      ),
      nextStatePatch: {
        consecutiveErrorSignature,
        consecutiveErrorCount,
        consecutiveStagnantSteps,
        lastKnownDiffFingerprint,
        lastKnownConclusionHash
      }
    }
  }

  return {
    tripped: false,
    reason: null,
    prompt: null,
    nextStatePatch: {
      consecutiveErrorSignature,
      consecutiveErrorCount,
      consecutiveStagnantSteps,
      lastKnownDiffFingerprint,
      lastKnownConclusionHash
    }
  }
}

export function buildSafetyValvePrompt(stepIndex: number, now: string): AutonomousAskUserPrompt {
  return buildBreakerPrompt(stepIndex, 'safety_valve', '', now)
}
