import type { WorkflowRunListItem } from './workflow-query-types'
import type { WorkflowRunState } from './workflow-types'

export type SessionPhase =
  | 'RUNNING'
  | 'WAITING_INPUT'
  | 'WAITING_GATE'
  | 'COMPLETED'
  | 'FAILED'
  | 'BLOCKED'
  | 'STOPPED'

export type ReviewVerdictKind = 'PASS' | 'NEEDS_INPUT' | 'REJECT'

export type ReviewVerdict = {
  kind: ReviewVerdictKind
  detail: string
}

export type SessionTurnRef = {
  runId: string
  roundIndex: number
}

export type RollingTurnMemory = {
  roundIndex: number
  decisions: readonly string[]
  constraints: readonly string[]
  blockedIntent: string | null
}

export type RollingContext = {
  instruction: string
  artifacts: string[]
  decisions: string[]
  constraints: string[]
  omittedIntent: string | null
}

export type SessionCard = {
  sessionId: string
  latestRunId: string
  blueprintId: string | null
  targetDir: string | null
  title: string
  phase: SessionPhase
  phaseLabel: string
  turnCount: number
  summary: string
  updatedAt: string
  turns: SessionTurnRef[]
}

export type SessionCommandMode =
  | 'running'
  | 'needs_input'
  | 'gate'
  | 'completed'
  | 'blocked'
  | 'snapshot'

export type SessionCommandModel = {
  mode: SessionCommandMode
  phaseLabel: string
  placeholder: string
  inputEnabled: boolean
  prompt: string | null
  primaryLabel: string | null
  primaryAction: 'stop' | 'approve' | 'return_latest' | null
  submitAction: 'reply' | 'gate_reject' | 'next_turn' | null
}

export const WORKSPACE_DELIVERABLE_PROMPT =
  '需要交付或展示的文件请直接写入当前工作目录，不要只留在工具会话目录或临时目录。'

export const REVIEW_VERDICT_PROMPT =
  'End with exactly one line: VERDICT: PASS, VERDICT: NEEDS_INPUT: <question>, or VERDICT: REJECT: <reason>. Use PASS only when this stage is acceptable and its required deliverable exists. Use NEEDS_INPUT when it is safe to pause for a missing parameter, confirmation, or deliverable. Downstream review nodes must still run.'

const REVIEW_MUST_RUN = '下游审核节点必须执行，不得跳过。'
const BLOCKED_INTENT_STRIPPED = '上一轮已拦截停住，触发拦截的旧意图已剥离，不得延续。'

export function appendNodeProtocol(
  prompt: string,
  node: { nodeKind: string; readonly?: boolean; rejectPolicy?: unknown },
  stageIndex: number
): string {
  if (node.nodeKind !== 'ai') {
    return prompt
  }
  const lines = [prompt]
  if (node.readonly !== true) {
    lines.push(WORKSPACE_DELIVERABLE_PROMPT)
  }
  if (node.rejectPolicy || (node.readonly === true && stageIndex > 0)) {
    lines.push(REVIEW_VERDICT_PROMPT)
  }
  return lines.join('\n')
}

const VERDICT_LINE = /^VERDICT:\s*(PASS|NEEDS_INPUT|REJECT)\b[ \t]*(?::[ \t]*(.*))?$/i

export const SESSION_PHASE_LABEL: Record<SessionPhase, string> = {
  RUNNING: '执行中',
  WAITING_INPUT: '待补充',
  WAITING_GATE: '待拍板',
  COMPLETED: '本轮已完成',
  FAILED: '已失败',
  BLOCKED: '已拦截',
  STOPPED: '已停止'
}

export function parseReviewVerdict(text: string): ReviewVerdict | null {
  let found: ReviewVerdict | null = null
  for (const raw of text.split(/\r?\n/)) {
    const match = VERDICT_LINE.exec(raw.trim())
    if (!match) {
      continue
    }
    const kind = match[1]!.toUpperCase() as ReviewVerdictKind
    const detail = (match[2] ?? '').trim()
    found = { kind, detail }
  }
  return found
}

export function isReviewVerdictLine(line: string): boolean {
  return VERDICT_LINE.test(line.trim())
}

export function coerceSessionTurn(args: {
  runId: string
  threadId?: string | null
  roundIndex?: number | null
}): SessionTurnRef {
  const round = Number(args.roundIndex ?? 1)
  return {
    runId: args.runId,
    roundIndex: Number.isInteger(round) && round >= 1 ? round : 1
  }
}

