import type { CliRadarEntry, WorkflowCliId } from '../../../../../shared/workflow/workflow-types'
import type { DraftNodeItem, DraftStage } from './orchestrator-types'

let stageDndCounter = 0

export function nextDraftDndId(prefix: string): string {
  stageDndCounter += 1
  return `${prefix}_${Date.now().toString(36)}_${stageDndCounter}`
}

export function resolveDefaultModelForCli(
  cliId: WorkflowCliId,
  clis: CliRadarEntry[]
): string | null {
  if (cliId === 'shell') {
    return null
  }
  const entry = clis.find((c) => c.id === cliId)
  if (entry?.defaultModel) {
    return entry.defaultModel
  }
  if (entry?.availableModels[0]?.id) {
    return entry.availableModels[0].id
  }
  const fallback: Partial<Record<WorkflowCliId, string>> = {
    codex: 'gpt-6-luna',
    kiro: 'claude-sonnet-4.5',
    agy: 'gemini-3.5-pro',
    claude: 'claude-sonnet-4-5',
    gemini: 'gemini-2.5-pro'
  }
  return fallback[cliId] ?? null
}

export function insertStageAtIndex(
  stages: DraftStage[],
  slotIndex: number,
  node: DraftNodeItem
): DraftStage[] {
  const clamped = Math.max(0, Math.min(slotIndex, stages.length))
  const next = [...stages]
  next.splice(clamped, 0, {
    stageId: nextDraftDndId('stage'),
    edgeTransferMode: 'summary_diff',
    nodes: [node]
  })
  return next
}

export function appendNodeToStage(
  stages: DraftStage[],
  stageId: string,
  node: DraftNodeItem
): DraftStage[] {
  return stages.map((stage) =>
    stage.stageId === stageId ? { ...stage, nodes: [...stage.nodes, node] } : stage
  )
}

export function moveNodeAcrossStages(
  stages: DraftStage[],
  fromStageId: string,
  localId: string,
  toStageId: string
): DraftStage[] {
  if (fromStageId === toStageId) {
    return stages
  }
  const sourceStage = stages.find((s) => s.stageId === fromStageId)
  const targetStage = stages.find((s) => s.stageId === toStageId)
  if (!sourceStage || !targetStage) {
    return stages
  }
  const movedNode = sourceStage.nodes.find((n) => n.localId === localId)
  if (!movedNode) {
    return stages
  }
  return stages
    .map((stage) => {
      if (stage.stageId === fromStageId) {
        return { ...stage, nodes: stage.nodes.filter((n) => n.localId !== localId) }
      }
      if (stage.stageId === toStageId) {
        return { ...stage, nodes: [...stage.nodes, movedNode] }
      }
      return stage
    })
    .filter((stage) => stage.nodes.length > 0)
}

export function splitNodeIntoNewStage(
  stages: DraftStage[],
  fromStageId: string,
  localId: string,
  slotIndex: number
): DraftStage[] {
  const srcIdx = stages.findIndex((s) => s.stageId === fromStageId)
  if (srcIdx === -1) {
    return stages
  }
  const movedNode = stages[srcIdx].nodes.find((n) => n.localId === localId)
  if (!movedNode) {
    return stages
  }
  const remainingNodes = stages[srcIdx].nodes.filter((n) => n.localId !== localId)
  const next = stages.map((stage, idx) =>
    idx === srcIdx ? { ...stage, nodes: remainingNodes } : stage
  )
  let insertAt = slotIndex
  if (remainingNodes.length === 0) {
    next.splice(srcIdx, 1)
    if (srcIdx < insertAt) {
      insertAt -= 1
    }
  }
  const clamped = Math.max(0, Math.min(insertAt, next.length))
  next.splice(clamped, 0, {
    stageId: nextDraftDndId('stage'),
    edgeTransferMode: 'summary_diff',
    nodes: [movedNode]
  })
  return next
}

export function toggleIncomingStageEdgeMode(stages: DraftStage[], stageId: string): DraftStage[] {
  const idx = stages.findIndex((s) => s.stageId === stageId)
  if (idx <= 0) {
    return stages
  }
  // Multi-upstream fan-in is always locked to summary_diff (汇总审阅).
  if (stages[idx - 1].nodes.length > 1) {
    return stages
  }
  return stages.map((stage, sIdx) =>
    sIdx === idx
      ? {
          ...stage,
          edgeTransferMode:
            stage.edgeTransferMode === 'inherit_patch' ? 'summary_diff' : 'inherit_patch'
        }
      : stage
  )
}
