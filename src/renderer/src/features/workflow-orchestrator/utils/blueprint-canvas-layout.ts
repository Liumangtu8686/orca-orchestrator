import type {
  BlueprintNode,
  WorkflowBlueprint
} from '../../../../../shared/workflow/workflow-phase6a-types'

export const CANVAS_PAD_X = 48
export const CANVAS_PAD_TOP = 32
export const STAGE_GAP_X = 72
export const STAGE_PAD_X = 16
export const STAGE_PAD_TOP = 42
export const STAGE_PAD_BOTTOM = 16
export const STAGE_EDIT_FOOTER_HEIGHT = 36
export const EMPTY_STAGE_BODY_HEIGHT = 82
export const NODE_WIDTH = 228
export const NODE_BASE_HEIGHT = 140
export const NODE_GATE_HEIGHT = NODE_BASE_HEIGHT
export const NODE_GAP_Y = 20
export const FEEDBACK_BUS_GAP_Y = 54
export const FEEDBACK_BUS_BOTTOM_PAD = 42
export const ADD_STAGE_SLOT_WIDTH = 136

export type BlueprintCanvasViewMode = 'edit' | 'run_live' | 'run_history'

export type BlueprintCanvasLayoutOptions = {
  viewMode?: BlueprintCanvasViewMode
  activeWaitingGateIds?: ReadonlySet<string>
}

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
  isEmpty: boolean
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
  midX: number
  midY: number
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
  maxLoops: number
  drops: FeedbackDropStem[]
  risers: FeedbackRiserStem[]
}

export type AddStageSlotLayout = {
  insertIndex: number
  x: number
  y: number
  kind: 'between' | 'append'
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
  addStageSlots: AddStageSlotLayout[]
}

function estimateNodeHeight(node: BlueprintNode, options?: BlueprintCanvasLayoutOptions): number {
  const isWaitingGate =
    options?.viewMode !== 'edit' && Boolean(options?.activeWaitingGateIds?.has(node.nodeId))
  return isWaitingGate ? NODE_GATE_HEIGHT : NODE_BASE_HEIGHT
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
  const maxLoops = maxLoopsSet.size === 1 ? [...maxLoopsSet][0]! : Math.max(...maxLoopsSet)
  const labelText =
    risers.length === 1
      ? `驳回退回至「${risers[0]!.targetTitle}」· 最多 ${maxLoops} 次`
      : `驳回退回 · 最多 ${maxLoops} 次`

  return {
    busY,
    minX,
    maxX,
    labelX,
    labelText,
    maxLoops,
    drops,
    risers
  }
}

/**
 * Deterministic left-to-right auto-layout for restricted blueprint state machines:
 * serial stages, parallel fan-out/fan-in within stages, and one unified bottom feedback return track.
 */