export function sessionGroupKey(run: { runId: string; threadId?: string | null }): string {
  const threadId = run.threadId?.trim()
  return threadId || run.runId
}

export function deriveSessionPhase(item: {
  state: WorkflowRunState
  waitingGateCount?: number
  waitingUserReply?: boolean
}): SessionPhase {
  if (item.state === 'Cancelled') {
    return 'STOPPED'
  }
  if (item.state === 'WaitingUserReply' || item.waitingUserReply) {
    return 'WAITING_INPUT'
  }
  if (item.state === 'Failed') {
    return 'FAILED'
  }
  if (item.state === 'Blocked') {
    return 'BLOCKED'
  }
  if (item.state === 'Paused') {
    return 'STOPPED'
  }
  if ((item.waitingGateCount ?? 0) > 0 && item.state !== 'Completed') {
    return 'WAITING_GATE'
  }
  if (item.state === 'Completed') {
    return 'COMPLETED'
  }
  return 'RUNNING'
}

export function applySessionHold(
  state: { pendingInput?: unknown; sessionHold?: 'blocked' | null } | null | undefined,
  computed: WorkflowRunState
): WorkflowRunState {
  if (!state || computed === 'Cancelled' || computed === 'Created') {
    return computed
  }
  if (state.pendingInput) {
    return 'WaitingUserReply'
  }
  if (state.sessionHold === 'blocked') {
    return 'Blocked'
  }
  return computed
}

export function primaryInstruction(inputs: Record<string, string> | null | undefined): string {
  if (!inputs) {
    return ''
  }
  if (inputs.goal?.trim()) {
    return inputs.goal.trim()
  }
  for (const [key, value] of Object.entries(inputs)) {
    if (key === 'directory' || key === 'repoPath' || key === 'repo') {
      continue
    }
    if (value.trim()) {
      return value.trim()
    }
  }
  return ''
}

export function sessionAcceptsNextTurn(phase: SessionPhase): boolean {
  return phase === 'COMPLETED' || phase === 'FAILED' || phase === 'BLOCKED' || phase === 'STOPPED'
}

function containsBlocked(text: string, blocked: readonly string[]): boolean {
  return blocked.some((token) => token.length > 0 && text.includes(token))
}

export function assembleRollingContext(args: {
  instruction: string
  artifacts: readonly string[]
  turns: readonly RollingTurnMemory[]
}): RollingContext {
  const blocked = args.turns
    .map((turn) => turn.blockedIntent?.trim() ?? '')
    .filter((token) => token.length > 0)
  const decisions: string[] = []
  for (const turn of args.turns) {
    for (const decision of turn.decisions) {
      const trimmed = decision.trim()
      if (!trimmed || containsBlocked(trimmed, blocked) || decisions.includes(trimmed)) {
        continue
      }
      decisions.push(trimmed)
    }
  }
  const constraints = [REVIEW_MUST_RUN]
  if (blocked.length > 0) {
    constraints.unshift(BLOCKED_INTENT_STRIPPED)
  }
  for (const turn of args.turns) {
    for (const constraint of turn.constraints) {
      const trimmed = constraint.trim()
      if (!trimmed || containsBlocked(trimmed, blocked) || constraints.includes(trimmed)) {
        continue
      }
      constraints.push(trimmed)
    }
  }
  return {
    instruction: args.instruction.trim(),
    artifacts: args.artifacts.filter((item) => item.trim()).slice(0, 40),
    decisions: decisions.slice(-8),
    constraints,
    omittedIntent: blocked.at(-1) ?? null
  }
}

export function renderRollingContext(context: RollingContext): string {
  return [
    '[滚动上下文]',
    `最新指令：${context.instruction}`,
    context.artifacts.length > 0
      ? `当前目标目录产物：${context.artifacts.join('、')}`
      : '当前目标目录产物：无',
    context.decisions.length > 0 ? `历史决策：${context.decisions.join('；')}` : '历史决策：无',
    `约束：${context.constraints.join('；')}`
  ].join('\n')
}

export function withRollingContext(prompt: string, context: string | null | undefined): string {
  const block = context?.trim()
  if (!block || prompt.includes(block)) {
    return prompt
  }
  return `${block}\n\n${prompt}`
}

