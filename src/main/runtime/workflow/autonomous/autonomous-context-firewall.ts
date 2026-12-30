import {
  cleanStructuredStreamText,
  extractFinalConclusionPreview
} from '../../../../shared/workflow/workflow-output-sanitizer'
import type {
  AutonomousAllowedProfile,
  AutonomousRuntimeState,
  NodeRuntimeRecord,
  WorkflowCliId,
  WorkflowEffort,
  WorkflowRunRecord,
  WorkflowSkillSummary
} from '../../../../shared/workflow/workflow-types'
import { formatSkillsCatalogForPlanner } from '../adapters/workflow-skills-bridge'
import type { WorkflowDb } from '../db/workflow-db'
import { renderBoundedBoardContext } from '../engine/workflow-run-board'
import { formatAllowedProfilesSection, loadOrchestrationSkill } from './orchestration-skill-loader'

const MAX_CONCLUSION_CHARS = 380
const MAX_CHANGED_FILES_PER_RECEIPT = 20
const MAX_PRIOR_STEPS_IN_CONTEXT = 6

export type TaskCompactReceipt = {
  nodeId: string
  title: string
  cliId: string
  model: string | null
  status: string
  exitCode: number | null
  changedFiles: string[]
  conclusion: string
}

function compactText(raw: string, maxChars = MAX_CONCLUSION_CHARS): string {
  const cleaned = cleanStructuredStreamText(raw).replace(/\s+/g, ' ').trim()
  if (!cleaned) {
    return '（无输出）'
  }
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1)}…` : cleaned
}

function deriveExitCode(node: NodeRuntimeRecord): number | null {
  if (node.status === 'Done') {
    return 0
  }
  if (node.status === 'Error') {
    const m = /退出码\s*(\d+)|code\s+(\d+)/i.exec(node.lastError?.message ?? '')
    return m ? Number(m[1] ?? m[2]) : 1
  }
  return null
}

/** Extracts a strictly bounded, JSONL-cleaned firewall receipt for one child node (never raw logs). */
export function buildTaskCompactReceipt(
  db: WorkflowDb,
  run: WorkflowRunRecord,
  nodeId: string
): TaskCompactReceipt {
  const spec = run.spec.nodes.find((n) => n.nodeId === nodeId)
  const rt = db.getNode(run.runId, nodeId)
  const manifestId = rt?.currentManifestId ?? rt?.pendingApprovalManifestId
  const manifest = manifestId ? db.getManifest(manifestId) : null

  const changedFiles = (manifest?.changedFiles ?? [])
    .slice(0, MAX_CHANGED_FILES_PER_RECEIPT)
    .map((f) => `${f.status}:${f.path}`)

  const conclusion =
    rt?.status === 'Error'
      ? compactText(rt.lastError?.message ?? '执行失败')
      : manifest?.summary
        ? extractFinalConclusionPreview(manifest.summary, MAX_CONCLUSION_CHARS) || '已完成'
        : rt?.status === 'Skipped'
          ? '已跳过'
          : '已完成'

  return {
    nodeId,
    title: spec?.title ?? nodeId,
    cliId: spec?.cliId ?? 'unknown',
    model: spec?.model ?? null,
    status: rt?.status ?? 'Idle',
    exitCode: rt ? deriveExitCode(rt) : null,
    changedFiles,
    conclusion
  }
}

function formatRecentStepHistory(
  db: WorkflowDb,
  run: WorkflowRunRecord,
  state: AutonomousRuntimeState
): string {
  if (state.steps.length === 0) {
    return '（尚未执行任何步骤，这是第 1 步）'
  }
  const recent = state.steps.slice(-MAX_PRIOR_STEPS_IN_CONTEXT)
  const omitted = state.steps.length - recent.length
  const blocks: string[] = []
  if (omitted > 0) {
    blocks.push(`（更早的 ${omitted} 步已归档至纪要与产物）`)
  }
  for (const step of recent) {
    if (step.kind === 'dispatch') {
      const receipts = step.nodeIds.map((id) => buildTaskCompactReceipt(db, run, id))
      const lines = receipts.map((r) => {
        const filesPart =
          r.changedFiles.length > 0 ? `；改动文件=[${r.changedFiles.join(', ')}]` : '；改动文件=[]'
        const exitPart = r.exitCode !== null ? `；exitCode=${r.exitCode}` : ''
        const executorLabel =
          r.cliId === 'shell' ? 'shell' : r.model ? `${r.cliId}/${r.model}` : r.cliId
        return `  - [${r.nodeId}] ${r.title} (${executorLabel})：status=${r.status}${exitPart}${filesPart}；结论：${r.conclusion}`
      })
      blocks.push(`第 ${step.stepIndex} 步 · ${step.title}：\n${lines.join('\n')}`)
    } else if (step.kind === 'ask_user' || step.kind === 'breaker_pause') {
      const replyText = step.userReply
        ? [step.userReply.selectedOption, step.userReply.freeText].filter(Boolean).join(' / ')
        : '（等待回复）'
      blocks.push(
        `第 ${step.stepIndex} 步 · 向用户确认「${step.title}」→ 用户回复：${compactText(replyText, 300)}`
      )
    }
  }
  return blocks.join('\n\n')
}

/**
 * Builds the Context-Firewalled coordinator decision prompt from the bundled orchestration skill.
 * Deliberately hides the full CLI / flagship model catalog so the coordinator inherits the user's
 * chosen model + 0-Token shell by default (with an optional Phase 5C allowedProfiles slot).
 */
export function buildCoordinatorDecisionPrompt(args: {
  db: WorkflowDb
  runDataRoot: string
  run: WorkflowRunRecord
  state: AutonomousRuntimeState
  coordinatorProfile: {
    cliId: WorkflowCliId
    model: string | null
    effort: WorkflowEffort
  }
  availableSkills: readonly WorkflowSkillSummary[]
  allowedProfiles?: readonly AutonomousAllowedProfile[]
}): string {
  const { db, runDataRoot, run, state, coordinatorProfile, availableSkills, allowedProfiles } = args
  const config = run.spec.autonomousConfig
  const workspacePolicy = config?.workspacePolicy ?? 'none'
  const isGit = workspacePolicy === 'isolated_worktree'
  const goal = (config?.goal || run.title).trim().slice(0, 2400)

  const skill = loadOrchestrationSkill()
  const skillLines = formatSkillsCatalogForPlanner(availableSkills, 20)
  const boardSummary = renderBoundedBoardContext(db, runDataRoot, run.runId, 2048)
  const stepHistory = formatRecentStepHistory(db, run, state)
  const allowedProfilesSection = formatAllowedProfilesSection(allowedProfiles)

  const coordModelDesc = coordinatorProfile.model ?? 'default'
  const coordEffortDesc = coordinatorProfile.effort ?? 'default'

  return [
    skill.body,
    '',
    `【当前主控执行配置】cliId=${coordinatorProfile.cliId}, model=${coordModelDesc}, effort=${coordEffortDesc}（AI 子任务默认严格继承此配置；确定性检查/构建/检索可直接使用内置 0 Token 命令节点 cliId="shell", model=null, effort=null）`,
    allowedProfilesSection,
    `【工作区环境】workspacePolicy=${workspacePolicy}${run.repoPath ? `，目标项目目录=${run.repoPath}（由子任务按工作区策略自动挂载；主控只基于回执决策，不直接读写目标项目）` : ''}${isGit ? '（Git 仓库：写代码与 shell 校验用 isolated_worktree 且 inheritPatch=true，只读调研/审阅用 readonly_base）' : `（非 Git：所有节点使用 ${workspacePolicy}）`}`,
    skillLines.length > 0 ? `【可用技能】\n${skillLines.join('\n')}` : '',
    '',
    `【用户原始目标】\n${goal}`,
    boardSummary ? `\n${boardSummary}` : '',
    `\n【已完成步骤精简回执】\n${stepHistory}`,
    state.coordinatorDirective ? `\n${state.coordinatorDirective}` : '',
    '\n请输出下一步唯一 JSON 决策：'
  ]
    .filter(Boolean)
    .join('\n')
}
