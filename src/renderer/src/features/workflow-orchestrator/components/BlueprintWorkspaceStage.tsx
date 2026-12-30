import React, { useEffect, useMemo, useState } from 'react'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { chunksForAttempt } from '../../../../../shared/workflow/blueprint-live-attempt'
import type { WorkflowRunListItem } from '../../../../../shared/workflow/workflow-types'
import { mergeStagesWithEmptySlots } from '../store/orchestrator-blueprint-actions'
import {
  nodeDetailKey,
  useWorkflowOrchestratorStore,
  withInitialAttachmentRefs
} from '../store/orchestrator-store'
import type { DraftAttachment } from '../store/orchestrator-types'
import { mergeAttachments } from '../utils/attachment-picker'
import type { BlueprintCanvasViewMode } from '../utils/blueprint-canvas-layout'
import { DRAFT_BLUEPRINT_ID } from '../utils/blueprint-distill'
import { BlueprintNodeDrawer } from './BlueprintNodeDrawer'
import { BlueprintRunHistoryDrawer } from './BlueprintRunHistoryDrawer'
import { BlueprintStateMachineCanvas } from './BlueprintStateMachineCanvas'
import { BlueprintWorkspaceHeader } from './BlueprintWorkspaceHeader'
import { SessionCommandBar } from './SessionCommandBar'
import { ComposerCapsule } from './ComposerCapsule'
import {
  isLiveSessionRun,
  latestSessionRunId,
  sessionCommandFor,
  sessionFollowUp,
  sessionPhaseFor,
  sessionTurnsFor,
  sessionViewMode
} from '../utils/session-chrome'

const EMPTY_BLUEPRINT_RUNS: WorkflowRunListItem[] = []
const EMPTY_LIVE_LOGS: Record<string, { chunk: string; attemptSeq?: number }[]> = {}

