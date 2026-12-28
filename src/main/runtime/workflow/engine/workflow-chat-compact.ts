import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  WorkflowChatCompactResult,
  WorkflowCliId,
  WorkflowEventRecord,
  WorkflowMutationResult
} from '../../../../shared/workflow/workflow-types'
import { generateLowercaseId } from '../../../../shared/workflow/workflow-validation'
import type { CliRadarService } from '../adapters/cli-radar-service'
import type { WorkflowEngine } from './workflow-engine'
import { failMutation } from './workflow-interventions'

const COMPACT_TIMEOUT_MS = 55_000
const MAX_COMPACT_INPUT_CHARS = 18_000
const MAX_COMPACT_SUMMARY_CHARS = 1500

function buildCompactionPrompt(
  initialTopic: string,
  turns: { subTurnSeq: number; userMessage: string; assistantSummary: string; turnKind?: string }[]
): string {
  const transcriptLines: string[] = []
  let used = 0
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const t = turns[i]
    const block =
      t.turnKind === 'compact_summary'
        ? `[历史精简摘要]\n${t.assistantSummary}`
        : `[第 ${t.subTurnSeq} 轮]\n用户：${t.userMessage}\n助手：${t.assistantSummary}`
    if (used + block.length > MAX_COMPACT_INPUT_CHARS && transcriptLines.length > 0) {
      break
    }
    transcriptLines.unshift(block)
    used += block.length
  }
  return [
    '请将以下单聊对话历史提炼为一份精简、高密度的中文结构化交接摘要，供开启全新干净上下文窗口后继续对话。',
    '要求：',
    '1. 总长度严格控制在 1500 字以内，不要客套或废话。',
    '2. 按以下 4 个小节组织（无内容的小节可省略）：',
    '   - **背景与目标**',
    '   - **已定结论与约束**',
    '   - **关键代码/文件与改动**',
    '   - **当前进展与待办**',
    '',
    `[初始主题]\n${initialTopic.slice(0, 600)}`,
    '',
    '[对话记录]',
    transcriptLines.join('\n\n')
  ].join('\n')
}

async function resolveCompactionTarget(
  engine: WorkflowEngine,
  radar: CliRadarService,
  preferredCliId: WorkflowCliId,
  preferredModel: string | null
): Promise<{ cliId: WorkflowCliId; model: string | null } | null> {
  if (preferredCliId !== 'shell' && engine.adapters.resolve(preferredCliId, null) !== null) {
    if (preferredCliId === 'custom') {
      return { cliId: preferredCliId, model: preferredModel }
    }
    const list = await radar.listClis(false).catch(() => null)
    const preferredOnline = list?.clis.find((c) => c.id === preferredCliId && c.online)
    if (preferredOnline || !list) {
      return { cliId: preferredCliId, model: preferredModel }
    }
    const fallbackOnline = list.clis.find(
      (c) =>
        c.online &&
        c.adapterRegistered &&
        c.id !== 'shell' &&
        engine.adapters.resolve(c.id as WorkflowCliId, null) !== null
    )
    if (fallbackOnline) {
      return {
        cliId: fallbackOnline.id as WorkflowCliId,
        model: fallbackOnline.defaultModel
      }
    }
    return { cliId: preferredCliId, model: preferredModel }
  }
  const list = await radar.listClis(false).catch(() => null)
  const firstOnline = list?.clis.find(
    (c) =>
      c.online &&
      c.adapterRegistered &&
      c.id !== 'shell' &&
      engine.adapters.resolve(c.id as WorkflowCliId, null) !== null
  )
  if (firstOnline) {
    return { cliId: firstOnline.id as WorkflowCliId, model: firstOnline.defaultModel }
  }
  return null
}

