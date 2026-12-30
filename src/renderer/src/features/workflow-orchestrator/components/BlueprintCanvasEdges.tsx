import React from 'react'
import { RotateCcw } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { TypedArtifact } from '../../../../../shared/workflow/typed-artifacts'
import { handoffFileLines } from '../utils/artifact-preview-policy'
import type {
  BlueprintCanvasLayout,
  BlueprintCanvasViewMode
} from '../utils/blueprint-canvas-layout'

export type EdgeVisualState = 'passed' | 'running' | 'neutral'

type EdgeHandoff = { artifacts: TypedArtifact[]; rule: string }

type BlueprintCanvasEdgesProps = {
  layout: BlueprintCanvasLayout
  viewMode: BlueprintCanvasViewMode
  edgeState: (fromStageIndex: number) => EdgeVisualState
  handoffs: Record<string, EdgeHandoff>
  activeEdgeId: string | null
  onHoverEdge: (edgeId: string | null) => void
  onEdgeClick: (edgeId: string) => void
  triggeredDropIds: ReadonlySet<string>
  triggeredTargetIds: ReadonlySet<string>
  hasTriggeredReject: boolean
  activeReject: { fromNodeId: string; toNodeId: string } | null
  latestReject: { loopIndex: number } | null
}

function strokeFor(state: EdgeVisualState): string {
  if (state === 'passed') {
    return '#10B981'
  }
  if (state === 'running') {
    return '#38BDF8'
  }
  return 'rgba(255,255,255,0.22)'
}

