import type {
  BlueprintNode,
  WorkflowBlueprint
} from '../../../../../shared/workflow/workflow-phase6a-types'

export const CANVAS_PAD_X = 48
export const CANVAS_PAD_TOP = 36
export const STAGE_GAP_X = 112
export const STAGE_PAD_X = 18
export const STAGE_PAD_TOP = 44
export const STAGE_PAD_BOTTOM = 20
export const NODE_WIDTH = 280
export const NODE_BASE_HEIGHT = 126
export const NODE_GATE_HEIGHT = 192
export const NODE_GAP_Y = 26
export const FEEDBACK_BUS_GAP_Y = 58
export const FEEDBACK_BUS_BOTTOM_PAD = 44

export type Point = { x: number; y: number }

export type StageBoxLayout = {
  stageId: string
  stageIndex: number
  title: string
  x: number
  y: number
  width: number
  height: number
  isHumanGateStage: boolean
  nodeIds: string[]
}

export type NodeCardLayout = {
  node: BlueprintNode
  stageId: string
  stageIndex: number
  x: number
  y: number
  width: number
  height: number
  leftPort: Point
  rightPort: Point
  bottomPort: Point
}

export type ForwardEdgeLayout = {
  id: string
  fromStageIndex: number
  toStageIndex: number
  fromNodeId: string
  toNodeId: string
  path: string
}

export type StageTransitionBadgeLayout = {
  id: string
  fromStageIndex: number
  toStageIndex: number
  x: number
  y: number
  label: string
}

export type FeedbackDropStem = {
  fromNodeId: string
  targetNodeId: string
  maxLoops: number
  x: number
  fromY: number
  busY: number
}

export type FeedbackRiserStem = {
  targetNodeId: string
  targetTitle: string
  x: number
  busY: number
  toY: number
}

export type UnifiedFeedbackBusLayout = {
  busY: number
  minX: number
  maxX: number
  labelX: number
  labelText: string
  drops: FeedbackDropStem[]
  risers: FeedbackRiserStem[]
}

export type BlueprintCanvasLayout = {
  width: number
  height: number
  stages: StageBoxLayout[]
  nodes: NodeCardLayout[]
  nodeById: Record<string, NodeCardLayout>
  forwardEdges: ForwardEdgeLayout[]
  transitionBadges: StageTransitionBadgeLayout[]
  feedbackBus: UnifiedFeedbackBusLayout | null
}

function estimateNodeHeight(node: BlueprintNode): number {
  return node.nodeKind === 'human_gate' ? NODE_GATE_HEIGHT : NODE_BASE_HEIGHT
}

function buildSmoothCubic(from: Point, to: Point): string {
  const dx = Math.max(28, Math.abs(to.x - from.x) * 0.5)
  return `M ${from.x} ${from.y} C ${from.x + dx} ${from.y}, ${to.x - dx} ${to.y}, ${to.x} ${to.y}`
}

function buildFeedbackBus(
  nodes: NodeCardLayout[],
  nodeById: Record<string, NodeCardLayout>,
  maxStageBottom: number
): UnifiedFeedbackBusLayout | null {
  const drops: FeedbackDropStem[] = []
  const targetIds = new Set<string>()
  const maxLoopsSet = new Set<number>()

  for (const layout of nodes) {
    const policy = layout.node.rejectPolicy
    if (!policy) {
      continue
    }
    const target = nodeById[policy.targetNodeId]
    if (!target || target.stageIndex >= layout.stageIndex) {
      continue
    }
    drops.push({
      fromNodeId: layout.node.nodeId,
      targetNodeId: policy.targetNodeId,
      maxLoops: policy.maxLoops,
      x: layout.bottomPort.x,
      fromY: layout.bottomPort.y,
      busY: maxStageBottom + FEEDBACK_BUS_GAP_Y
    })
    targetIds.add(policy.targetNodeId)
    maxLoopsSet.add(policy.maxLoops)
  }

  if (drops.length === 0) {
    return null
  }

  const busY = maxStageBottom + FEEDBACK_BUS_GAP_Y
  const risers: FeedbackRiserStem[] = [...targetIds].map((targetNodeId) => {
    const target = nodeById[targetNodeId]!
    return {
      targetNodeId,
      targetTitle: target.node.title,
      x: target.bottomPort.x,
      busY,
      toY: target.bottomPort.y
    }
  })

  const allXs = [...drops.map((d) => d.x), ...risers.map((r) => r.x)]
  const minX = Math.min(...allXs)
  const maxX = Math.max(...allXs)
  const labelX = (minX + maxX) / 2
  const maxLoopText =
    maxLoopsSet.size === 1
      ? `上限 ${[...maxLoopsSet][0]} 次`
      : `上限 ${Math.max(...maxLoopsSet)} 次`
  const targetLabel =
    risers.length === 1 ? `不通过退回${risers[0].targetTitle}` : '不通过沿红轨退回上游重做'

  return {
    busY,
    minX,
    maxX,
    labelX,
    labelText: `公共回流主干 · ${targetLabel}（${maxLoopText}）`,
    drops,
    risers
  }
}

/**
 * Deterministic left-to-right auto-layout for restricted blueprint state machines:
 * serial stages, parallel fan-out/fan-in within stages, and one unified bottom red feedback bus.
 */