export function aggregateSessions(runs: readonly WorkflowRunListItem[]): SessionCard[] {
  const groups = new Map<string, WorkflowRunListItem[]>()
  for (const run of runs) {
    const key = sessionGroupKey(run)
    const group = groups.get(key)
    if (group) {
      group.push(run)
    } else {
      groups.set(key, [run])
    }
  }
  const cards: SessionCard[] = []
  for (const [sessionId, group] of groups) {
    const ordered = [...group].sort(
      (a, b) => a.roundIndex - b.roundIndex || a.updatedAt.localeCompare(b.updatedAt)
    )
    const latest = ordered.at(-1)!
    const phase = deriveSessionPhase(latest)
    cards.push({
      sessionId,
      latestRunId: latest.runId,
      blueprintId: latest.blueprintId ?? null,
      targetDir: latest.repoPath,
      title: latest.title,
      phase,
      phaseLabel: SESSION_PHASE_LABEL[phase],
      turnCount: ordered.length,
      summary: latest.summaryPreview?.trim() ?? '',
      updatedAt: latest.updatedAt,
      turns: ordered.map((run) => ({ runId: run.runId, roundIndex: run.roundIndex || 1 }))
    })
  }
  cards.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return cards
}

export function sessionCanvasMode(args: {
  selectedRunId: string | null
  turns: readonly SessionTurnRef[]
}): 'live' | 'snapshot' {
  if (!args.selectedRunId || args.turns.length === 0) {
    return 'live'
  }
  const selected = args.turns.find((turn) => turn.runId === args.selectedRunId)
  if (!selected) {
    return 'live'
  }
  const latest = args.turns.reduce((max, turn) => Math.max(max, turn.roundIndex), 1)
  return selected.roundIndex < latest ? 'snapshot' : 'live'
}

export function latestTurn(turns: readonly SessionTurnRef[]): SessionTurnRef | null {
  if (turns.length === 0) {
    return null
  }
  return turns.reduce((best, turn) => (turn.roundIndex >= best.roundIndex ? turn : best))
}

export function sessionCommandModel(args: {
  phase: SessionPhase
  viewingSnapshot: boolean
  roundIndex: number
  prompt: string | null
}): SessionCommandModel {
  if (args.viewingSnapshot) {
    return {
      mode: 'snapshot',
      phaseLabel: SESSION_PHASE_LABEL[args.phase],
      placeholder: '',
      inputEnabled: false,
      prompt: `正在查看第 ${args.roundIndex} 轮快照`,
      primaryLabel: '回到最新轮继续',
      primaryAction: 'return_latest',
      submitAction: null
    }
  }
  if (args.phase === 'RUNNING') {
    return {
      mode: 'running',
      phaseLabel: SESSION_PHASE_LABEL.RUNNING,
      placeholder: '执行中，输入已锁定',
      inputEnabled: false,
      prompt: null,
      primaryLabel: '停止运行',
      primaryAction: 'stop',
      submitAction: null
    }
  }
  if (args.phase === 'WAITING_INPUT') {
    return {
      mode: 'needs_input',
      phaseLabel: SESSION_PHASE_LABEL.WAITING_INPUT,
      placeholder: '回复上面的问题后继续执行…',
      inputEnabled: true,
      prompt: args.prompt,
      primaryLabel: null,
      primaryAction: null,
      submitAction: 'reply'
    }
  }
  if (args.phase === 'WAITING_GATE') {
    return {
      mode: 'gate',
      phaseLabel: SESSION_PHASE_LABEL.WAITING_GATE,
      placeholder: '输入修改意见，直接打回上游重做...',
      inputEnabled: true,
      prompt: args.prompt,
      primaryLabel: '放行推进',
      primaryAction: 'approve',
      submitAction: 'gate_reject'
    }
  }
  if (args.phase === 'COMPLETED') {
    return {
      mode: 'completed',
      phaseLabel: SESSION_PHASE_LABEL.COMPLETED,
      placeholder: '基于当前结果继续提需求、微调或进入下一步...',
      inputEnabled: true,
      prompt: null,
      primaryLabel: null,
      primaryAction: null,
      submitAction: 'next_turn'
    }
  }
  return {
    mode: 'blocked',
    phaseLabel: SESSION_PHASE_LABEL[args.phase],
    placeholder: '调整要求或换个方向重新生成...',
    inputEnabled: true,
    prompt: null,
    primaryLabel: null,
    primaryAction: null,
    submitAction: 'next_turn'
  }
}
