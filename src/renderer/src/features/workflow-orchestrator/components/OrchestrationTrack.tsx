import React, { useMemo, useState } from 'react'
import {
  ChevronUp,
  ClipboardList,
  GripVertical,
  Loader2,
  Lock,
  Plus,
  Settings,
  Sparkles
} from 'lucide-react'
import { cn } from '@/lib/class-names'
import type {
  WorkflowCliId,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { groupRunNodesIntoStages } from '../store/orchestrator-draft-helpers'
import { skillsCwdKey } from '../store/orchestrator-plan-template-actions'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import type { DraftNodeItem, PaneId } from '../store/orchestrator-types'
import { ModelEffortPopover } from './ModelEffortPopover'
import { NodeEditModal } from './NodeEditModal'
import { NodeEntityCard } from './NodeEntityCard'
import { StageConnectorSvg } from './StageConnector'
import { cliDisplayName } from './status-helpers'

type DragPayload =
  | { kind: 'cli'; cliId: WorkflowCliId }
  | { kind: 'node'; stageId: string; localId: string }

const DRAG_MIME = 'application/x-orca-orch-drag'

function parseDragPayload(e: React.DragEvent): DragPayload | null {
  try {
    const raw = e.dataTransfer.getData(DRAG_MIME) || e.dataTransfer.getData('text/plain')
    if (!raw) {
      return null
    }
    const parsed = JSON.parse(raw) as DragPayload
    if (parsed && (parsed.kind === 'cli' || parsed.kind === 'node')) {
      return parsed
    }
  } catch {
    // Ignore non-JSON drops
  }
  return null
}

type OrchestrationTrackProps = {
  paneId: PaneId
  snapshot: WorkflowRunSnapshot | null
  canCollapse?: boolean
  collapseRunId?: string | null
  compactDraft?: boolean
  planning?: boolean
  onRequestAiPlan?: () => void
  onCancelAiPlan?: () => void
  onRecallDraftGoal?: (goal: string) => void
}

export function OrchestrationTrack({
  paneId,
  snapshot,
  canCollapse = false,
  collapseRunId = null,
  compactDraft = false,
  planning = false,
  onRequestAiPlan,
  onCancelAiPlan,
  onRecallDraftGoal
}: OrchestrationTrackProps): React.JSX.Element {
  const draft = useWorkflowOrchestratorStore((s) => s.panes[paneId].draft)
  const clis = useWorkflowOrchestratorStore((s) => s.clis)
  const clisLoading = useWorkflowOrchestratorStore((s) => s.clisLoading)
  const plannerModelEffective = useWorkflowOrchestratorStore((s) => s.plannerModelEffective)
  const plannerModelPref = useWorkflowOrchestratorStore((s) => s.plannerModelPref)
  const skillsByCwdKey = useWorkflowOrchestratorStore((s) => s.skillsByCwdKey)
  const skillsLoading = useWorkflowOrchestratorStore((s) => s.skillsLoading)
  const refreshClis = useWorkflowOrchestratorStore((s) => s.refreshClis)
  const setPlannerModelPref = useWorkflowOrchestratorStore((s) => s.setPlannerModelPref)
  const refreshSkills = useWorkflowOrchestratorStore((s) => s.refreshSkills)
  const inspectorTarget = useWorkflowOrchestratorStore((s) => s.inspectorTarget)
  const insertDraftStageAt = useWorkflowOrchestratorStore((s) => s.insertDraftStageAt)
  const addNodeToDraftStage = useWorkflowOrchestratorStore((s) => s.addNodeToDraftStage)
  const moveDraftNodeToStage = useWorkflowOrchestratorStore((s) => s.moveDraftNodeToStage)
  const splitDraftNodeToStage = useWorkflowOrchestratorStore((s) => s.splitDraftNodeToStage)
  const toggleStageEdgeTransfer = useWorkflowOrchestratorStore((s) => s.toggleStageEdgeTransfer)
  const updateDraftNode = useWorkflowOrchestratorStore((s) => s.updateDraftNode)
  const removeDraftNode = useWorkflowOrchestratorStore((s) => s.removeDraftNode)
  const openInspector = useWorkflowOrchestratorStore((s) => s.openInspector)
  const openBoardDrawer = useWorkflowOrchestratorStore((s) => s.openBoardDrawer)
  const activeRunIdForBoard = snapshot?.run.runId ?? collapseRunId ?? null
  const boardCount = useWorkflowOrchestratorStore((s) =>
    activeRunIdForBoard ? (s.boardByRunId[activeRunIdForBoard]?.entries.length ?? 0) : 0
  )
  const setRunTrackExpanded = useWorkflowOrchestratorStore((s) => s.setRunTrackExpanded)

  const [dragHoverKey, setDragHoverKey] = useState<string | null>(null)
  const [editingRef, setEditingRef] = useState<{ stageId: string; localId: string } | null>(null)

  const cliChips = useMemo(() => {
    const coreIds: WorkflowCliId[] = ['codex', 'kiro', 'agy']
    return coreIds.map((id) => {
      const found = clis.find((c) => c.id === id)
      return {
        id,
        label: cliDisplayName(id),
        online: found?.online ?? id !== 'agy'
      }
    })
  }, [clis])

  const defaultAddCli: WorkflowCliId =
    (clis.find((c) => c.adapterRegistered && c.online)?.id as WorkflowCliId | undefined) ?? 'codex'

  const editingNode: DraftNodeItem | null = editingRef
    ? (draft.stages
        .find((s) => s.stageId === editingRef.stageId)
        ?.nodes.find((n) => n.localId === editingRef.localId) ?? null)
    : null

  const handleDropOnStage = (e: React.DragEvent, targetStageId: string): void => {
    e.preventDefault()
    setDragHoverKey(null)
    const payload = parseDragPayload(e)
    if (!payload) {
      return
    }
    if (payload.kind === 'cli') {
      addNodeToDraftStage(paneId, targetStageId, payload.cliId)
    } else {
      moveDraftNodeToStage(paneId, payload.stageId, payload.localId, targetStageId)
    }
  }

  const handleDropOnSlot = (e: React.DragEvent, slotIdx: number): void => {
    e.preventDefault()
    setDragHoverKey(null)
    const payload = parseDragPayload(e)
    if (!payload) {
      return
    }
    if (payload.kind === 'cli') {
      insertDraftStageAt(paneId, slotIdx, payload.cliId)
    } else {
      splitDraftNodeToStage(paneId, payload.stageId, payload.localId, slotIdx)
    }
  }

  // Live Run View (expanded from ribbon while running/paused)
  if (snapshot) {
    const layers = groupRunNodesIntoStages(snapshot)
    const specById = new Map(snapshot.run.spec.nodes.map((n) => [n.nodeId, n]))
    const runtimeById = new Map(snapshot.nodes.map((n) => [n.nodeId, n]))
    return (
      <div className="shrink-0 border-b border-white/[0.08] bg-[#0A0A0B] px-5 py-3">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs">
            <span className="font-medium text-[#F4F4F5]">执行流程</span>
            <span className="text-[#71717A]">
              {layers.length} 阶段 · {snapshot.nodes.length} 节点
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {boardCount > 0 ? (
              <button
                type="button"
                data-testid="track-board-btn"
                onClick={() => openBoardDrawer(snapshot.run.runId)}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[#A1A1AA] hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
              >
                <ClipboardList size={12} aria-hidden />
                <span>纪要与产物</span>
                <span className="rounded bg-white/[0.08] px-1 font-mono text-[10px] text-[#A1A1AA]">
                  {boardCount}
                </span>
              </button>
            ) : null}
            {canCollapse ? (
              <button
                type="button"
                data-testid="collapse-track-btn"
                onClick={() => setRunTrackExpanded(snapshot.run.runId, false)}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[#A1A1AA] hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
              >
                <span>收起流程</span>
                <ChevronUp size={13} />
              </button>
            ) : null}
          </div>
        </div>
        <div className="flex items-center overflow-x-auto pb-2 scrollbar-sleek">
          <div className="mx-auto flex items-center">
            {layers.map((layerIds, idx) => {
              const nextLayer = layers[idx + 1]
              return (
                <React.Fragment key={layerIds.join('_')}>
                  <div className="flex shrink-0 flex-col gap-3">
                    {layerIds.map((nodeId) => {
                      const spec = specById.get(nodeId)
                      const runtime = runtimeById.get(nodeId)
                      if (!spec || !runtime) {
                        return null
                      }
                      const selected =
                        inspectorTarget?.runId === snapshot.run.runId &&
                        inspectorTarget?.nodeId === nodeId
                      return (
                        <NodeEntityCard
                          key={nodeId}
                          testId={`track-node-${nodeId}`}
                          title={spec.title}
                          cliId={spec.cliId}
                          model={spec.model}
                          promptPreview={spec.prompt}
                          workspacePolicy={spec.workspacePolicy}
                          approvalPolicy={spec.approvalPolicy}
                          pinnedSkillsCount={spec.pinnedSkills?.length ?? 0}
                          usage={runtime.usage}
                          handoffTruncated={Boolean(runtime.handoff?.handoffTruncated)}
                          status={runtime.status}
                          selected={selected}
                          onClick={() => openInspector({ runId: snapshot.run.runId, nodeId })}
                        />
                      )
                    })}
                  </div>
                  {nextLayer ? (
                    <div className="relative flex w-24 shrink-0 items-center justify-center">
                      <StageConnectorSvg
                        leftCount={layerIds.length}
                        rightCount={nextLayer.length}
                      />
                    </div>
                  ) : null}
                </React.Fragment>
              )
            })}
          </div>
        </div>
      </div>
    )
  }

  // Draft Free-DnD View (also used when expanding track on a finished run to tweak next round)
  const totalNodes = draft.stages.reduce((acc, s) => acc + s.nodes.length, 0)
  const projectIsGit = draft.workspacePolicy === 'isolated_worktree'
  const effectivePlanner = plannerModelEffective ?? plannerModelPref
  const plannerCliId = (effectivePlanner?.cliId ?? defaultAddCli) as WorkflowCliId
  const plannerModel = effectivePlanner?.model ?? null
  const plannerEffort = effectivePlanner?.effort ?? null
  const availableSkills = skillsByCwdKey[skillsCwdKey(draft.repoPath || null)] ?? []
  const draftGoalText = draft.draftGoal.trim()

  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden bg-[#0A0A0B]',
        compactDraft ? 'shrink-0 border-b border-white/[0.08]' : 'min-h-0 flex-1'
      )}
    >
      {/* Track Top Bar */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5 text-xs">
          <span className="shrink-0 font-medium text-[#F4F4F5]">
            {compactDraft ? '调整下一轮流程' : '执行流程'}
          </span>
          <span className="shrink-0 text-[#71717A]">
            {draft.stages.length} 阶段 · {totalNodes} 节点
          </span>
          {draftGoalText ? (
            <button
              type="button"
              data-testid="track-draft-goal-pill"
              title={`点击回填目标：${draftGoalText}`}
              onClick={() => onRecallDraftGoal?.(draftGoalText)}
              className="max-w-[260px] truncate text-left text-[11.5px] text-[#71717A] transition-colors hover:text-[#D4D4D8]"
            >
              · {draftGoalText}
            </button>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {onRequestAiPlan && totalNodes > 0 ? (
            <>
              {planning ? (
                <button
                  type="button"
                  data-testid="track-ai-plan-cancel-btn"
                  onClick={onCancelAiPlan}
                  className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#1C1C1F] px-2.5 text-xs text-[#D4D4D8] transition-colors hover:bg-[#232327] hover:text-[#F4F4F5]"
                >
                  <Loader2 size={11} className="animate-spin text-[#A1A1AA]" aria-hidden />
                  <span>取消生成</span>
                </button>
              ) : (
                <div
                  data-testid="track-ai-replan-group"
                  className="inline-flex h-7 items-center rounded-lg border border-white/[0.08] bg-[#141416]"
                >
                  <button
                    type="button"
                    data-testid="track-ai-plan-btn"
                    onClick={onRequestAiPlan}
                    className="inline-flex h-full items-center gap-1 rounded-l-lg px-2.5 text-xs text-[#D4D4D8] transition-colors hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
                  >
                    <Sparkles size={11} aria-hidden />
                    <span>AI 重排</span>
                  </button>
                  <span className="h-3.5 w-px bg-white/[0.1]" aria-hidden />
                  <ModelEffortPopover
                    placement="down"
                    align="right"
                    onlineOnly
                    compactModel
                    headerHint="用于 AI 生成 / 重排轨道（不影响已有节点）"
                    triggerTestId="track-planner-model-trigger"
                    triggerClassName="h-full rounded-none rounded-r-lg border-0 bg-transparent px-2 text-[#A1A1AA] hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
                    clis={clis}
                    clisLoading={clisLoading}
                    onRefreshClis={() => void refreshClis(true)}
                    cliId={plannerCliId}
                    model={plannerModel}
                    effort={plannerEffort}
                    onChange={(next) => void setPlannerModelPref(next)}
                  />
                </div>
              )}
              <span className="mx-1 h-4 w-px bg-white/[0.1]" aria-hidden />
            </>
          ) : null}

          {cliChips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              draggable
              data-testid={`cli-chip-${chip.id}`}
              onClick={() => insertDraftStageAt(paneId, draft.stages.length, chip.id)}
              onDragStart={(e) => {
                const json = JSON.stringify({ kind: 'cli', cliId: chip.id } satisfies DragPayload)
                e.dataTransfer.setData(DRAG_MIME, json)
                e.dataTransfer.setData('text/plain', json)
                e.dataTransfer.effectAllowed = 'copy'
              }}
              className="inline-flex cursor-grab items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#141416] px-2.5 py-1 text-xs text-[#D4D4D8] transition-colors hover:border-white/[0.16] hover:bg-[#1C1C1F] active:cursor-grabbing"
            >
              <GripVertical size={11} className="text-[#52525B]" aria-hidden />
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  chip.online ? 'bg-[#D4D4D8]' : 'border border-[#71717A] bg-transparent'
                )}
              />
              <span>{chip.label}</span>
            </button>
          ))}

          <button
            type="button"
            draggable
            data-testid="cli-chip-shell"
            onClick={() => insertDraftStageAt(paneId, draft.stages.length, 'shell')}
            onDragStart={(e) => {
              const json = JSON.stringify({ kind: 'cli', cliId: 'shell' } satisfies DragPayload)
              e.dataTransfer.setData(DRAG_MIME, json)
              e.dataTransfer.setData('text/plain', json)
              e.dataTransfer.effectAllowed = 'copy'
            }}
            className="inline-flex cursor-grab items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#141416] px-2.5 py-1 text-xs text-[#D4D4D8] transition-colors hover:border-white/[0.16] hover:bg-[#1C1C1F] active:cursor-grabbing"
          >
            <GripVertical size={11} className="text-[#52525B]" aria-hidden />
            <Settings size={11} className="text-[#A1A1AA]" aria-hidden />
            <span>命令</span>
          </button>

          {canCollapse && collapseRunId ? (
            <>
              {boardCount > 0 ? (
                <button
                  type="button"
                  data-testid="track-board-btn"
                  onClick={() => openBoardDrawer(collapseRunId)}
                  className="ml-1 inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[#A1A1AA] hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
                >
                  <ClipboardList size={12} aria-hidden />
                  <span>纪要与产物</span>
                  <span className="rounded bg-white/[0.08] px-1 font-mono text-[10px] text-[#A1A1AA]">
                    {boardCount}
                  </span>
                </button>
              ) : null}
              <button
                type="button"
                data-testid="collapse-track-btn"
                onClick={() => setRunTrackExpanded(collapseRunId, false)}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[#A1A1AA] hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
              >
                <span>收起流程</span>
                <ChevronUp size={13} />
              </button>
            </>
          ) : null}
        </div>
      </div>

      {/* Fenceless Free-DnD Canvas with SVG Fork/Merge Connectors */}
      <div
        className={cn(
          'flex items-center overflow-x-auto px-6 scrollbar-sleek',
          compactDraft ? 'py-7' : 'min-h-0 flex-1 py-8'
        )}
      >
        <div className="mx-auto flex items-center">
          {/* Leading Drop Slot 0 */}
          <div
            data-testid="stage-slot-0"
            onDragOver={(e) => {
              e.preventDefault()
              setDragHoverKey('slot:0')
            }}
            onDragLeave={() => setDragHoverKey(null)}
            onDrop={(e) => handleDropOnSlot(e, 0)}
            className={cn(
              'group/slot flex h-28 items-center justify-center transition-all',
              dragHoverKey === 'slot:0'
                ? 'mx-1 w-16 rounded-xl border border-dashed border-white/30 bg-white/[0.04]'
                : 'w-8'
            )}
          >
            <button
              type="button"
              onClick={() => insertDraftStageAt(paneId, 0, defaultAddCli)}
              className="flex h-6 w-6 items-center justify-center rounded-full border border-white/[0.12] bg-[#141416] text-[#A1A1AA] opacity-0 transition-opacity hover:border-white/25 hover:text-[#F4F4F5] group-hover/slot:opacity-100"
              aria-label="在最前插入阶段"
            >
              <Plus size={12} />
            </button>
          </div>

          {draft.stages.map((stage, sIdx) => {
            const stageKey = `stage:${stage.stageId}`
            const nextStage = draft.stages[sIdx + 1]
            const nextSlotIdx = sIdx + 1
            const nextSlotKey = `slot:${nextSlotIdx}`
            const isFanInNext = stage.nodes.length > 1

            return (
              <React.Fragment key={stage.stageId}>
                {/* Floating Column: Cards centered vertically; + parallel button anchored below stack */}
                <div
                  data-testid={`draft-stage-${sIdx}`}
                  onDragOver={(e) => {
                    e.preventDefault()
                    setDragHoverKey(stageKey)
                  }}
                  onDragLeave={() => setDragHoverKey(null)}
                  onDrop={(e) => handleDropOnStage(e, stage.stageId)}
                  className={cn(
                    'group/col relative flex flex-col items-center gap-3 rounded-2xl p-1 transition-all',
                    dragHoverKey === stageKey && 'bg-white/[0.04] ring-1 ring-white/20'
                  )}
                >
                  {stage.nodes.map((node) => {
                    const effectivePolicy =
                      node.cliId === 'shell'
                        ? draft.workspacePolicy === 'readonly_base'
                          ? 'isolated_worktree'
                          : draft.workspacePolicy
                        : projectIsGit && node.workspacePolicy === 'readonly_base'
                          ? 'readonly_base'
                          : draft.workspacePolicy
                    return (
                      <NodeEntityCard
                        key={node.localId}
                        testId={`draft-node-${node.localId}`}
                        title={node.title}
                        cliId={node.cliId}
                        model={node.model}
                        promptPreview={node.prompt}
                        workspacePolicy={effectivePolicy}
                        approvalPolicy={node.approvalPolicy}
                        pinnedSkillsCount={node.pinnedSkills?.length ?? 0}
                        draggable
                        onClick={() =>
                          setEditingRef({ stageId: stage.stageId, localId: node.localId })
                        }
                        onDragStart={(e) => {
                          const json = JSON.stringify({
                            kind: 'node',
                            stageId: stage.stageId,
                            localId: node.localId
                          } satisfies DragPayload)
                          e.dataTransfer.setData(DRAG_MIME, json)
                          e.dataTransfer.setData('text/plain', json)
                          e.dataTransfer.effectAllowed = 'move'
                        }}
                        onDragEnd={() => setDragHoverKey(null)}
                      />
                    )
                  })}

                  <button
                    type="button"
                    data-testid={`add-parallel-stage-${sIdx}`}
                    onClick={() => addNodeToDraftStage(paneId, stage.stageId, defaultAddCli)}
                    className="absolute -bottom-8 left-1/2 flex h-6 w-6 -translate-x-1/2 items-center justify-center rounded-full border border-white/[0.12] bg-[#141416] text-[#A1A1AA] opacity-40 transition-all hover:border-white/25 hover:text-[#F4F4F5] group-hover/col:opacity-100"
                    aria-label="添加并行节点"
                  >
                    <Plus size={12} />
                  </button>
                </div>

                {/* SVG Fork/Merge Connector & Inter-Stage Slot */}
                {nextStage ? (
                  <div
                    data-testid={`stage-slot-${nextSlotIdx}`}
                    onDragOver={(e) => {
                      e.preventDefault()
                      setDragHoverKey(nextSlotKey)
                    }}
                    onDragLeave={() => setDragHoverKey(null)}
                    onDrop={(e) => handleDropOnSlot(e, nextSlotIdx)}
                    className={cn(
                      'group/slot relative flex shrink-0 items-center justify-center transition-all',
                      dragHoverKey === nextSlotKey
                        ? 'mx-1 w-28 rounded-xl border border-dashed border-white/30 bg-white/[0.04]'
                        : 'w-24'
                    )}
                  >
                    <StageConnectorSvg
                      leftCount={stage.nodes.length}
                      rightCount={nextStage.nodes.length}
                    />
                    <div className="absolute inset-0 flex flex-col items-center justify-center">
                      {isFanInNext ? (
                        <span
                          data-testid={`edge-pill-locked-${nextSlotIdx}`}
                          className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#141416] px-2 py-0.5 text-[10.5px] text-[#A1A1AA]"
                        >
                          <Lock size={9} className="text-[#71717A]" aria-hidden />
                          <span>汇总审阅</span>
                        </span>
                      ) : !projectIsGit ? (
                        <span
                          data-testid={`edge-pill-readonly-${nextSlotIdx}`}
                          className="rounded-md border border-white/[0.08] bg-[#141416] px-2 py-0.5 text-[10.5px] text-[#71717A]"
                        >
                          传上文输出
                        </span>
                      ) : (
                        <button
                          type="button"
                          data-testid={`edge-pill-toggle-${nextSlotIdx}`}
                          onClick={() => toggleStageEdgeTransfer(paneId, nextStage.stageId)}
                          className="rounded-md border border-white/[0.1] bg-[#141416] px-2 py-0.5 text-[10.5px] text-[#D4D4D8] transition-colors hover:border-white/25 hover:bg-[#1C1C1F]"
                        >
                          {nextStage.edgeTransferMode === 'inherit_patch'
                            ? '继承补丁'
                            : '传摘要与 Diff'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => insertDraftStageAt(paneId, nextSlotIdx, defaultAddCli)}
                        className="mt-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-white/[0.12] bg-[#141416] text-[#A1A1AA] opacity-0 transition-opacity hover:border-white/25 hover:text-[#F4F4F5] group-hover/slot:opacity-100"
                        aria-label="插入新阶段"
                      >
                        <Plus size={11} />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div
                    data-testid={`stage-slot-${nextSlotIdx}`}
                    onDragOver={(e) => {
                      e.preventDefault()
                      setDragHoverKey(nextSlotKey)
                    }}
                    onDragLeave={() => setDragHoverKey(null)}
                    onDrop={(e) => handleDropOnSlot(e, nextSlotIdx)}
                    className={cn(
                      'group/slot flex h-28 items-center justify-center transition-all',
                      dragHoverKey === nextSlotKey
                        ? 'mx-1 w-16 rounded-xl border border-dashed border-white/30 bg-white/[0.04]'
                        : 'w-10'
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => insertDraftStageAt(paneId, nextSlotIdx, defaultAddCli)}
                      className="flex h-6 w-6 items-center justify-center rounded-full border border-white/[0.12] bg-[#141416] text-[#A1A1AA] opacity-40 transition-all hover:border-white/25 hover:text-[#F4F4F5] group-hover/slot:opacity-100"
                      aria-label="追加新阶段"
                    >
                      <Plus size={12} />
                    </button>
                  </div>
                )}
              </React.Fragment>
            )
          })}
        </div>
      </div>

      <NodeEditModal
        node={editingNode}
        clis={clis}
        projectIsGit={projectIsGit}
        sessionWorkspacePolicy={draft.workspacePolicy}
        availableSkills={availableSkills}
        skillsLoading={skillsLoading}
        onLoadSkills={() => void refreshSkills(draft.repoPath || null, false)}
        onClose={() => setEditingRef(null)}
        onSave={(patch) => {
          if (editingRef) {
            updateDraftNode(paneId, editingRef.stageId, editingRef.localId, patch)
          }
        }}
        onDelete={() => {
          if (editingRef) {
            removeDraftNode(paneId, editingRef.stageId, editingRef.localId)
          }
        }}
      />
    </div>
  )
}
