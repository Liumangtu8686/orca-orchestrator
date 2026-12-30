import {
  UNGROUPED_BLUEPRINT_GROUP_ID,
  type BlueprintNode,
  type BlueprintStage,
  type WorkflowBlueprintDefinition
} from '../../../../shared/workflow/workflow-phase6a-types'
import type {
  DistillSourcePointer,
  DistillTurn,
  SoloJournalTurnRecord,
  SoloThreadSegmentRecord
} from '../../../../shared/workflow/workflow-phase6d-types'
import type {
  CliRadarEntry,
  WorkflowCliId,
  WorkflowEffort,
  WorkflowMutationResult
} from '../../../../shared/workflow/workflow-types'
import type { WorkflowDb } from '../db/workflow-db'
import { sessionIdFromNativeJournal } from '../../../../shared/workflow/structured-session-projection'
import type { SoloJournalStore } from './solo-journal-store'

const DEFAULT_DISTILL_BUDGET_CHARS = 12_000
const MAX_TURN_TEXT_CHARS = 2_400

function cleanTurnText(raw: string): string {
  return raw
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .replace(/\[前序[^\]]*\][\s\S]*?(?=\n\n|$)/g, '')
    .trim()
}

/** Reads all ordered segment journals of a `native_acp` thread into clean `DistillTurn[]`. */
export async function readNativeAcpTranscript(
  db: WorkflowDb,
  journalStore: SoloJournalStore,
  threadId: string,
  readNativeTurns?: (segment: SoloThreadSegmentRecord) => Promise<SoloJournalTurnRecord[]>
): Promise<{ title: string; turns: DistillTurn[] } | null> {
  const header = db.solo.getThread(threadId)
  if (!header) {
    return null
  }
  const segments = db.solo.listSegments(threadId)
  const legacyTurns = await journalStore.readThreadTurns(segments)
  const nativeTurns: SoloJournalTurnRecord[] = []
  if (readNativeTurns) {
    for (const segment of segments) {
      if (sessionIdFromNativeJournal(segment.journalRelPath)) {
        nativeTurns.push(...(await readNativeTurns(segment)))
      }
    }
  }
  const rawTurns = [...legacyTurns, ...nativeTurns].sort((a, b) => a.segmentSeq - b.segmentSeq)
  const turns: DistillTurn[] = []
  for (const t of rawTurns) {
    const userText = cleanTurnText(t.userMessage)
    if (userText) {
      turns.push({ role: 'user', text: userText.slice(0, MAX_TURN_TEXT_CHARS) })
    }
    const assistantText = cleanTurnText(t.assistantText)
    const toolActions = t.toolActions
      .filter((a) => a.label.trim())
      .slice(0, 8)
      .map((a) => a.label.trim())
    if (assistantText || toolActions.length > 0) {
      turns.push({
        role: 'assistant',
        text: assistantText.slice(0, MAX_TURN_TEXT_CHARS),
        cliId: t.cliId,
        model: t.model,
        ...(toolActions.length > 0 ? { toolActions } : {})
      })
    }
  }
  return { title: header.title, turns }
}