export function BlueprintCanvasEdges({
  layout,
  viewMode,
  edgeState,
  handoffs,
  activeEdgeId,
  onHoverEdge,
  onEdgeClick,
  triggeredDropIds,
  triggeredTargetIds,
  hasTriggeredReject,
  activeReject,
  latestReject
}: BlueprintCanvasEdgesProps): React.JSX.Element {
  const activeEdge = layout.forwardEdges.find((edge) => edge.id === activeEdgeId) ?? null
  const activeHandoff = activeEdge ? handoffs[activeEdge.id] : null
  const handoffLines = activeHandoff ? handoffFileLines(activeHandoff.artifacts) : []
  return (
    <>
      <svg
        width={layout.width}
        height={layout.height}
        className="pointer-events-none absolute inset-0 overflow-visible"
        aria-hidden="true"
      >
        <defs>
          {[
            { id: 'orca-arrow-neutral', fill: 'rgba(161,161,170,0.65)' },
            { id: 'orca-arrow-green', fill: '#10B981' },
            { id: 'orca-arrow-blue', fill: '#38BDF8' },
            { id: 'orca-arrow-red', fill: '#F87171' }
          ].map((marker) => (
            <marker
              key={marker.id}
              id={marker.id}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill={marker.fill} />
            </marker>
          ))}
        </defs>
        {layout.forwardEdges.map((edge) => {
          const state = edgeState(edge.fromStageIndex)
          const terminal = !edge.toNodeId.startsWith('junction_')
          const marker =
            state === 'passed'
              ? 'url(#orca-arrow-green)'
              : state === 'running'
                ? 'url(#orca-arrow-blue)'
                : 'url(#orca-arrow-neutral)'
          return (
            <g key={edge.id}>
              <path
                d={edge.path}
                fill="none"
                stroke="transparent"
                strokeWidth={14}
                style={{ pointerEvents: 'stroke' }}
                onMouseEnter={() => onHoverEdge(edge.id)}
                onMouseLeave={() => onHoverEdge(null)}
                onClick={(event) => {
                  event.stopPropagation()
                  onEdgeClick(edge.id)
                }}
              />
              <path
                data-edge-state={state}
                d={edge.path}
                fill="none"
                stroke={strokeFor(state)}
                strokeWidth={state === 'neutral' ? 1.5 : 2}
                strokeDasharray={state === 'running' ? '6 4' : undefined}
                className={cn('pointer-events-none', state === 'running' && 'orca-edge-flow')}
                markerEnd={terminal ? marker : undefined}
              />
            </g>
          )
        })}
        {layout.feedbackBus ? (
          <g data-testid="blueprint-feedback-track">
            {layout.feedbackBus.drops.map((drop) => {
              const triggered = triggeredDropIds.has(drop.fromNodeId)
              const activeNow =
                viewMode === 'run_live' && activeReject?.fromNodeId === drop.fromNodeId
              return (
                <line
                  key={`drop_${drop.fromNodeId}`}
                  x1={drop.x}
                  y1={drop.fromY}
                  x2={drop.x}
                  y2={drop.busY}
                  stroke={triggered ? '#F87171' : 'rgba(255,255,255,0.2)'}
                  strokeWidth={triggered ? 2.2 : 1.4}
                  strokeDasharray="5 4"
                  className={activeNow ? 'orca-feedback-bus-active' : undefined}
                />
              )
            })}
            <line
              data-testid="blueprint-feedback-trunk"
              x1={layout.feedbackBus.minX}
              y1={layout.feedbackBus.busY}
              x2={layout.feedbackBus.maxX}
              y2={layout.feedbackBus.busY}
              stroke={hasTriggeredReject ? '#F87171' : 'rgba(255,255,255,0.22)'}
              strokeWidth={hasTriggeredReject ? 2.2 : 1.5}
              strokeDasharray="6 4"
              className={
                viewMode === 'run_live' && activeReject ? 'orca-feedback-bus-active' : undefined
              }
            />
            {layout.feedbackBus.risers.map((riser) => {
              const triggered = triggeredTargetIds.has(riser.targetNodeId)
              const activeNow =
                viewMode === 'run_live' && activeReject?.toNodeId === riser.targetNodeId
              return (
                <line
                  key={`riser_${riser.targetNodeId}`}
                  x1={riser.x}
                  y1={riser.busY}
                  x2={riser.x}
                  y2={riser.toY + 4}
                  stroke={triggered ? '#F87171' : 'rgba(255,255,255,0.22)'}
                  strokeWidth={triggered ? 2.2 : 1.5}
                  strokeDasharray="5 4"
                  markerEnd={triggered ? 'url(#orca-arrow-red)' : 'url(#orca-arrow-neutral)'}
                  className={activeNow ? 'orca-feedback-bus-active' : undefined}
                />
              )
            })}
          </g>
        ) : null}
      </svg>

      {layout.transitionBadges.map((badge) => {
        const state = edgeState(badge.fromStageIndex)
        const passed = state === 'passed'
        return (
          <div
            key={badge.id}
            data-testid={`blueprint-transition-badge-${badge.fromStageIndex}`}
            data-transition-state={passed ? 'passed' : 'neutral'}
            style={{ left: badge.x, top: badge.y }}
            className={cn(
              'pointer-events-none absolute -translate-x-1/2 -translate-y-1/2',
              'inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-medium',
              passed
                ? 'border-[#10B981]/50 bg-[#0D231B] text-[#34D399]'
                : 'border-[#F59E0B]/40 bg-[#1C160D] text-[#FCD34D]'
            )}
          >
            <span>{badge.label}</span>
          </div>
        )
      })}

      {activeEdge && activeHandoff ? (
        <div
          data-testid={`blueprint-edge-handoff-${activeEdge.fromStageIndex}`}
          style={{ left: activeEdge.midX, top: activeEdge.midY }}
          className="absolute z-20 w-56 -translate-x-1/2 -translate-y-full rounded-xl border border-white/[0.1] bg-[#141416] p-2.5 text-[11px] shadow-xl"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="text-[#A1A1AA]">{activeHandoff.rule}</div>
          {handoffLines.length === 0 ? (
            <div className="mt-1 text-[#71717A]">这条边没有媒体或代码文件</div>
          ) : (
            <ul className="mt-1 flex flex-col gap-0.5">
              {handoffLines.slice(0, 8).map((line) => (
                <li key={line.id} className="truncate text-[#E4E4E7]">
                  {line.label}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {layout.feedbackBus ? (
        <div
          data-testid="blueprint-feedback-bus-label"
          data-feedback-triggered={hasTriggeredReject ? 'true' : 'false'}
          style={{ left: layout.feedbackBus.labelX, top: layout.feedbackBus.busY }}
          className={cn(
            'pointer-events-none absolute -translate-x-1/2 -translate-y-1/2',
            'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-[11px] font-medium',
            hasTriggeredReject
              ? 'border-[#EF4444]/60 bg-[#2A1215] text-[#FCA5A5] shadow-[0_0_14px_rgba(239,68,68,0.22)]'
              : 'border-white/[0.1] bg-[#141416] text-[#A1A1AA]'
          )}
        >
          <RotateCcw size={11} aria-hidden />
          {hasTriggeredReject && latestReject ? (
            <span>
              已驳回 · {latestReject.loopIndex}/{layout.feedbackBus.maxLoops}
            </span>
          ) : (
            <span>{layout.feedbackBus.labelText}</span>
          )}
        </div>
      ) : null}
    </>
  )
}