/** Distills a single_chat conversation into a bounded summary and resets nativeSessionId for a clean window. */
export async function executeCompactChatContext(
  engine: WorkflowEngine,
  radar: CliRadarService,
  params: { runId: string; idempotencyKey: string }
): Promise<WorkflowMutationResult<WorkflowChatCompactResult>> {
  const opId = `op_compact_${params.idempotencyKey}`
  const preCheck = await engine.withRunLock(params.runId, () => {
    const run = engine.db.getRun(params.runId)
    if (!run) {
      return {
        ok: false as const,
        err: failMutation('RUN_NOT_FOUND', `Run ${params.runId} not found`)
      }
    }
    if (run.mode !== 'single_chat' || run.spec.nodes.length !== 1) {
      return {
        ok: false as const,
        err: failMutation(
          'INVALID_STATE_TRANSITION',
          'workflow.chat.compactContext is only supported for single_chat runs'
        )
      }
    }
    const spec = run.spec.nodes[0]
    const node = engine.db.getNode(run.runId, spec.nodeId)
    if (!node) {
      return {
        ok: false as const,
        err: failMutation('NODE_NOT_FOUND', `Node ${spec.nodeId} not found`)
      }
    }
    if (node.status === 'Running' || engine.getActiveExecution(run.runId, spec.nodeId)) {
      return {
        ok: false as const,
        err: failMutation(
          'INVALID_STATE_TRANSITION',
          'Cannot compact context while the chat turn is still running',
          true,
          node
        )
      }
    }
    if (!engine.tryAcquireNodeOp(run.runId, spec.nodeId, opId)) {
      return {
        ok: false as const,
        err: failMutation(
          'REVISION_CONFLICT',
          'Another control operation is already in flight on this chat',
          true,
          node
        )
      }
    }
    const allTurns = engine.db.listChatTurns(run.runId, spec.nodeId, 200)
    const lastCompactIdx = allTurns.findLastIndex((t) => t.turnKind === 'compact_summary')
    const relevantTurns = lastCompactIdx >= 0 ? allTurns.slice(lastCompactIdx) : allTurns
    const chatTurnsCount = relevantTurns.filter((t) => t.turnKind !== 'compact_summary').length
    if (chatTurnsCount === 0) {
      engine.releaseNodeOp(run.runId, spec.nodeId, opId)
      return {
        ok: false as const,
        err: failMutation('INVALID_STATE_TRANSITION', '当前尚无可精简的对话历史')
      }
    }
    return {
      ok: true as const,
      prep: {
        targetNodeId: spec.nodeId,
        initialTopic: spec.prompt,
        specCliId: spec.cliId,
        specModel: spec.model,
        specCustomRef: spec.customCommandRef,
        turnsToCompact: relevantTurns
      }
    }
  })
  if (!preCheck.ok) {
    return preCheck.err
  }
  const { targetNodeId, initialTopic, specCliId, specModel, specCustomRef, turnsToCompact } =
    preCheck.prep

  let tempDir: string | null = null
  try {
    const target =
      specCliId === 'custom' && specCustomRef
        ? { cliId: 'custom' as const, model: specModel, customRef: specCustomRef }
        : await resolveCompactionTarget(engine, radar, specCliId, specModel).then((r) =>
            r ? { ...r, customRef: null } : null
          )
    if (!target) {
      return failMutation('CLI_UNAVAILABLE', '当前无可用在线模型执行上下文精简')
    }

    tempDir = await mkdtemp(join(tmpdir(), 'orca-wf-compact-'))
    const promptText = buildCompactionPrompt(initialTopic, turnsToCompact)
    const handle = engine.adapters.spawnExecution({
      executionId: generateLowercaseId('cmp'),
      mode: 'dag_workflow',
      cliId: target.cliId,
      customCommandRef: target.customRef,
      model: target.model,
      effort: target.cliId === 'codex' ? 'low' : null,
      workspacePolicy: 'none',
      mcpPolicy: 'disabled',
      cwd: tempDir,
      promptText,
      plannerMode: true,
      maxSummaryChars: MAX_COMPACT_SUMMARY_CHARS * 2,
      turnTimeoutMs: COMPACT_TIMEOUT_MS,
      hardDeadlineMs: Date.now() + COMPACT_TIMEOUT_MS,
      onLogChunk: () => {}
    })
    const exit = await handle.done
    if (exit.exitCode !== 0 || exit.timedOut || exit.authBlocked) {
      return failMutation(
        exit.authBlocked ? 'CLI_UNAVAILABLE' : 'INTERNAL_ERROR',
        exit.authMessage ??
          `精简上下文失败（退出码 ${exit.exitCode ?? 'timeout'}）：${exit.rawStderrTail.slice(-240)}`
      )
    }
    const rawSummary = (exit.assistantSummary || '').trim()
    if (!rawSummary) {
      return failMutation('INTERNAL_ERROR', '模型未返回有效精简摘要')
    }
    const boundedSummary =
      rawSummary.length > MAX_COMPACT_SUMMARY_CHARS
        ? `${rawSummary.slice(0, MAX_COMPACT_SUMMARY_CHARS - 1)}…`
        : rawSummary

    const emitted: WorkflowEventRecord[] = []
    const compactedCount = turnsToCompact.filter((t) => t.turnKind !== 'compact_summary').length
    const commitErr = await engine.withRunLock(params.runId, () => {
      const node = engine.db.getNode(params.runId, targetNodeId)
      if (!node) {
        return failMutation('NODE_NOT_FOUND', `Node ${targetNodeId} not found`)
      }
      if (node.status === 'Running') {
        return failMutation('INVALID_STATE_TRANSITION', 'Chat resumed before compaction committed')
      }
      const now = new Date().toISOString()
      engine.db.transaction(() => {
        const prevStatus = node.status
        node.nativeSessionId = null
        node.usage = {
          ...node.usage,
          contextUsedTokens: null
        }
        engine.db.insertChatTurn({
          runId: params.runId,
          nodeId: targetNodeId,
          attemptSeq: node.attemptSeq,
          subTurnSeq: node.subTurnSeq,
          userMessage: '精简并新开上下文',
          assistantSummary: boundedSummary,
          turnKind: 'compact_summary',
          usage: null,
          createdAt: now
        })
        engine.recordStatusTransition(node, prevStatus, 'context_compacted', now, emitted)
      })
      return null
    })
    if (commitErr) {
      return commitErr
    }
    engine.broadcastEvents(emitted)
    return {
      ok: true,
      node: engine.db.getNode(params.runId, targetNodeId) ?? undefined,
      data: {
        runId: params.runId,
        nodeId: targetNodeId,
        summary: boundedSummary,
        compactedTurnCount: compactedCount,
        contextReset: true
      }
    }
  } finally {
    engine.releaseNodeOp(params.runId, targetNodeId, opId)
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {})
    }
  }
}
