import React, { useMemo } from 'react'
import { Check, RotateCcw } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type {
  WorkflowBlueprint,
  WorkflowNodeDetailResult,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { nodeDetailKey } from '../store/orchestrator-store'
import { computeBlueprintCanvasLayout } from '../utils/blueprint-canvas-layout'
import { BlueprintNodeCard } from './BlueprintNodeCard'

type BlueprintStateMachineCanvasProps = {
  blueprint: WorkflowBlueprint
  snapshot: WorkflowRunSnapshot | null
  nodeDetailsByKey: Record<string, WorkflowNodeDetailResult>
  selectedNodeId: string | null
  inFlightActions: Record<string, boolean>
  onSelectNode: (nodeId: string) => void
  onDecideGate: (nodeId: string, decision: 'approve' | 'reject', comment: string) => void
}

export function BlueprintStateMachineCanvas({
  blueprint,
  snapshot,
  nodeDetailsByKey,
  selectedNodeId,
  inFlightActions,
  onSelectNode,
  onDecideGate
}: BlueprintStateMachineCanvasProps): React.JSX.Element {
  const effectiveBlueprint = snapshot?.blueprintState?.blueprint ?? blueprint
  const layout = useMemo(
    () => computeBlueprintCanvasLayout(effectiveBlueprint),
    [effectiveBlueprint]
  )

  const runtimeById = useMemo(
    () => new Map((snapshot?.nodes ?? []).map((n) => [n.nodeId, n])),
    [snapshot?.nodes]
  )

  const bpState = snapshot?.blueprintState ?? null
  const activeReject = bpState?.activeRejectEdge ?? null
  const activeStageIndex = bpState?.stageIndex ?? -1
  const busActive = Boolean(activeReject)

  return (
    <div
      data-testid="blueprint-state-machine-canvas"
      className="relative flex min-h-0 flex-1 overflow-auto scrollbar-sleek"
    >
      <div
        className="relative mx-auto my-auto shrink-0"
        style={{ width: layout.width, height: layout.height }}
      >
        {/* SVG Layer: stage dashed boxes, forward green paths, unified bottom red feedback bus */}
        <svg
          width={layout.width}
          height={layout.height}
          className="pointer-events-none absolute inset-0 overflow-visible"
          aria-hidden="true"
        >
          <defs>
            <marker
              id="orca-arrow-green"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#10B981" />
            </marker>
            <marker
              id="orca-arrow-muted"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="rgba(16,185,129,0.5)" />
            </marker>
            <marker
              id="orca-arrow-red"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#EF4444" />
            </marker>
          </defs>

          {/* Forward positive edges (green solid) */}
          {layout.forwardEdges.map((edge) => {
            const passed = activeStageIndex > edge.fromStageIndex
            const isTerminalTarget = !edge.toNodeId.startsWith('junction_')
            return (
              <path
                key={edge.id}
                d={edge.path}
                fill="none"
                stroke={passed ? '#10B981' : 'rgba(16,185,129,0.45)'}
                strokeWidth={passed ? 2 : 1.5}
                markerEnd={
                  isTerminalTarget
                    ? passed
                      ? 'url(#orca-arrow-green)'
                      : 'url(#orca-arrow-muted)'
                    : undefined
                }
              />
            )
          })}

          {/* Unified bottom red dashed feedback bus (公共回流主干) */}
          {layout.feedbackBus ? (
            <g data-testid="blueprint-unified-feedback-bus">
              {/* Vertical drop stems from every rejecting node down to the single bus */}
              {layout.feedbackBus.drops.map((drop) => {
                const isTriggered = activeReject?.fromNodeId === drop.fromNodeId
                return (
                  <line
                    key={`drop_${drop.fromNodeId}`}
                    x1={drop.x}
                    y1={drop.fromY}
                    x2={drop.x}
                    y2={drop.busY}
                    stroke={isTriggered ? '#F87171' : 'rgba(239,68,68,0.6)'}
                    strokeWidth={isTriggered ? 2.2 : 1.5}
                    strokeDasharray="5 4"
                    className={isTriggered ? 'orca-feedback-bus-active' : undefined}
                  />
                )
              })}

              {/* Single shared horizontal red trunk at bottom */}
              <line
                data-testid="blueprint-feedback-bus-trunk"
                x1={layout.feedbackBus.minX}
                y1={layout.feedbackBus.busY}
                x2={layout.feedbackBus.maxX}
                y2={layout.feedbackBus.busY}
                stroke={busActive ? '#F87171' : 'rgba(239,68,68,0.68)'}
                strokeWidth={busActive ? 2.4 : 1.6}
                strokeDasharray="6 4"
                className={busActive ? 'orca-feedback-bus-active' : undefined}
              />

              {/* Vertical riser stems up into target upstream nodes */}
              {layout.feedbackBus.risers.map((riser) => {
                const isTriggered = activeReject?.toNodeId === riser.targetNodeId
                return (
                  <line
                    key={`riser_${riser.targetNodeId}`}
                    x1={riser.x}
                    y1={riser.busY}
                    x2={riser.x}
                    y2={riser.toY + 4}
                    stroke={isTriggered ? '#F87171' : 'rgba(239,68,68,0.72)'}
                    strokeWidth={isTriggered ? 2.2 : 1.6}
                    strokeDasharray="5 4"
                    markerEnd="url(#orca-arrow-red)"
                    className={isTriggered ? 'orca-feedback-bus-active' : undefined}
                  />
                )
              })}
            </g>
          ) : null}
        </svg>

        {/* Stage dashed containers */}
        {layout.stages.map((stage) => {
          const isWaitingGateStage =
            stage.isHumanGateStage &&
            stage.nodeIds.some((id) => runtimeById.get(id)?.status === 'WaitingApproval')
          return (
            <div
              key={stage.stageId}
              data-testid={`blueprint-stage-box-${stage.stageId}`}
              style={{
                left: stage.x,
                top: stage.y,
                width: stage.width,
                height: stage.height
              }}
              className={cn(
                'pointer-events-none absolute rounded-2xl border border-dashed',
                isWaitingGateStage
                  ? 'border-[#F59E0B]/50 bg-[#F59E0B]/[0.04]'
                  : stage.isHumanGateStage
                    ? 'border-[#F59E0B]/30 bg-[#F59E0B]/[0.02]'
                    : 'border-white/[0.14] bg-white/[0.015]'
              )}
            >
              <div
                className={cn(
                  'inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium',
                  'ml-3.5 mt-3',
                  stage.isHumanGateStage
                    ? 'border-[#F59E0B]/35 bg-[#1C160D] text-[#FCD34D]'
                    : 'border-white/[0.1] bg-[#141416] text-[#A1A1AA]'
                )}
              >
                阶段 {stage.stageIndex + 1} · {stage.title}
              </div>
            </div>
          )
        })}

        {/* Transition "✓ 通过" badges between stages */}
        {layout.transitionBadges.map((badge) => {
          const passed = activeStageIndex > badge.fromStageIndex
          return (
            <div
              key={badge.id}
              style={{ left: badge.x, top: badge.y }}
              className={cn(
                'pointer-events-none absolute -translate-x-1/2 -translate-y-1/2',
                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium',
                passed
                  ? 'border-[#10B981]/50 bg-[#0D231B] text-[#34D399]'
                  : 'border-[#10B981]/25 bg-[#111916] text-[#6EE7B7]/80'
              )}
            >
              <Check size={10} aria-hidden />
              <span>{badge.label}</span>
            </div>
          )
        })}

        {/* Unified feedback bus pill label */}
        {layout.feedbackBus ? (
          <div
            data-testid="blueprint-feedback-bus-label"
            style={{ left: layout.feedbackBus.labelX, top: layout.feedbackBus.busY }}
            className={cn(
              'pointer-events-none absolute -translate-x-1/2 -translate-y-1/2',
              'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-[11px] font-medium',
              busActive
                ? 'border-[#EF4444]/65 bg-[#2A1215] text-[#FCA5A5] shadow-[0_0_16px_rgba(239,68,68,0.28)]'
                : 'border-[#EF4444]/35 bg-[#1B1012] text-[#F87171]'
            )}
          >
            <RotateCcw size={11} aria-hidden />
            <span>{layout.feedbackBus.labelText}</span>
            {activeReject ? (
              <span className="rounded bg-[#EF4444]/25 px-1.5 py-0.2 text-[10px] text-[#FEE2E2]">
                第 {activeReject.loopIndex} 次触发
              </span>
            ) : null}
          </div>
        ) : null}

        {/* Node cards overlay */}
        {layout.nodes.map((nodeLayout) => {
          const { node } = nodeLayout
          const runtime = runtimeById.get(node.nodeId)
          const detail = snapshot
            ? nodeDetailsByKey[nodeDetailKey(snapshot.run.runId, node.nodeId)]
            : undefined
          const gateBusy = snapshot
            ? Boolean(inFlightActions[`gate:${snapshot.run.runId}:${node.nodeId}`])
            : false

          return (
            <div
              key={node.nodeId}
              style={{
                left: nodeLayout.x,
                top: nodeLayout.y,
                width: nodeLayout.width,
                height: nodeLayout.height
              }}
              className="absolute"
            >
              <BlueprintNodeCard
                node={node}
                runtime={runtime}
                detail={detail}
                blueprintState={bpState}
                selected={selectedNodeId === node.nodeId}
                gateBusy={gateBusy}
                onSelect={() => onSelectNode(node.nodeId)}
                onDecideGate={(decision, comment) => onDecideGate(node.nodeId, decision, comment)}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}
