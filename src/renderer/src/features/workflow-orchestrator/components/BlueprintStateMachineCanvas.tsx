import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type {
  CliRadarEntry,
  WorkflowBlueprint,
  WorkflowNodeDetailResult,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { nodeDetailKey } from '../store/orchestrator-store'
import {
  computeBlueprintCanvasLayout,
  scrollCanvasNodeIntoView,
  type BlueprintCanvasViewMode
} from '../utils/blueprint-canvas-layout'
import { chunksForAttempt } from '../../../../../shared/workflow/blueprint-live-attempt'
import { BlueprintEmptyCanvas } from './BlueprintEmptyCanvas'
import { BlueprintNodeCard } from './BlueprintNodeCard'
import { collectTriggeredRejectIds, onBlankCanvasClick } from './blueprint-canvas-dismiss'

type BlueprintStateMachineCanvasProps = {
  blueprint: WorkflowBlueprint
  snapshot: WorkflowRunSnapshot | null
  viewMode: BlueprintCanvasViewMode
  clis?: CliRadarEntry[]
  nodeDetailsByKey: Record<string, WorkflowNodeDetailResult>
  selectedNodeId: string | null
  inFlightActions: Record<string, boolean>
  aiDraftPlanning?: boolean
  onDraftWithAi?: (instruction: string) => void
  onCancelAiDraft?: () => void
  onSelectNode: (nodeId: string) => void
  onAddNode?: (stageId: string) => void
  onAddStage?: (insertIndex?: number) => void
  onRenameStage?: (stageId: string, title: string) => void
  onDeleteNode?: (stageId: string, nodeId: string) => void
  onDeleteEmptyStage?: (stageId: string) => void
  onDecideGate: (nodeId: string, decision: 'approve' | 'reject', comment: string) => void
  onBackgroundClick?: () => void
  liveLogsByNode?: Record<string, { chunk: string; attemptSeq?: number }[]>
}

export function BlueprintStateMachineCanvas({
  blueprint,
  snapshot,
  viewMode,
  clis,
  nodeDetailsByKey,
  selectedNodeId,
  inFlightActions,
  aiDraftPlanning = false,
  onDraftWithAi,
  onCancelAiDraft,
  onSelectNode,
  onAddNode,
  onAddStage,
  onRenameStage,
  onDeleteNode,
  onDeleteEmptyStage,
  onDecideGate,
  onBackgroundClick,
  liveLogsByNode
}: BlueprintStateMachineCanvasProps): React.JSX.Element {
  const [editingStageId, setEditingStageId] = useState<string | null>(null)
  const [stageTitleDraft, setStageTitleDraft] = useState('')
  const canvasScrollRef = useRef<HTMLDivElement | null>(null)

  const isEditMode = viewMode === 'edit'
  const effectiveBlueprint =
    !isEditMode && snapshot?.blueprintState?.blueprint
      ? snapshot.blueprintState.blueprint
      : blueprint

  const runtimeById = useMemo(
    () =>
      !isEditMode && snapshot
        ? new Map(snapshot.nodes.map((n) => [n.nodeId, n]))
        : new Map<string, WorkflowRunSnapshot['nodes'][number]>(),
    [isEditMode, snapshot]
  )

  const activeWaitingGateIds = useMemo(() => {
    const ids = new Set<string>()
    if (viewMode === 'run_live' && snapshot) {
      for (const n of snapshot.nodes) {
        if (n.status === 'WaitingApproval' && n.approvalPhase === null) {
          ids.add(n.nodeId)
        }
      }
    }
    return ids
  }, [viewMode, snapshot])

  const layout = useMemo(
    () => computeBlueprintCanvasLayout(effectiveBlueprint, { viewMode, activeWaitingGateIds }),
    [effectiveBlueprint, viewMode, activeWaitingGateIds]
  )

  useEffect(() => {
    const container = canvasScrollRef.current
    if (!container || !selectedNodeId) {
      return
    }
    const rafId = window.requestAnimationFrame(() =>
      scrollCanvasNodeIntoView(container, layout, selectedNodeId)
    )
    return () => window.cancelAnimationFrame(rafId)
  }, [selectedNodeId, layout])

  if (effectiveBlueprint.stages.length === 0) {
    return (
      <BlueprintEmptyCanvas
        aiDraftPlanning={aiDraftPlanning}
        onDraftWithAi={onDraftWithAi}
        onCancelAiDraft={onCancelAiDraft}
        onAddFirstStage={() => onAddStage?.(0)}
      />
    )
  }

  const bpState = !isEditMode ? (snapshot?.blueprintState ?? null) : null
  const activeReject = bpState?.activeRejectEdge ?? null
  const rejectHistory = bpState?.rejectHistory ?? []
  const activeStageIndex = bpState?.stageIndex ?? -1
  const runCompleted = !isEditMode && snapshot?.run.state === 'Completed'

  const { dropIds: triggeredDropIds, targetIds: triggeredTargetIds } = collectTriggeredRejectIds(
    rejectHistory,
    activeReject,
    !isEditMode
  )
  const latestReject = activeReject ?? rejectHistory.at(-1) ?? null
  const hasTriggeredReject = triggeredDropIds.size > 0
  const totalNodeCount = effectiveBlueprint.stages.reduce((sum, s) => sum + s.nodes.length, 0)

  const isStageTransitionPassed = (fromStageIndex: number): boolean => {
    if (isEditMode || !snapshot) {
      return false
    }
    const stage = layout.stages[fromStageIndex]
    if (!stage || stage.nodeIds.length === 0) {
      return false
    }
    const allFromDone = stage.nodeIds.every((id) => runtimeById.get(id)?.status === 'Done')
    return allFromDone && (runCompleted || activeStageIndex > fromStageIndex)
  }

  const commitStageRename = (stageId: string, originalTitle: string): void => {
    const trimmed = stageTitleDraft.trim()
    setEditingStageId(null)
    if (trimmed && trimmed !== originalTitle) {
      onRenameStage?.(stageId, trimmed)
    }
  }

  return (
    <div
      ref={canvasScrollRef}
      data-testid="blueprint-state-machine-canvas"
      data-view-mode={viewMode}
      className="relative flex min-h-0 flex-1 overflow-auto scrollbar-sleek"
      onClick={(event) => onBlankCanvasClick(event, onBackgroundClick)}
    >
      <div
        className="relative mx-auto my-auto shrink-0"
        style={{ width: layout.width + (selectedNodeId ? 96 : 0), height: layout.height }}
        onClick={(event) => onBlankCanvasClick(event, onBackgroundClick)}
      >
        {/* SVG Layer: forward directional arrows + unified bottom return track */}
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
              { id: 'orca-arrow-red', fill: '#F87171' }
            ].map((m) => (
              <marker
                key={m.id}
                id={m.id}
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto"
              >
                <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill={m.fill} />
              </marker>
            ))}
          </defs>

          {layout.forwardEdges.map((edge) => {
            const passed = isStageTransitionPassed(edge.fromStageIndex)
            const isTerminalTarget = !edge.toNodeId.startsWith('junction_')
            return (
              <path
                key={edge.id}
                data-edge-state={passed ? 'passed' : 'neutral'}
                d={edge.path}
                fill="none"
                stroke={passed ? '#10B981' : 'rgba(255,255,255,0.22)'}
                strokeWidth={passed ? 2 : 1.5}
                markerEnd={
                  isTerminalTarget
                    ? passed
                      ? 'url(#orca-arrow-green)'
                      : 'url(#orca-arrow-neutral)'
                    : undefined
                }
              />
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

        {/* Stage dashed containers */}
        {layout.stages.map((stage) => {
          const isWaitingGateStage =
            !isEditMode &&
            stage.isHumanGateStage &&
            stage.nodeIds.some((id) => runtimeById.get(id)?.status === 'WaitingApproval')
          const isRenamingThisStage = isEditMode && editingStageId === stage.stageId

          return (
            <div
              key={stage.stageId}
              data-testid={`blueprint-stage-box-${stage.stageId}`}
              style={{ left: stage.x, top: stage.y, width: stage.width, height: stage.height }}
              className={cn(
                'absolute flex flex-col justify-between rounded-2xl border border-dashed',
                isWaitingGateStage
                  ? 'border-[#F59E0B]/55 bg-[#F59E0B]/[0.04]'
                  : stage.isHumanGateStage
                    ? 'border-[#F59E0B]/28 bg-[#F59E0B]/[0.015]'
                    : 'border-white/[0.12] bg-white/[0.015]'
              )}
            >
              <div className="flex items-center justify-between gap-2 px-3 pt-2.5">
                {isRenamingThisStage ? (
                  <input
                    type="text"
                    autoFocus
                    data-testid={`blueprint-stage-title-input-${stage.stageId}`}
                    value={stageTitleDraft}
                    onChange={(e) => setStageTitleDraft(e.target.value)}
                    onBlur={() => commitStageRename(stage.stageId, stage.title)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !isImeOwnedKeyboardEvent(e)) {
                        e.preventDefault()
                        commitStageRename(stage.stageId, stage.title)
                      } else if (e.key === 'Escape') {
                        setEditingStageId(null)
                      }
                    }}
                    className="h-6 w-48 rounded-md border border-[#38BDF8]/60 bg-[#0B0B0D] px-2 text-[11px] text-[#F4F4F5] focus:outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    disabled={!isEditMode}
                    data-testid={`blueprint-stage-title-${stage.stageId}`}
                    title={isEditMode ? '点击修改阶段名称' : undefined}
                    onClick={() => {
                      if (!isEditMode) {
                        return
                      }
                      setEditingStageId(stage.stageId)
                      setStageTitleDraft(stage.title)
                    }}
                    className={cn(
                      'inline-flex max-w-[230px] items-center truncate rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors',
                      stage.isHumanGateStage
                        ? 'border-[#F59E0B]/30 bg-[#1C160D] text-[#FCD34D]'
                        : 'border-white/[0.1] bg-[#141416] text-[#A1A1AA]',
                      isEditMode && 'cursor-pointer hover:border-white/[0.22] hover:text-[#F4F4F5]'
                    )}
                  >
                    <span className="truncate">
                      阶段 {stage.stageIndex + 1} · {stage.title}
                    </span>
                  </button>
                )}

                {isEditMode && stage.isEmpty && onDeleteEmptyStage ? (
                  <button
                    type="button"
                    data-testid={`blueprint-stage-delete-empty-${stage.stageId}`}
                    onClick={() => onDeleteEmptyStage(stage.stageId)}
                    className="inline-flex items-center gap-1 rounded-md border border-[#EF4444]/30 bg-[#EF4444]/10 px-2 py-0.5 text-[10.5px] text-[#FCA5A5] hover:bg-[#EF4444]/20"
                  >
                    <Trash2 size={10} aria-hidden />
                    <span>删除空阶段</span>
                  </button>
                ) : null}
              </div>

              {isEditMode && onAddNode ? (
                stage.isEmpty ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 pb-3">
                    <span className="text-[11px] text-[#71717A]">该阶段暂无节点</span>
                    <button
                      type="button"
                      data-testid={`blueprint-stage-add-node-${stage.stageId}`}
                      onClick={() => onAddNode(stage.stageId)}
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-dashed border-white/[0.16] bg-[#141416] px-3 text-[11px] text-[#D4D4D8] transition-colors hover:border-[#10B981]/50 hover:text-[#F4F4F5]"
                    >
                      <Plus size={11} aria-hidden />
                      <span>添加节点</span>
                    </button>
                  </div>
                ) : (
                  <div className="px-4 pb-2.5">
                    <button
                      type="button"
                      data-testid={`blueprint-stage-add-node-${stage.stageId}`}
                      onClick={() => onAddNode(stage.stageId)}
                      className="flex h-7 w-full items-center justify-center gap-1 rounded-lg border border-dashed border-white/[0.12] bg-transparent text-[11px] text-[#8A8A93] transition-colors hover:border-white/[0.26] hover:bg-white/[0.03] hover:text-[#F4F4F5]"
                    >
                      <Plus size={11} aria-hidden />
                      <span>添加节点</span>
                    </button>
                  </div>
                )
              ) : null}
            </div>
          )
        })}

        {/* Transition condition badges (NO green checkmark in edit mode!) */}
        {layout.transitionBadges.map((badge) => {
          const passed = isStageTransitionPassed(badge.fromStageIndex)
          return (
            <div
              key={badge.id}
              data-testid={`blueprint-transition-badge-${badge.fromStageIndex}`}
              data-transition-state={passed ? 'passed' : 'neutral'}
              style={{ left: badge.x, top: badge.y }}
              className={cn(
                'pointer-events-none absolute -translate-x-1/2 -translate-y-1/2',
                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium',
                passed
                  ? 'border-[#10B981]/50 bg-[#0D231B] text-[#34D399]'
                  : 'border-white/[0.1] bg-[#141416] text-[#A1A1AA]'
              )}
            >
              {passed ? <Check size={10} aria-hidden /> : null}
              <span>{passed ? '已放行' : badge.label}</span>
            </div>
          )
        })}

        {/* Unified return label */}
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

        {/* Edit-mode "+ 添加阶段" slots */}
        {isEditMode && onAddStage
          ? layout.addStageSlots.map((slot) =>
              slot.kind === 'between' ? (
                <button
                  key={`add_stage_${slot.insertIndex}`}
                  type="button"
                  data-testid={`blueprint-add-stage-${slot.insertIndex}`}
                  title="在此处插入新阶段"
                  style={{ left: slot.x, top: slot.y }}
                  onClick={() => onAddStage(slot.insertIndex)}
                  className="absolute -translate-x-1/2 -translate-y-1/2 inline-flex h-6 items-center gap-1 rounded-full border border-dashed border-white/[0.14] bg-[#141416] px-2 text-[10.5px] text-[#8A8A93] transition-colors hover:border-[#10B981]/50 hover:text-[#F4F4F5]"
                >
                  <Plus size={10} aria-hidden />
                  <span>阶段</span>
                </button>
              ) : (
                <button
                  key={`add_stage_end_${slot.insertIndex}`}
                  type="button"
                  data-testid="blueprint-add-stage-end"
                  style={{ left: slot.x, top: slot.y }}
                  onClick={() => onAddStage(slot.insertIndex)}
                  className="absolute -translate-y-1/2 inline-flex h-11 items-center gap-1.5 rounded-xl border border-dashed border-white/[0.16] bg-[#141416]/80 px-4 text-xs font-medium text-[#A1A1AA] transition-colors hover:border-[#10B981]/55 hover:bg-[#14231E]/40 hover:text-[#F4F4F5]"
                >
                  <Plus size={13} aria-hidden />
                  <span>添加阶段</span>
                </button>
              )
            )
          : null}

        {/* Node cards overlay */}
        {layout.nodes.map((nodeLayout) => {
          const { node } = nodeLayout
          const detail =
            !isEditMode && snapshot
              ? nodeDetailsByKey[nodeDetailKey(snapshot.run.runId, node.nodeId)]
              : undefined
          const gateBusy =
            !isEditMode &&
            snapshot &&
            Boolean(inFlightActions[`gate:${snapshot.run.runId}:${node.nodeId}`])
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
                viewMode={viewMode}
                clis={clis}
                runtime={runtimeById.get(node.nodeId)}
                detail={detail}
                blueprintState={bpState}
                selected={selectedNodeId === node.nodeId}
                gateBusy={Boolean(gateBusy)}
                canDelete={isEditMode && totalNodeCount > 1}
                onSelect={() => onSelectNode(node.nodeId)}
                onDelete={
                  onDeleteNode ? () => onDeleteNode(nodeLayout.stageId, node.nodeId) : undefined
                }
                onDecideGate={(decision, comment) => onDecideGate(node.nodeId, decision, comment)}
                liveChunks={chunksForAttempt(
                  liveLogsByNode?.[node.nodeId] ?? [],
                  runtimeById.get(node.nodeId)?.attemptSeq ?? 1
                )}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}
