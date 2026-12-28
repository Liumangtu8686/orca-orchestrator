import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  WorkflowDraftPlanResult,
  WorkflowMutationResult
} from '../../../../shared/workflow/workflow-types'
import type { CliAdapterRegistry } from '../adapters/cli-adapter-registry'
import type { CliExecutionHandle } from '../adapters/cli-adapter-types'
import type { CliRadarService } from '../adapters/cli-radar-service'
import type { WorkflowSkillsBridge } from '../adapters/workflow-skills-bridge'
import type { WorkflowDb } from '../db/workflow-db'
import { failMutation } from './workflow-interventions'
import { readStoredPlannerPref, resolveEffectivePlannerModel } from './workflow-planner-prefs'
import {
  buildPlannerPrompt,
  extractBalancedJsonObject,
  parseAndSanitizePlannerOutput,
  type GenerateWorkflowPlanParams,
  type PlannerSanitizeContext
} from './workflow-planner-prompt'

export { extractBalancedJsonObject, parseAndSanitizePlannerOutput }
export type { GenerateWorkflowPlanParams, PlannerSanitizeContext }

const PLANNER_TIMEOUT_MS = 55_000

export class WorkflowDraftPlanner {
  private readonly active = new Map<
    string,
    { handle: CliExecutionHandle | null; cancelled: boolean }
  >()

  constructor(
    private readonly adapters: CliAdapterRegistry,
    private readonly radar: CliRadarService,
    private readonly db?: WorkflowDb,
    private readonly skillsBridge?: WorkflowSkillsBridge
  ) {}

  async cancel(requestId: string): Promise<boolean> {
    const entry = this.active.get(requestId)
    if (!entry) {
      return false
    }
    entry.cancelled = true
    if (entry.handle) {
      await entry.handle.terminate('cancel').catch(() => {})
    }
    this.active.delete(requestId)
    return true
  }

  async generate(
    params: GenerateWorkflowPlanParams,
    signal?: AbortSignal
  ): Promise<WorkflowMutationResult<WorkflowDraftPlanResult>> {
    const trimmedPrompt = params.prompt.trim()
    if (!trimmedPrompt) {
      return failMutation('SCHEMA_VALIDATION_FAILED', '请先输入任务描述后再生成编排草案。')
    }
    const requestId = params.requestId?.trim() || `plan_${randomBytes(6).toString('hex')}`
    if (this.active.has(requestId)) {
      await this.cancel(requestId)
    }

    const state: { handle: CliExecutionHandle | null; cancelled: boolean } = {
      handle: null,
      cancelled: false
    }
    this.active.set(requestId, state)

    const onAbort = (): void => {
      void this.cancel(requestId)
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    let tempCwd: string | null = null
    try {
      const radarRes = await this.radar.listClis(false)
      if (state.cancelled || signal?.aborted) {
        return failMutation('RUNTIME_RESTART_INTERRUPTED', '已取消 AI 编排生成。', true)
      }
      const onlineAi = radarRes.clis.filter(
        (c) => c.adapterRegistered && c.online && c.id !== 'shell' && c.id !== 'custom'
      )
      const storedPref = this.db ? readStoredPlannerPref(this.db) : null
      const preferred = params.preferredCliId
        ? {
            cliId: params.preferredCliId,
            model: params.preferredModel ?? null,
            effort: params.preferredEffort ?? null
          }
        : storedPref
      const { effective: chosen } = resolveEffectivePlannerModel(radarRes.clis, preferred)
      if (!chosen || onlineAi.length === 0) {
        return failMutation(
          'CLI_UNAVAILABLE',
          '当前没有在线且已登录的 AI CLI，请先在底栏检查登录状态。'
        )
      }

      const availableSkills = this.skillsBridge
        ? await this.skillsBridge.listSkills(params.repoPath ?? null, false).catch(() => [])
        : []
      if (state.cancelled || signal?.aborted) {
        return failMutation('RUNTIME_RESTART_INTERRUPTED', '已取消 AI 编排生成。', true)
      }

      tempCwd = await mkdtemp(join(tmpdir(), 'orca-wf-plan-'))
      if (state.cancelled || signal?.aborted) {
        return failMutation('RUNTIME_RESTART_INTERRUPTED', '已取消 AI 编排生成。', true)
      }

      const promptText = buildPlannerPrompt(params, onlineAi, availableSkills)
      const handle = await this.adapters.spawnExecutionAsync({
        executionId: requestId,
        mode: 'dag_workflow',
        cliId: chosen.cliId,
        customCommandRef: null,
        model: chosen.model,
        effort: chosen.effort,
        workspacePolicy: 'none',
        mcpPolicy: 'disabled',
        cwd: tempCwd,
        promptText,
        plannerMode: true,
        maxSummaryChars: 65_536,
        turnTimeoutMs: PLANNER_TIMEOUT_MS,
        hardDeadlineMs: Date.now() + PLANNER_TIMEOUT_MS + 3000,
        onLogChunk: () => {}
      })
      state.handle = handle
      if (state.cancelled || signal?.aborted) {
        await handle.terminate('cancel').catch(() => {})
        return failMutation('RUNTIME_RESTART_INTERRUPTED', '已取消 AI 编排生成。', true)
      }
      const exit = await handle.done
      if (state.cancelled) {
        return failMutation('RUNTIME_RESTART_INTERRUPTED', '已取消 AI 编排生成。', true)
      }
      if (exit.timedOut) {
        return failMutation('PROCESS_TEARDOWN_TIMEOUT', 'AI 规划超时，请稍后重试或手动编排。', true)
      }
      if (exit.cancelled) {
        return failMutation('RUNTIME_RESTART_INTERRUPTED', '已取消 AI 编排生成。', true)
      }
      if (exit.authBlocked) {
        return failMutation('CLI_UNAVAILABLE', exit.authMessage ?? '规划 CLI 需要登录认证。')
      }
      const rawOutput = exit.assistantSummary || exit.rawStdoutTail
      if (exit.exitCode !== 0 && !rawOutput.trim()) {
        return failMutation(
          'INTERNAL_ERROR',
          `规划进程异常退出 (${exit.exitCode})：${exit.rawStderrTail.slice(-240)}`
        )
      }
      const fallbackGoal = params.draftGoal?.trim() || trimmedPrompt
      const sanitized = parseAndSanitizePlannerOutput(rawOutput, {
        workspacePolicy: params.workspacePolicy,
        onlineClis: onlineAi,
        availableSkillNames: new Set(availableSkills.map((s) => s.name)),
        fallbackTitle: fallbackGoal.slice(0, 36)
      })
      if (!sanitized.ok) {
        return failMutation('SCHEMA_VALIDATION_FAILED', sanitized.error, true)
      }
      return {
        ok: true,
        data: {
          requestId,
          plannerCliId: chosen.cliId,
          plannerModel: chosen.model,
          plannerEffort: chosen.effort,
          title: sanitized.title,
          rationale: sanitized.rationale,
          stages: sanitized.stages
        }
      }
    } finally {
      signal?.removeEventListener('abort', onAbort)
      this.active.delete(requestId)
      if (tempCwd) {
        await rm(tempCwd, { recursive: true, force: true }).catch(() => {})
      }
    }
  }
}