/** Reads a `workflow_run` (autonomous or legacy solo) from `workflow.sqlite` into clean `DistillTurn[]`. */
export function readWorkflowRunTranscript(
  db: WorkflowDb,
  runId: string
): { title: string; turns: DistillTurn[] } | null {
  const run = db.getRun(runId)
  if (!run) {
    return null
  }
  const turns: DistillTurn[] = []
  const autoState = db.getAutonomousState(runId)

  if (autoState) {
    const goal = run.spec.autonomousConfig?.goal || run.title
    if (goal.trim()) {
      turns.push({ role: 'user', text: goal.trim().slice(0, MAX_TURN_TEXT_CHARS) })
    }
    for (const step of autoState.steps) {
      if (step.kind === 'dispatch') {
        const nodeTexts: string[] = []
        const actions: string[] = []
        for (const nid of step.nodeIds) {
          const spec = run.spec.nodes.find((n) => n.nodeId === nid)
          const runtime = db.getNode(runId, nid)
          if (spec) {
            actions.push(spec.title)
          }
          const manifest = runtime?.currentManifestId
            ? db.getManifest(runtime.currentManifestId)
            : null
          if (manifest?.summary) {
            nodeTexts.push(
              `${spec?.title ?? nid}: ${cleanTurnText(manifest.summary).slice(0, 800)}`
            )
          }
        }
        turns.push({
          role: 'assistant',
          text: (nodeTexts.join('\n') || step.rationale || step.title).slice(
            0,
            MAX_TURN_TEXT_CHARS
          ),
          cliId: run.spec.autonomousConfig?.cliId ?? null,
          model: run.spec.autonomousConfig?.model ?? null,
          ...(actions.length > 0 ? { toolActions: actions } : {})
        })
      } else if (step.userReply?.selectedOption || step.userReply?.freeText) {
        const reply = [step.userReply.selectedOption, step.userReply.freeText]
          .filter(Boolean)
          .join('；')
        turns.push({ role: 'user', text: reply.slice(0, MAX_TURN_TEXT_CHARS) })
      } else if (step.kind === 'finish' && step.summary) {
        turns.push({
          role: 'assistant',
          text: cleanTurnText(step.summary).slice(0, MAX_TURN_TEXT_CHARS),
          cliId: run.spec.autonomousConfig?.cliId ?? null,
          model: run.spec.autonomousConfig?.model ?? null
        })
      }
    }
  } else {
    const mainSpec = run.spec.nodes[0]
    if (mainSpec) {
      const chatTurns = db.listChatTurns(runId, mainSpec.nodeId, 50, 0)
      for (const ct of chatTurns) {
        if (ct.turnKind === 'compact_summary') {
          continue
        }
        if (ct.userMessage.trim()) {
          turns.push({ role: 'user', text: ct.userMessage.trim().slice(0, MAX_TURN_TEXT_CHARS) })
        }
        if (ct.assistantSummary.trim()) {
          turns.push({
            role: 'assistant',
            text: cleanTurnText(ct.assistantSummary).slice(0, MAX_TURN_TEXT_CHARS),
            cliId: mainSpec.cliId,
            model: mainSpec.model
          })
        }
      }
      if (turns.length === 0 && mainSpec.prompt.trim()) {
        turns.push({ role: 'user', text: mainSpec.prompt.trim().slice(0, MAX_TURN_TEXT_CHARS) })
        const node = db.getNode(runId, mainSpec.nodeId)
        const manifest = node?.currentManifestId ? db.getManifest(node.currentManifestId) : null
        if (manifest?.summary) {
          turns.push({
            role: 'assistant',
            text: cleanTurnText(manifest.summary).slice(0, MAX_TURN_TEXT_CHARS),
            cliId: mainSpec.cliId,
            model: mainSpec.model
          })
        }
      }
    }
  }

  return { title: run.title, turns }
}

/** Deterministic token-budget trimmer: preserves original goal (first user turn) + most recent turns. */
export function trimDistillTurnsToBudget(
  turns: readonly DistillTurn[],
  maxChars = DEFAULT_DISTILL_BUDGET_CHARS
): DistillTurn[] {
  if (turns.length === 0) {
    return []
  }
  const measure = (t: DistillTurn): number =>
    t.text.length + (t.toolActions ? t.toolActions.join(', ').length : 0) + 32

  const totalAll = turns.reduce((sum, t) => sum + measure(t), 0)
  if (totalAll <= maxChars) {
    return [...turns]
  }

  const first = turns[0]
  const keptTail: DistillTurn[] = []
  let budget = Math.max(0, maxChars - measure(first))
  for (let i = turns.length - 1; i >= 1; i -= 1) {
    const size = measure(turns[i])
    if (size > budget && keptTail.length > 0) {
      break
    }
    keptTail.unshift(turns[i])
    budget -= size
    if (budget <= 0) {
      break
    }
  }
  return [first, ...keptTail]
}

function pickPreferredTarget(
  turns: readonly DistillTurn[],
  clis: readonly CliRadarEntry[]
): { cliId: Exclude<WorkflowCliId, 'shell'>; model: string | null; effort: WorkflowEffort } {
  const installedMap = new Map(
    clis
      .filter((c) => c.adapterRegistered && c.installed && c.id !== 'shell' && c.id !== 'custom')
      .map((c) => [c.id, c])
  )
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const cid = turns[i].cliId as WorkflowCliId | undefined
    if (cid && installedMap.has(cid)) {
      const cli = installedMap.get(cid)!
      return {
        cliId: cid as Exclude<WorkflowCliId, 'shell'>,
        model: turns[i].model ?? cli.defaultModel ?? cli.availableModels[0]?.id ?? null,
        effort: cli.supportedEfforts.includes('medium')
          ? 'medium'
          : (cli.supportedEfforts[0] ?? null)
      }
    }
  }
  const first = [...installedMap.values()][0]
  if (first) {
    return {
      cliId: first.id as Exclude<WorkflowCliId, 'shell'>,
      model: first.defaultModel ?? first.availableModels[0]?.id ?? null,
      effort: first.supportedEfforts.includes('medium')
        ? 'medium'
        : (first.supportedEfforts[0] ?? null)
    }
  }
  return { cliId: 'agy', model: null, effort: 'medium' }
}