export function computeBlueprintCanvasLayout(blueprint: WorkflowBlueprint): BlueprintCanvasLayout {
  const stageWidths = NODE_WIDTH + STAGE_PAD_X * 2
  const rawHeights = blueprint.stages.map((stage) => {
    const nodesHeight = stage.nodes.reduce(
      (sum, node, idx) => sum + estimateNodeHeight(node) + (idx > 0 ? NODE_GAP_Y : 0),
      0
    )
    return STAGE_PAD_TOP + Math.max(NODE_BASE_HEIGHT, nodesHeight) + STAGE_PAD_BOTTOM
  })
  const maxStageHeight = rawHeights.length > 0 ? Math.max(...rawHeights) : NODE_BASE_HEIGHT + 64

  const stages: StageBoxLayout[] = []
  const nodes: NodeCardLayout[] = []
  const nodeById: Record<string, NodeCardLayout> = {}

  blueprint.stages.forEach((stage, stageIndex) => {
    const stageHeight = rawHeights[stageIndex] ?? maxStageHeight
    const stageX = CANVAS_PAD_X + stageIndex * (stageWidths + STAGE_GAP_X)
    const stageY = CANVAS_PAD_TOP + Math.round((maxStageHeight - stageHeight) / 2)
    const isHumanGateStage =
      stage.nodes.length > 0 && stage.nodes.every((n) => n.nodeKind === 'human_gate')

    stages.push({
      stageId: stage.stageId,
      stageIndex,
      title: stage.title,
      x: stageX,
      y: stageY,
      width: stageWidths,
      height: stageHeight,
      isHumanGateStage,
      nodeIds: stage.nodes.map((n) => n.nodeId)
    })

    let cursorY = stageY + STAGE_PAD_TOP
    for (const node of stage.nodes) {
      const height = estimateNodeHeight(node)
      const x = stageX + STAGE_PAD_X
      const y = cursorY
      const layout: NodeCardLayout = {
        node,
        stageId: stage.stageId,
        stageIndex,
        x,
        y,
        width: NODE_WIDTH,
        height,
        leftPort: { x, y: y + height / 2 },
        rightPort: { x: x + NODE_WIDTH, y: y + height / 2 },
        bottomPort: { x: x + NODE_WIDTH / 2, y: y + height }
      }
      nodes.push(layout)
      nodeById[node.nodeId] = layout
      cursorY += height + NODE_GAP_Y
    }
  })

  const forwardEdges: ForwardEdgeLayout[] = []
  const transitionBadges: StageTransitionBadgeLayout[] = []
  const centerY = CANVAS_PAD_TOP + maxStageHeight / 2

  for (let i = 0; i < stages.length - 1; i += 1) {
    const leftStage = stages[i]!
    const rightStage = stages[i + 1]!
    const midX = (leftStage.x + leftStage.width + rightStage.x) / 2
    const junction: Point = { x: midX, y: centerY }

    transitionBadges.push({
      id: `badge_${i}_${i + 1}`,
      fromStageIndex: i,
      toStageIndex: i + 1,
      x: midX,
      y: centerY,
      label: '通过'
    })

    if (leftStage.nodeIds.length === 1 && rightStage.nodeIds.length === 1) {
      const fromNode = nodeById[leftStage.nodeIds[0]!]!
      const toNode = nodeById[rightStage.nodeIds[0]!]!
      forwardEdges.push({
        id: `fwd_${fromNode.node.nodeId}_${toNode.node.nodeId}`,
        fromStageIndex: i,
        toStageIndex: i + 1,
        fromNodeId: fromNode.node.nodeId,
        toNodeId: toNode.node.nodeId,
        path: buildSmoothCubic(fromNode.rightPort, toNode.leftPort)
      })
      continue
    }

    for (const fromId of leftStage.nodeIds) {
      const fromNode = nodeById[fromId]!
      forwardEdges.push({
        id: `fwd_in_${i}_${fromId}`,
        fromStageIndex: i,
        toStageIndex: i + 1,
        fromNodeId: fromId,
        toNodeId: `junction_${i}`,
        path: buildSmoothCubic(fromNode.rightPort, junction)
      })
    }
    for (const toId of rightStage.nodeIds) {
      const toNode = nodeById[toId]!
      forwardEdges.push({
        id: `fwd_out_${i}_${toId}`,
        fromStageIndex: i,
        toStageIndex: i + 1,
        fromNodeId: `junction_${i}`,
        toNodeId: toId,
        path: buildSmoothCubic(junction, toNode.leftPort)
      })
    }
  }

  const maxStageBottom =
    stages.length > 0 ? Math.max(...stages.map((s) => s.y + s.height)) : CANVAS_PAD_TOP + 180
  const feedbackBus = buildFeedbackBus(nodes, nodeById, maxStageBottom)
  const contentRight =
    stages.length > 0
      ? Math.max(...stages.map((s) => s.x + s.width)) + CANVAS_PAD_X
      : CANVAS_PAD_X * 2 + stageWidths
  const contentBottom = feedbackBus
    ? feedbackBus.busY + FEEDBACK_BUS_BOTTOM_PAD
    : maxStageBottom + CANVAS_PAD_TOP

  return {
    width: contentRight,
    height: contentBottom,
    stages,
    nodes,
    nodeById,
    forwardEdges,
    transitionBadges,
    feedbackBus
  }
}