export function computeBlueprintCanvasLayout(
  blueprint: WorkflowBlueprint,
  options: BlueprintCanvasLayoutOptions = {}
): BlueprintCanvasLayout {
  const isEditMode = (options.viewMode ?? 'edit') === 'edit'
  const stageWidth = NODE_WIDTH + STAGE_PAD_X * 2
  const footerPad = isEditMode ? STAGE_EDIT_FOOTER_HEIGHT : 0

  const rawHeights = blueprint.stages.map((stage) => {
    if (stage.nodes.length === 0) {
      return STAGE_PAD_TOP + EMPTY_STAGE_BODY_HEIGHT + STAGE_PAD_BOTTOM
    }
    const nodesHeight = stage.nodes.reduce(
      (sum, node, idx) => sum + estimateNodeHeight(node, options) + (idx > 0 ? NODE_GAP_Y : 0),
      0
    )
    return STAGE_PAD_TOP + Math.max(NODE_BASE_HEIGHT, nodesHeight) + STAGE_PAD_BOTTOM + footerPad
  })
  const maxStageHeight = rawHeights.length > 0 ? Math.max(...rawHeights) : NODE_BASE_HEIGHT + 64

  const stages: StageBoxLayout[] = []
  const nodes: NodeCardLayout[] = []
  const nodeById: Record<string, NodeCardLayout> = {}

  blueprint.stages.forEach((stage, stageIndex) => {
    const stageHeight = rawHeights[stageIndex] ?? maxStageHeight
    const stageX = CANVAS_PAD_X + stageIndex * (stageWidth + STAGE_GAP_X)
    const stageY = CANVAS_PAD_TOP + Math.round((maxStageHeight - stageHeight) / 2)
    const isHumanGateStage =
      stage.nodes.length > 0 && stage.nodes.every((n) => n.nodeKind === 'human_gate')

    stages.push({
      stageId: stage.stageId,
      stageIndex,
      title: stage.title,
      x: stageX,
      y: stageY,
      width: stageWidth,
      height: stageHeight,
      isHumanGateStage,
      isEmpty: stage.nodes.length === 0,
      nodeIds: stage.nodes.map((n) => n.nodeId)
    })

    let cursorY = stageY + STAGE_PAD_TOP
    for (const node of stage.nodes) {
      const height = estimateNodeHeight(node, options)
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
  const addStageSlots: AddStageSlotLayout[] = []
  const centerY = CANVAS_PAD_TOP + maxStageHeight / 2

  for (let i = 0; i < stages.length - 1; i += 1) {
    const leftStage = stages[i]!
    const rightStage = stages[i + 1]!
    const midX = (leftStage.x + leftStage.width + rightStage.x) / 2
    const junction: Point = { x: midX, y: centerY }

    if (isEditMode) {
      addStageSlots.push({
        insertIndex: i + 1,
        x: midX,
        y: CANVAS_PAD_TOP + 12,
        kind: 'between'
      })
    }

    if (leftStage.nodeIds.length === 0 || rightStage.nodeIds.length === 0) {
      continue
    }

    if (leftStage.isHumanGateStage || rightStage.isHumanGateStage) {
      transitionBadges.push({
        id: `badge_${i}_${i + 1}`,
        fromStageIndex: i,
        toStageIndex: i + 1,
        x: midX,
        y: centerY,
        label: '门禁'
      })
    }

    if (leftStage.nodeIds.length === 1 && rightStage.nodeIds.length === 1) {
      const fromNode = nodeById[leftStage.nodeIds[0] ?? '']
      const toNode = nodeById[rightStage.nodeIds[0] ?? '']
      if (!fromNode || !toNode) {
        continue
      }
      forwardEdges.push({
        id: `fwd_${fromNode.node.nodeId}_${toNode.node.nodeId}`,
        fromStageIndex: i,
        toStageIndex: i + 1,
        fromNodeId: fromNode.node.nodeId,
        toNodeId: toNode.node.nodeId,
        path: buildSmoothCubic(fromNode.rightPort, toNode.leftPort),
        midX: (fromNode.rightPort.x + toNode.leftPort.x) / 2,
        midY: (fromNode.rightPort.y + toNode.leftPort.y) / 2
      })
      continue
    }

    for (const fromId of leftStage.nodeIds) {
      const fromNode = nodeById[fromId]
      if (!fromNode) {
        continue
      }
      forwardEdges.push({
        id: `fwd_in_${i}_${fromId}`,
        fromStageIndex: i,
        toStageIndex: i + 1,
        fromNodeId: fromId,
        toNodeId: `junction_${i}`,
        path: buildSmoothCubic(fromNode.rightPort, junction),
        midX: (fromNode.rightPort.x + junction.x) / 2,
        midY: (fromNode.rightPort.y + junction.y) / 2
      })
    }
    for (const toId of rightStage.nodeIds) {
      const toNode = nodeById[toId]
      if (!toNode) {
        continue
      }
      forwardEdges.push({
        id: `fwd_out_${i}_${toId}`,
        fromStageIndex: i,
        toStageIndex: i + 1,
        fromNodeId: `junction_${i}`,
        toNodeId: toId,
        path: buildSmoothCubic(junction, toNode.leftPort),
        midX: (junction.x + toNode.leftPort.x) / 2,
        midY: (junction.y + toNode.leftPort.y) / 2
      })
    }
  }

  const lastStageRight =
    stages.length > 0 ? Math.max(...stages.map((s) => s.x + s.width)) : CANVAS_PAD_X
  if (isEditMode && stages.length > 0) {
    addStageSlots.push({
      insertIndex: stages.length,
      x: lastStageRight + 40,
      y: centerY,
      kind: 'append'
    })
  }

  const maxStageBottom =
    stages.length > 0 ? Math.max(...stages.map((s) => s.y + s.height)) : CANVAS_PAD_TOP + 180
  const feedbackBus = buildFeedbackBus(nodes, nodeById, maxStageBottom)
  const trailingPad = isEditMode && stages.length > 0 ? ADD_STAGE_SLOT_WIDTH + 60 : CANVAS_PAD_X
  const contentRight =
    stages.length > 0 ? lastStageRight + trailingPad : CANVAS_PAD_X * 2 + stageWidth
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
    feedbackBus,
    addStageSlots
  }
}

export function computeCanvasScrollLeftForNode(
  layout: BlueprintCanvasLayout,
  nodeId: string,
  scrollLeft: number,
  clientWidth: number,
  pad = 28
): number | null {
  const nodeLayout = layout.nodeById[nodeId]
  if (!nodeLayout || clientWidth <= 0) {
    return null
  }
  const stage = layout.stages[nodeLayout.stageIndex]
  const targetLeft = Math.max(0, (stage?.x ?? nodeLayout.x) - pad)
  const targetRight = (stage ? stage.x + stage.width : nodeLayout.x + nodeLayout.width) + pad
  const viewRight = scrollLeft + clientWidth
  if (targetRight > viewRight) {
    const idealLeft = Math.max(0, targetRight - clientWidth)
    return targetRight - targetLeft <= clientWidth ? idealLeft : Math.min(targetLeft, idealLeft)
  }
  if (targetLeft < scrollLeft) {
    return targetLeft
  }
  return null
}

export function scrollCanvasNodeIntoView(
  container: HTMLElement,
  layout: BlueprintCanvasLayout,
  nodeId: string
): void {
  const escaped =
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(nodeId)
      : nodeId.replaceAll('"', '\\"')
  const cardEl = container.querySelector<HTMLElement>(
    `[data-testid="blueprint-node-card-${escaped}"]`
  )
  if (cardEl && typeof cardEl.scrollIntoView === 'function') {
    cardEl.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
    return
  }
  const nextLeft = computeCanvasScrollLeftForNode(
    layout,
    nodeId,
    container.scrollLeft,
    container.clientWidth
  )
  if (nextLeft !== null) {
    container.scrollLeft = nextLeft
  }
}