/** Unified distill adapter: turns `native_acp` or `workflow_run` history into an editable blueprint definition. */
export async function distillSourceToBlueprintDefinition(args: {
  db: WorkflowDb
  journalStore: SoloJournalStore
  source: DistillSourcePointer
  clis: readonly CliRadarEntry[]
  groupId?: string
  readNativeTurns?: (segment: SoloThreadSegmentRecord) => Promise<SoloJournalTurnRecord[]>
}): Promise<
  WorkflowMutationResult<{ definition: WorkflowBlueprintDefinition; turns: DistillTurn[] }>
> {
  const raw =
    args.source.kind === 'native_acp'
      ? await readNativeAcpTranscript(
          args.db,
          args.journalStore,
          args.source.threadId,
          args.readNativeTurns
        )
      : readWorkflowRunTranscript(args.db, args.source.runId)

  if (!raw || raw.turns.length === 0) {
    return {
      ok: false,
      code: 'RUN_NOT_FOUND',
      message: '未找到可用于提炼的有效对话记录。',
      retryable: false
    }
  }

  const trimmedTurns = trimDistillTurnsToBudget(raw.turns)
  const target = pickPreferredTarget(trimmedTurns, args.clis)
  const userTurns = trimmedTurns.filter((t) => t.role === 'user')
  const toolHints = trimmedTurns.flatMap((t) => t.toolActions ?? []).slice(0, 6)

  const stages: BlueprintStage[] = []
  const primaryGoal = userTurns[0]?.text ?? raw.title

  const analyzeNode: BlueprintNode = {
    nodeId: 'step_analyze',
    title: '需求拆解与执行',
    nodeKind: 'ai',
    cliId: target.cliId,
    model: target.model,
    effort: target.effort,
    prompt: [
      '请基于以下输入目标完成分析与执行：',
      '{{input.goal}}',
      '',
      `参考原始对话背景：${primaryGoal.slice(0, 400)}`,
      toolHints.length > 0 ? `参考关键动作：${toolHints.join('、')}` : ''
    ]
      .filter(Boolean)
      .join('\n'),
    readonly: false,
    rejectPolicy: null
  }
  stages.push({
    stageId: 'stage_1',
    title: '阶段 1 · 分析与执行',
    nodes: [analyzeNode]
  })

  if (userTurns.length > 1 || trimmedTurns.length >= 3) {
    const followUpFocus = userTurns
      .slice(1, 4)
      .map((t, idx) => `${idx + 1}. ${t.text.slice(0, 200)}`)
      .join('\n')
    const reviewNode: BlueprintNode = {
      nodeId: 'step_review',
      title: '核查与收尾汇总',
      nodeKind: 'ai',
      cliId: target.cliId,
      model: target.model,
      effort: target.effort,
      prompt: [
        '请核查上阶段结果并输出最终交付结论：',
        '{{prev.summary}}',
        followUpFocus ? `\n重点复核要求：\n${followUpFocus}` : ''
      ]
        .filter(Boolean)
        .join('\n'),
      readonly: true,
      rejectPolicy: { targetNodeId: 'step_analyze', maxLoops: 2 }
    }
    stages.push({
      stageId: 'stage_2',
      title: '阶段 2 · 复核与交付',
      nodes: [reviewNode]
    })
  }

  const definition: WorkflowBlueprintDefinition = {
    groupId: args.groupId || UNGROUPED_BLUEPRINT_GROUP_ID,
    name: `${raw.title.slice(0, 20)}（提炼）`,
    description: `从单聊对话提炼的 ${stages.length} 阶段可复用工作模式`,
    sortOrder: 0,
    inputs: [
      {
        key: 'goal',
        label: '任务需求',
        kind: 'textarea',
        required: true,
        placeholder: '输入本次任务需求，按上方流程运行…'
      },
      {
        key: 'directory',
        label: '目标仓库（可选）',
        kind: 'directory',
        required: false,
        placeholder: '留空则无需绑定本地仓库'
      }
    ],
    stages
  }

  return { ok: true, data: { definition, turns: trimmedTurns } }
}