export function BlueprintWorkspaceStage(): React.JSX.Element {
  const groups = useWorkflowOrchestratorStore((s) => s.blueprintGroups)
  const blueprints = useWorkflowOrchestratorStore((s) => s.blueprints)
  const draftBlueprint = useWorkflowOrchestratorStore((s) => s.draftBlueprint)
  const selectedBlueprintId = useWorkflowOrchestratorStore((s) => s.selectedBlueprintId)
  const blueprintWorkspaceBinding = useWorkflowOrchestratorStore((s) => s.blueprintWorkspaceBinding)
  const emptyStagesById = useWorkflowOrchestratorStore((s) => s.blueprintEmptyStagesById)
  const aiPlanning = useWorkflowOrchestratorStore((s) => s.blueprintAiPlanning)
  const aiPreview = useWorkflowOrchestratorStore((s) => s.blueprintAiPreview)
  const autoSaveStatus = useWorkflowOrchestratorStore((s) => s.blueprintAutoSaveStatus)
  const activeRunIdByBp = useWorkflowOrchestratorStore((s) => s.activeBlueprintRunIdByBlueprintId)
  const runsByBp = useWorkflowOrchestratorStore((s) => s.blueprintRunsByBlueprintId)
  const snapshotsByRunId = useWorkflowOrchestratorStore((s) => s.snapshotsByRunId)
  const nodeDetailsByKey = useWorkflowOrchestratorStore((s) => s.nodeDetailsByKey)
  const clis = useWorkflowOrchestratorStore((s) => s.clis)
  const inFlightActions = useWorkflowOrchestratorStore((s) => s.inFlightActions)
  const historyOpen = useWorkflowOrchestratorStore((s) => s.blueprintRunHistoryOpen)
  const selectedNodeId = useWorkflowOrchestratorStore((s) => s.selectedBlueprintNodeId)
  const drawerTab = useWorkflowOrchestratorStore((s) => s.blueprintNodeDrawerTab)

  const setHistoryOpen = useWorkflowOrchestratorStore((s) => s.setBlueprintRunHistoryOpen)
  const setBlueprintWorkspaceBinding = useWorkflowOrchestratorStore(
    (s) => s.setBlueprintWorkspaceBinding
  )
  const selectBlueprintRun = useWorkflowOrchestratorStore((s) => s.selectBlueprintRun)
  const openNodeDrawer = useWorkflowOrchestratorStore((s) => s.openBlueprintNodeDrawer)
  const closeNodeDrawer = useWorkflowOrchestratorStore((s) => s.closeBlueprintNodeDrawer)
  const loadNodeDetail = useWorkflowOrchestratorStore((s) => s.loadNodeDetail)
  const setDrawerTab = useWorkflowOrchestratorStore((s) => s.setBlueprintNodeDrawerTab)
  const renameBlueprint = useWorkflowOrchestratorStore((s) => s.renameBlueprint)
  const moveBlueprintGroup = useWorkflowOrchestratorStore((s) => s.moveBlueprintGroup)
  const addBlueprintNode = useWorkflowOrchestratorStore((s) => s.addBlueprintNode)
  const addBlueprintStage = useWorkflowOrchestratorStore((s) => s.addBlueprintStage)
  const renameBlueprintStage = useWorkflowOrchestratorStore((s) => s.renameBlueprintStage)
  const removeBlueprintNode = useWorkflowOrchestratorStore((s) => s.removeBlueprintNode)
  const removeBlueprintEmptyStage = useWorkflowOrchestratorStore((s) => s.removeBlueprintEmptyStage)
  const draftBlueprintWithAi = useWorkflowOrchestratorStore((s) => s.draftBlueprintWithAi)
  const previewAdjustBlueprintWithAi = useWorkflowOrchestratorStore(
    (s) => s.previewAdjustBlueprintWithAi
  )
  const applyBlueprintAiPreview = useWorkflowOrchestratorStore((s) => s.applyBlueprintAiPreview)
  const clearBlueprintAiPreview = useWorkflowOrchestratorStore((s) => s.clearBlueprintAiPreview)
  const cancelBlueprintAiPlan = useWorkflowOrchestratorStore((s) => s.cancelBlueprintAiPlan)
  const updateBlueprintNode = useWorkflowOrchestratorStore((s) => s.updateBlueprintNode)
  const runBlueprint = useWorkflowOrchestratorStore((s) => s.runBlueprint)
  const cancelRun = useWorkflowOrchestratorStore((s) => s.cancelRun)
  const decideBlueprintGate = useWorkflowOrchestratorStore((s) => s.decideBlueprintGate)
  const deleteRunThread = useWorkflowOrchestratorStore((s) => s.deleteRunThread)
  const startNewBlueprintDraft = useWorkflowOrchestratorStore((s) => s.startNewBlueprintDraft)

  const [taskTextByBp, setTaskTextByBp] = useState<Record<string, string>>({})
  const [extraInputsByBp, setExtraInputsByBp] = useState<Record<string, Record<string, string>>>({})
  const [overlayDismissNonce, setOverlayDismissNonce] = useState(0)

  const dismissOverlays = (): void => {
    setOverlayDismissNonce((nonce) => nonce + 1)
    closeNodeDrawer()
    setHistoryOpen(false)
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing || isImeOwnedKeyboardEvent(event)) {
        return
      }
      if (document.querySelector('[role="dialog"]')) {
        return
      }
      setOverlayDismissNonce((nonce) => nonce + 1)
      closeNodeDrawer()
      setHistoryOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [closeNodeDrawer, setHistoryOpen])
  const [attachmentsByBp, setAttachmentsByBp] = useState<Record<string, DraftAttachment[]>>({})

  const blueprint =
    selectedBlueprintId === DRAFT_BLUEPRINT_ID
      ? draftBlueprint
      : (blueprints.find((b) => b.blueprintId === selectedBlueprintId) ?? null)

  const blueprintId = blueprint?.blueprintId ?? ''
  const isDraft = blueprintId === DRAFT_BLUEPRINT_ID
  const activeRunId =
    blueprint && !isDraft ? (activeRunIdByBp[blueprint.blueprintId] ?? null) : null
  const snapshot = activeRunId ? (snapshotsByRunId[activeRunId]?.snapshot ?? null) : null
  const liveLogsByNode = activeRunId
    ? (snapshotsByRunId[activeRunId]?.liveLogsByNode ?? EMPTY_LIVE_LOGS)
    : EMPTY_LIVE_LOGS
  const blueprintRuns =
    blueprint && !isDraft
      ? (runsByBp[blueprint.blueprintId] ?? EMPTY_BLUEPRINT_RUNS)
      : EMPTY_BLUEPRINT_RUNS

  const liveRunItem = useMemo(
    () => blueprintRuns.find((run) => isLiveSessionRun(run)) ?? null,
    [blueprintRuns]
  )

  const sessionTurns = useMemo(
    () => sessionTurnsFor(snapshot, blueprintRuns),
    [snapshot, blueprintRuns]
  )
  const waitingGateCount = snapshot
    ? snapshot.nodes.filter(
        (node) => node.status === 'WaitingApproval' && node.approvalPhase === null
      ).length
    : 0
  const sessionPhase = snapshot ? sessionPhaseFor(snapshot, waitingGateCount) : null
  const viewMode: BlueprintCanvasViewMode = useMemo(
    () => sessionViewMode(snapshot, sessionTurns),
    [snapshot, sessionTurns]
  )

  const displayBlueprint = useMemo(() => {
    if (!blueprint) {
      return null
    }
    if (viewMode !== 'edit') {
      return blueprint
    }
    const emptySlots = emptyStagesById[blueprint.blueprintId]
    if (!emptySlots || emptySlots.length === 0) {
      return blueprint
    }
    return { ...blueprint, stages: mergeStagesWithEmptySlots(blueprint.stages, emptySlots) }
  }, [blueprint, emptyStagesById, viewMode])

  const watchedNode = snapshot?.nodes.find((node) => node.nodeId === selectedNodeId)
  useEffect(() => {
    if (viewMode === 'edit' || !activeRunId || !selectedNodeId) {
      return
    }
    void loadNodeDetail(activeRunId, selectedNodeId)
  }, [
    viewMode,
    activeRunId,
    selectedNodeId,
    watchedNode?.status,
    watchedNode?.attemptSeq,
    loadNodeDetail
  ])

  const waitingGateNodes = useMemo(() => {
    if (!snapshot || !blueprint) {
      return []
    }
    const bp = snapshot.blueprintState?.blueprint ?? blueprint
    const nodeById = new Map(bp.stages.flatMap((s) => s.nodes.map((n) => [n.nodeId, n])))
    return snapshot.nodes
      .filter((r) => r.status === 'WaitingApproval' && r.approvalPhase === null)
      .map((r) => ({ runtime: r, node: nodeById.get(r.nodeId) }))
      .filter(
        (item): item is { runtime: typeof item.runtime; node: NonNullable<typeof item.node> } =>
          Boolean(item.node)
      )
  }, [snapshot, blueprint])

  if (!blueprint || !displayBlueprint) {
    return (
      <div
        data-testid="blueprint-workspace-empty"
        className="orca-blueprint-dot-grid flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-xs text-[#71717A]"
      >
        <div className="text-sm font-medium text-[#D4D4D8]">请选择或新建一个工作模式</div>
        <div className="max-w-sm">
          选中左侧任意工作模式进入编排画布，或直接新建空白工作模式让 AI 帮你起草
        </div>
        <button
          type="button"
          data-testid="blueprint-empty-create-btn"
          onClick={() => startNewBlueprintDraft()}
          className="mt-1 inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#10B981] px-3.5 text-xs font-semibold text-[#052E20] transition-colors hover:bg-[#34D399]"
        >
          <span>新建工作模式</span>
        </button>
      </div>
    )
  }

  const effectiveBp =
    viewMode !== 'edit' && snapshot?.blueprintState?.blueprint
      ? snapshot.blueprintState.blueprint
      : displayBlueprint

  const findNodeEntry = (bp: typeof effectiveBp) => {
    if (!selectedNodeId) {
      return null
    }
    for (let i = 0; i < bp.stages.length; i += 1) {
      const found = bp.stages[i]!.nodes.find((n) => n.nodeId === selectedNodeId)
      if (found) {
        return { node: found, stageIndex: i, stageId: bp.stages[i]!.stageId }
      }
    }
    return null
  }
  const selectedNodeEntry = findNodeEntry(effectiveBp)
  const catalogNodeEntry = findNodeEntry(blueprint)

  const isEmptyCanvas = blueprint.stages.length === 0
  const totalCatalogNodes = blueprint.stages.reduce((sum, s) => sum + s.nodes.length, 0)
  const submittingRun = Boolean(inFlightActions[`bp_run:${blueprint.blueprintId}`])
  const taskText = taskTextByBp[blueprint.blueprintId] ?? ''
  const attachments = attachmentsByBp[blueprint.blueprintId] ?? []
  const extraInputs = extraInputsByBp[blueprint.blueprintId] ?? {}

  const primaryInputField =
    blueprint.inputs.find((f) => f.key === 'goal') ??
    blueprint.inputs.find((f) => f.kind !== 'directory') ??
    null
  const extraNonDirectoryFields = blueprint.inputs.filter(
    (f) => f.kind !== 'directory' && f.key !== primaryInputField?.key
  )

  const handleDispatchRun = async (): Promise<void> => {
    if (isEmptyCanvas || submittingRun) {
      return
    }
    const trimmed = taskText.trim()
    if (!trimmed && primaryInputField?.required) {
      return
    }
    const nextInputs: Record<string, string> = {}
    const repoPath =
      blueprintWorkspaceBinding.workspacePolicy !== 'none' &&
      blueprintWorkspaceBinding.repoPath.trim()
        ? blueprintWorkspaceBinding.repoPath.trim()
        : null

    for (const field of blueprint.inputs) {
      if (field.kind === 'directory') {
        nextInputs[field.key] = repoPath ?? ''
      } else if (primaryInputField && field.key === primaryInputField.key) {
        nextInputs[field.key] = withInitialAttachmentRefs(trimmed, attachments)
      } else {
        nextInputs[field.key] = extraInputs[field.key] ?? field.defaultValue ?? ''
      }
    }
    const ok = await runBlueprint(blueprint.blueprintId, nextInputs, repoPath)
    if (ok) {
      setTaskTextByBp((prev) => ({ ...prev, [blueprint.blueprintId]: '' }))
      setAttachmentsByBp((prev) => ({ ...prev, [blueprint.blueprintId]: [] }))
    }
  }

  const submitSessionInstruction = (text: string): void => {
    if (!snapshot || !blueprint || !sessionPhase) {
      return
    }
    const followUp = sessionFollowUp({
      snapshot,
      turns: sessionTurns,
      phase: sessionPhase,
      blueprint,
      text,
      gateNodeId: waitingGateNodes[0]?.runtime.nodeId ?? null
    })
    if (followUp.kind === 'gate_reject') {
      void decideBlueprintGate(followUp.runId, followUp.nodeId, 'reject', followUp.comment)
    } else if (followUp.kind === 'run') {
      void runBlueprint(followUp.blueprintId, followUp.inputs, followUp.repoPath, followUp.session)
    }
  }

  const isAiAdjusting = Boolean(
    aiPlanning && aiPlanning.kind === 'adjust' && aiPlanning.blueprintId === blueprint.blueprintId
  )
  const isAiDrafting = Boolean(
    aiPlanning && aiPlanning.kind === 'draft' && aiPlanning.blueprintId === DRAFT_BLUEPRINT_ID
  )
  const activePreview =
    aiPreview && aiPreview.blueprintId === blueprint.blueprintId ? aiPreview : null

  return (
    <section
      data-testid="blueprint-workspace-stage"
      data-view-mode={viewMode}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#0A0A0B]"
    >
      <BlueprintWorkspaceHeader
        blueprint={blueprint}
        groups={groups}
        viewMode={viewMode}
        isDraft={isDraft}
        isEmptyCanvas={isEmptyCanvas}
        autoSaveStatus={autoSaveStatus}
        liveRunItem={liveRunItem}
        snapshot={snapshot}
        isAiAdjusting={isAiAdjusting}
        activePreview={activePreview}
        onRenameBlueprint={(name) => void renameBlueprint(blueprint.blueprintId, name)}
        onMoveGroup={(groupId) => void moveBlueprintGroup(blueprint.blueprintId, groupId)}
        onEnterLiveRun={(runId) => void selectBlueprintRun(blueprint.blueprintId, runId)}
        onBackToEdit={() => {
          closeNodeDrawer()
          setHistoryOpen(false)
          setOverlayDismissNonce((nonce) => nonce + 1)
          void selectBlueprintRun(blueprint.blueprintId, null)
        }}
        onSelectTurn={(runId) => void selectBlueprintRun(blueprint.blueprintId, runId)}
        sessionTurns={sessionTurns}
        sessionPhase={sessionPhase}
        onPreviewAiAdjust={(prompt) =>
          void previewAdjustBlueprintWithAi(blueprint.blueprintId, prompt)
        }
        onCancelAiPlan={() => void cancelBlueprintAiPlan()}
        onDiscardPreview={clearBlueprintAiPreview}
        onApplyPreview={applyBlueprintAiPreview}
        overlayDismissNonce={overlayDismissNonce}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="orca-blueprint-dot-grid relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <BlueprintStateMachineCanvas
            blueprint={displayBlueprint}
            snapshot={viewMode === 'edit' ? null : snapshot}
            viewMode={viewMode}
            clis={clis}
            nodeDetailsByKey={nodeDetailsByKey}
            selectedNodeId={selectedNodeId}
            inFlightActions={inFlightActions}
            aiDraftPlanning={isAiDrafting}
            onDraftWithAi={(instruction) => void draftBlueprintWithAi(instruction)}
            onCancelAiDraft={() => void cancelBlueprintAiPlan()}
            onSelectNode={(nodeId) => openNodeDrawer(nodeId)}
            onAddNode={(stageId) => void addBlueprintNode(blueprint.blueprintId, stageId)}
            onAddStage={(insertIndex) => void addBlueprintStage(blueprint.blueprintId, insertIndex)}
            onRenameStage={(stageId, title) =>
              void renameBlueprintStage(blueprint.blueprintId, stageId, title)
            }
            onDeleteNode={(stageId, nodeId) =>
              void removeBlueprintNode(blueprint.blueprintId, stageId, nodeId)
            }
            onDeleteEmptyStage={(stageId) =>
              removeBlueprintEmptyStage(blueprint.blueprintId, stageId)
            }
            onDecideGate={(nodeId, decision, comment) => {
              if (snapshot) {
                void decideBlueprintGate(snapshot.run.runId, nodeId, decision, comment)
              }
            }}
            onBackgroundClick={dismissOverlays}
            liveLogsByNode={liveLogsByNode}
          />

          {viewMode === 'edit' ? (
            <ComposerCapsule
              mode="dag_workflow"
              submitShortcut="enter"
              testIdPrefix="blueprint-composer"
              disabled={isEmptyCanvas}
              disabledHint="先生成或添加一个节点即可派发任务"
              value={taskText}
              onChange={(val) =>
                setTaskTextByBp((prev) => ({ ...prev, [blueprint.blueprintId]: val }))
              }
              onSubmit={() => void handleDispatchRun()}
              submitting={submittingRun}
              placeholder="输入本次任务需求，按上方流程运行…"
              submitLabel={submittingRun ? '启动中…' : '运行流程'}
              submitKind="start_dag"
              allowEmptySubmit={!primaryInputField?.required}
              workspacePolicy={blueprintWorkspaceBinding.workspacePolicy}
              workspaceLabel={blueprintWorkspaceBinding.workspaceLabel}
              repoPath={blueprintWorkspaceBinding.repoPath}
              onWorkspaceChange={setBlueprintWorkspaceBinding}
              attachments={attachments}
              onAddAttachments={(items) =>
                setAttachmentsByBp((prev) => ({
                  ...prev,
                  [blueprint.blueprintId]: mergeAttachments(
                    prev[blueprint.blueprintId] ?? [],
                    items
                  )
                }))
              }
              onRemoveAttachment={(path) =>
                setAttachmentsByBp((prev) => ({
                  ...prev,
                  [blueprint.blueprintId]: (prev[blueprint.blueprintId] ?? []).filter(
                    (a) => a.sourcePath !== path
                  )
                }))
              }
              extraContentSlot={
                extraNonDirectoryFields.length > 0 && !isEmptyCanvas ? (
                  <div className="flex flex-wrap gap-2">
                    {extraNonDirectoryFields.map((field) => (
                      <label key={field.key} className="flex min-w-[180px] flex-1 flex-col gap-0.5">
                        <span className="text-[10.5px] text-[#71717A]">{field.label}</span>
                        <input
                          type="text"
                          data-testid={`blueprint-extra-input-${field.key}`}
                          value={extraInputs[field.key] ?? field.defaultValue ?? ''}
                          onChange={(e) =>
                            setExtraInputsByBp((prev) => ({
                              ...prev,
                              [blueprint.blueprintId]: {
                                ...prev[blueprint.blueprintId],
                                [field.key]: e.target.value
                              }
                            }))
                          }
                          placeholder={field.placeholder ?? `填写${field.label}…`}
                          className="h-7 rounded-md border border-white/[0.08] bg-[#0B0B0D] px-2 text-xs text-[#F4F4F5] placeholder:text-[#52525B] focus:border-[#10B981]/60 focus:outline-none"
                        />
                      </label>
                    ))}
                  </div>
                ) : undefined
              }
            />
          ) : snapshot && sessionPhase ? (
            <SessionCommandBar
              model={sessionCommandFor({ snapshot, turns: sessionTurns, phase: sessionPhase })}
              busy={submittingRun}
              progress={`执行中 · 阶段 ${Math.min((snapshot.blueprintState?.stageIndex ?? 0) + 1, snapshot.blueprintState?.blueprint.stages.length ?? 1)}`}
              onStop={() => void cancelRun(snapshot.run.runId)}
              onApprove={() => {
                const gate = waitingGateNodes[0]
                if (gate) {
                  void decideBlueprintGate(snapshot.run.runId, gate.runtime.nodeId, 'approve')
                }
              }}
              onReturnLatest={() => {
                const latestId = latestSessionRunId(sessionTurns)
                if (latestId) {
                  void selectBlueprintRun(blueprint.blueprintId, latestId)
                }
              }}
              onSubmit={submitSessionInstruction}
            />
          ) : null}
        </div>

        {selectedNodeEntry ? (
          <BlueprintNodeDrawer
            blueprint={blueprint}
            node={catalogNodeEntry?.node ?? selectedNodeEntry.node}
            stageIndex={catalogNodeEntry?.stageIndex ?? selectedNodeEntry.stageIndex}
            viewMode={viewMode}
            tab={drawerTab}
            onTabChange={setDrawerTab}
            onClose={closeNodeDrawer}
            snapshot={viewMode === 'edit' ? null : snapshot}
            runtime={
              viewMode === 'edit'
                ? undefined
                : snapshot?.nodes.find((n) => n.nodeId === selectedNodeEntry.node.nodeId)
            }
            detail={
              viewMode !== 'edit' && snapshot
                ? nodeDetailsByKey[nodeDetailKey(snapshot.run.runId, selectedNodeEntry.node.nodeId)]
                : undefined
            }
            clis={clis}
            autoSaveStatus={autoSaveStatus}
            canDelete={viewMode === 'edit' && totalCatalogNodes > 1 && Boolean(catalogNodeEntry)}
            onSaveNode={(updatedNode) => updateBlueprintNode(blueprint.blueprintId, updatedNode)}
            onDeleteNode={() => {
              if (catalogNodeEntry) {
                void removeBlueprintNode(
                  blueprint.blueprintId,
                  catalogNodeEntry.stageId,
                  catalogNodeEntry.node.nodeId
                )
              }
            }}
            liveChunks={chunksForAttempt(
              liveLogsByNode[selectedNodeEntry.node.nodeId] ?? [],
              snapshot?.nodes.find((node) => node.nodeId === selectedNodeEntry.node.nodeId)
                ?.attemptSeq ?? 1
            )}
          />
        ) : null}
      </div>

      {historyOpen && !isDraft ? (
        <BlueprintRunHistoryDrawer
          blueprintName={blueprint.name}
          runs={blueprintRuns}
          activeRunId={activeRunId}
          onSelectRun={(runId) => void selectBlueprintRun(blueprint.blueprintId, runId)}
          onDeleteRun={(runId) => void deleteRunThread(runId)}
          onClose={() => setHistoryOpen(false)}
        />
      ) : null}
    </section>
  )
}
