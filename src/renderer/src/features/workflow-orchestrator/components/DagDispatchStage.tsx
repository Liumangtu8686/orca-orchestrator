import React, { useMemo, useState } from 'react'
import type {
  OrchestrationMode,
  WorkflowCliId,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { areDraftNodesReady, groupRunNodesIntoStages } from '../store/orchestrator-draft-helpers'
import { nodeDetailKey, useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import type { DraftAttachment, PaneId } from '../store/orchestrator-types'
import { mergeAttachments } from '../utils/attachment-picker'
import { AutonomousDraftStage, OrchestrationModeToggle } from './AutonomousDraftStage'
import { AutonomousTimelineStage } from './AutonomousTimelineStage'
import { ComposerCapsule } from './ComposerCapsule'
import { DagRoundSection } from './DagRoundSection'
import { ModelEffortPopover } from './ModelEffortPopover'
import { OrchestrationTrack } from './OrchestrationTrack'
import { RunningProgressRibbon } from './RunningProgressRibbon'
import { TemplateSwitcherPopover } from './TemplateSwitcherPopover'
import { cliDisplayName } from './status-helpers'

type DagDispatchStageProps = {
  paneId: PaneId
  snapshot: WorkflowRunSnapshot | null
}

export function DagDispatchStage({ paneId, snapshot }: DagDispatchStageProps): React.JSX.Element {
  const pane = useWorkflowOrchestratorStore((s) => s.panes[paneId])
  const snapshotsByRunId = useWorkflowOrchestratorStore((s) => s.snapshotsByRunId)
  const templates = useWorkflowOrchestratorStore((s) => s.templates)
  const clis = useWorkflowOrchestratorStore((s) => s.clis)
  const clisLoading = useWorkflowOrchestratorStore((s) => s.clisLoading)
  const plannerModelEffective = useWorkflowOrchestratorStore((s) => s.plannerModelEffective)
  const plannerModelPref = useWorkflowOrchestratorStore((s) => s.plannerModelPref)
  const refreshClis = useWorkflowOrchestratorStore((s) => s.refreshClis)
  const setPlannerModelPref = useWorkflowOrchestratorStore((s) => s.setPlannerModelPref)
  const planning = useWorkflowOrchestratorStore((s) => Boolean(s.planningByPaneId[paneId]))
  const updatePaneDraft = useWorkflowOrchestratorStore((s) => s.updatePaneDraft)
  const clearDraftTrack = useWorkflowOrchestratorStore((s) => s.clearDraftTrack)
  const refreshTemplates = useWorkflowOrchestratorStore((s) => s.refreshTemplates)
  const applyTemplateToPane = useWorkflowOrchestratorStore((s) => s.applyTemplateToPane)
  const saveCurrentTrackAsTemplate = useWorkflowOrchestratorStore(
    (s) => s.saveCurrentTrackAsTemplate
  )
  const deleteTemplate = useWorkflowOrchestratorStore((s) => s.deleteTemplate)
  const generatePlanInPane = useWorkflowOrchestratorStore((s) => s.generatePlanInPane)
  const cancelPlanInPane = useWorkflowOrchestratorStore((s) => s.cancelPlanInPane)
  const launchDagWorkflow = useWorkflowOrchestratorStore((s) => s.launchDagWorkflow)
  const launchNextDagRound = useWorkflowOrchestratorStore((s) => s.launchNextDagRound)
  const launchAutonomousWorkflow = useWorkflowOrchestratorStore((s) => s.launchAutonomousWorkflow)
  const approveNode = useWorkflowOrchestratorStore((s) => s.approveNode)
  const retryNode = useWorkflowOrchestratorStore((s) => s.retryNode)
  const pauseNode = useWorkflowOrchestratorStore((s) => s.pauseNode)
  const resumeNode = useWorkflowOrchestratorStore((s) => s.resumeNode)
  const loadRunSnapshot = useWorkflowOrchestratorStore((s) => s.loadRunSnapshot)
  const openInspector = useWorkflowOrchestratorStore((s) => s.openInspector)
  const openApplyModal = useWorkflowOrchestratorStore((s) => s.openApplyModal)
  const inFlightActions = useWorkflowOrchestratorStore((s) => s.inFlightActions)
  const inFlight = Boolean(
    inFlightActions[`launch_dag:${paneId}`] || inFlightActions[`launch_auto:${paneId}`]
  )
  const orchestrationMode: OrchestrationMode = pane.draft.orchestrationMode ?? 'autonomous'
  const trackExpanded = useWorkflowOrchestratorStore((s) =>
    snapshot ? Boolean(s.trackExpandedByRunId[snapshot.run.runId]) : true
  )
  const nodeDetailsByKey = useWorkflowOrchestratorStore((s) => s.nodeDetailsByKey)

  const dagScopeKey = snapshot
    ? `thread:${snapshot.run.threadId || snapshot.run.runId}`
    : `draft:${paneId}`
  const [dispatchByScope, setDispatchByScope] = useState<Record<string, string>>({})
  const [attachmentsByScope, setAttachmentsByScope] = useState<Record<string, DraftAttachment[]>>(
    {}
  )
  const dispatchText = dispatchByScope[dagScopeKey] ?? ''
  const attachments = attachmentsByScope[dagScopeKey] ?? []
  const setDispatchText = (val: string): void => {
    setDispatchByScope((prev) => ({ ...prev, [dagScopeKey]: val }))
  }
  const setScopedAttachments = (
    scopeKey: string,
    updater: (prev: DraftAttachment[]) => DraftAttachment[]
  ): void => {
    setAttachmentsByScope((prev) => ({ ...prev, [scopeKey]: updater(prev[scopeKey] ?? []) }))
  }

  const totalDraftNodes = pane.draft.stages.reduce((acc, s) => acc + s.nodes.length, 0)
  const draftSummaryText = `${pane.draft.stages.length} 阶段 · ${totalDraftNodes} 节点`
  const hasDraftGoal = pane.draft.draftGoal.trim().length > 0
  const canLaunchWithEmptyInput =
    totalDraftNodes > 0 && (hasDraftGoal || areDraftNodesReady(pane.draft.stages))

  const fallbackOnlineCli =
    (clis.find((c) => c.adapterRegistered && c.online && c.id !== 'shell')?.id as
      | WorkflowCliId
      | undefined) ?? 'codex'
  const effectivePlanner = plannerModelEffective ?? plannerModelPref
  const plannerCliId = (effectivePlanner?.cliId ?? fallbackOnlineCli) as WorkflowCliId
  const plannerModel = effectivePlanner?.model ?? null
  const plannerEffort = effectivePlanner?.effort ?? null
  const plannerBadgeText = `${cliDisplayName(plannerCliId)}${plannerModel ? ` · ${plannerModel}` : ''}`

  const emptyTrackPlannerSlot = (
    <ModelEffortPopover
      placement="up"
      align="right"
      onlineOnly
      prefixLabel="规划"
      headerHint="用于 AI 生成 / 重排轨道（不影响已有节点）"
      triggerTestId={`composer-planner-model-trigger-${paneId}`}
      triggerClassName="h-8 border-white/[0.08] bg-transparent text-[#A1A1AA] hover:bg-[#1C1C1F]"
      clis={clis}
      clisLoading={clisLoading}
      onRefreshClis={() => void refreshClis(true)}
      cliId={plannerCliId}
      model={plannerModel}
      effort={plannerEffort}
      onChange={(next) => void setPlannerModelPref(next)}
    />
  )

  const threadBundles = useMemo(() => {
    if (!snapshot) {
      return []
    }
    const threadId = snapshot.run.threadId || snapshot.run.runId
    const matching = Object.values(snapshotsByRunId).filter(
      (b) => (b.snapshot.run.threadId || b.snapshot.run.runId) === threadId
    )
    if (!matching.some((b) => b.snapshot.run.runId === snapshot.run.runId)) {
      matching.push({ snapshot, lastSeq: snapshot.latestSeq, liveLogsByNode: {}, activities: [] })
    }
    return matching.sort((a, b) =>
      a.snapshot.run.roundIndex !== b.snapshot.run.roundIndex
        ? a.snapshot.run.roundIndex - b.snapshot.run.roundIndex
        : a.snapshot.run.createdAt.localeCompare(b.snapshot.run.createdAt)
    )
  }, [snapshot, snapshotsByRunId])

  const previousRoundSummary = useMemo(() => {
    if (!snapshot) {
      return null
    }
    const parts: string[] = []
    for (const node of [...snapshot.run.spec.nodes].reverse()) {
      const detail = nodeDetailsByKey[nodeDetailKey(snapshot.run.runId, node.nodeId)]
      const text = detail?.manifest?.summary?.trim()
      if (text) {
        parts.push(`${node.title}: ${text}`)
        break
      }
    }
    return parts.join('\n') || null
  }, [snapshot, nodeDetailsByKey])

  const handleRequestAiPlan = async (): Promise<void> => {
    const targetScopeKey = dagScopeKey
    const submittedText = dispatchText
    const ok = await generatePlanInPane(paneId, submittedText, {
      previousRoundSummary,
      expandRunId: snapshot?.run.runId ?? null
    })
    if (ok) {
      setDispatchByScope((prev) =>
        (prev[targetScopeKey] ?? '') === submittedText ? { ...prev, [targetScopeKey]: '' } : prev
      )
    }
  }

  const handleLaunch = async (): Promise<void> => {
    const submittedText = dispatchText
    const trimmed = submittedText.trim()
    if (inFlight || planning) {
      return
    }
    if (totalDraftNodes === 0) {
      if (trimmed || hasDraftGoal) {
        await handleRequestAiPlan()
      }
      return
    }
    if (!trimmed && !canLaunchWithEmptyInput) {
      return
    }
    const targetScopeKey = dagScopeKey
    const currentAttachments = attachments
    const submittedPaths = new Set(currentAttachments.map((a) => a.sourcePath))
    const ok = await launchDagWorkflow(paneId, trimmed, currentAttachments)
    if (ok) {
      setDispatchByScope((prev) =>
        (prev[targetScopeKey] ?? '') === submittedText ? { ...prev, [targetScopeKey]: '' } : prev
      )
      setAttachmentsByScope((prev) => ({
        ...prev,
        [targetScopeKey]: (prev[targetScopeKey] ?? []).filter(
          (item) => !submittedPaths.has(item.sourcePath)
        )
      }))
    }
  }

  const handleLaunchNextRound = async (): Promise<void> => {
    const submittedText = dispatchText
    const trimmed = submittedText.trim()
    if (!snapshot || inFlight || planning) {
      return
    }
    if (totalDraftNodes === 0) {
      if (trimmed || hasDraftGoal) {
        await handleRequestAiPlan()
      }
      return
    }
    if (!trimmed && !canLaunchWithEmptyInput) {
      return
    }
    const targetScopeKey = dagScopeKey
    const currentAttachments = attachments
    const submittedPaths = new Set(currentAttachments.map((a) => a.sourcePath))
    const ok = await launchNextDagRound(paneId, snapshot.run.runId, trimmed, currentAttachments)
    if (ok) {
      setDispatchByScope((prev) =>
        (prev[targetScopeKey] ?? '') === submittedText ? { ...prev, [targetScopeKey]: '' } : prev
      )
      setAttachmentsByScope((prev) => ({
        ...prev,
        [targetScopeKey]: (prev[targetScopeKey] ?? []).filter(
          (item) => !submittedPaths.has(item.sourcePath)
        )
      }))
    }
  }

  const templatePopoverSlot = (
    <TemplateSwitcherPopover
      summaryText={draftSummaryText}
      templates={templates}
      canSaveCurrent={totalDraftNodes > 0}
      planning={planning}
      plannerModelBadge={plannerBadgeText}
      onOpen={() => void refreshTemplates()}
      onSelectTemplate={(tpl) => applyTemplateToPane(paneId, tpl)}
      onSaveCurrentTemplate={(name) => saveCurrentTrackAsTemplate(paneId, name)}
      onDeleteTemplate={(id) => deleteTemplate(id)}
      onRequestAiPlan={() => void handleRequestAiPlan()}
      onCancelAiPlan={() => void cancelPlanInPane(paneId)}
      onClearTrack={() => clearDraftTrack(paneId)}
    />
  )

  const handleLaunchAutonomous = async (): Promise<void> => {
    const submittedText = dispatchText
    const trimmed = submittedText.trim()
    if (!trimmed || inFlight) {
      return
    }
    const targetScopeKey = dagScopeKey
    const currentAttachments = attachments
    const submittedPaths = new Set(currentAttachments.map((a) => a.sourcePath))
    const ok = await launchAutonomousWorkflow(paneId, trimmed, currentAttachments)
    if (ok) {
      setDispatchByScope((prev) =>
        (prev[targetScopeKey] ?? '') === submittedText ? { ...prev, [targetScopeKey]: '' } : prev
      )
      setAttachmentsByScope((prev) => ({
        ...prev,
        [targetScopeKey]: (prev[targetScopeKey] ?? []).filter(
          (item) => !submittedPaths.has(item.sourcePath)
        )
      }))
    }
  }

  const modeToggleSlot = (
    <OrchestrationModeToggle
      paneId={paneId}
      mode={orchestrationMode}
      onChange={(next) => updatePaneDraft(paneId, { orchestrationMode: next })}
    />
  )

  if (!snapshot) {
    if (orchestrationMode === 'autonomous') {
      return (
        <AutonomousDraftStage
          paneId={paneId}
          value={dispatchText}
          onChange={setDispatchText}
          onSubmit={() => void handleLaunchAutonomous()}
          submitting={inFlight}
          modeToggleSlot={modeToggleSlot}
          clis={clis}
          clisLoading={clisLoading}
          onRefreshClis={() => void refreshClis(true)}
          coordinatorCliId={plannerCliId}
          coordinatorModel={plannerModel}
          coordinatorEffort={plannerEffort}
          onCoordinatorChange={(next) => void setPlannerModelPref(next)}
          workspacePolicy={pane.draft.workspacePolicy}
          workspaceLabel={pane.draft.workspaceLabel}
          repoPath={pane.draft.repoPath}
          onWorkspaceChange={(binding) => updatePaneDraft(paneId, binding)}
          attachments={attachments}
          onAddAttachments={(items) =>
            setScopedAttachments(dagScopeKey, (prev) => mergeAttachments(prev, items))
          }
          onRemoveAttachment={(path) =>
            setScopedAttachments(dagScopeKey, (prev) =>
              prev.filter((item) => item.sourcePath !== path)
            )
          }
        />
      )
    }

    const emptyDraft = totalDraftNodes === 0
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0A0A0B]">
        <OrchestrationTrack
          paneId={paneId}
          snapshot={null}
          planning={planning}
          onRequestAiPlan={() => void handleRequestAiPlan()}
          onCancelAiPlan={() => void cancelPlanInPane(paneId)}
          onRecallDraftGoal={(goal) => setDispatchText(goal)}
        />
        <ComposerCapsule
          mode="dag_workflow"
          testIdPrefix={`dag-dispatch-${paneId}`}
          value={dispatchText}
          onChange={setDispatchText}
          onSubmit={() => void handleLaunch()}
          submitting={inFlight}
          planning={planning}
          allowEmptySubmit={!emptyDraft && canLaunchWithEmptyInput}
          headerRightSlot={modeToggleSlot}
          plannerModelSlot={emptyDraft ? emptyTrackPlannerSlot : undefined}
          onCancelPlan={() => void cancelPlanInPane(paneId)}
          placeholder={
            emptyDraft
              ? '描述任务需求，AI 将先为你生成可编辑的编排草案…'
              : hasDraftGoal
                ? '可直接点「启动编排」，或输入修改意见再次「AI 重排」…'
                : '描述本次编排任务目标…'
          }
          submitLabel={emptyDraft ? '生成编排' : '启动编排'}
          submitKind={emptyDraft ? 'plan_dag' : 'start_dag'}
          workspacePolicy={pane.draft.workspacePolicy}
          workspaceLabel={pane.draft.workspaceLabel}
          repoPath={pane.draft.repoPath}
          onWorkspaceChange={(binding) => updatePaneDraft(paneId, binding)}
          dagSummarySlot={templatePopoverSlot}
          attachments={attachments}
          onAddAttachments={(items) =>
            setScopedAttachments(dagScopeKey, (prev) => mergeAttachments(prev, items))
          }
          onRemoveAttachment={(path) =>
            setScopedAttachments(dagScopeKey, (prev) =>
              prev.filter((item) => item.sourcePath !== path)
            )
          }
        />
      </div>
    )
  }

  if ((snapshot.run.spec.orchestrationMode ?? 'plan') === 'autonomous') {
    return <AutonomousTimelineStage paneId={paneId} snapshot={snapshot} />
  }

  const latestLayers = groupRunNodesIntoStages(snapshot)
  const runtimeById = new Map(snapshot.nodes.map((n) => [n.nodeId, n]))
  const pausedNodes = snapshot.nodes.filter((n) => n.status === 'Paused')
  const activeStageIdx = Math.max(
    0,
    latestLayers.findIndex((ids) =>
      ids.some((id) => {
        const st = runtimeById.get(id)?.status
        return st === 'Running' || st === 'WaitingApproval' || st === 'Paused'
      })
    )
  )
  const isRunActive = snapshot.run.state === 'Running'
  const canResumeAll = !isRunActive && pausedNodes.length > 0
  const isRoundFinished = !isRunActive && !canResumeAll
  const repoPath = snapshot.run.repoPath ?? ''
  const repoLabel = repoPath ? repoPath.split(/[\\/]/).at(-1) || repoPath : ''
  const hasGitNode = snapshot.run.spec.nodes.some(
    (n) => n.workspacePolicy === 'isolated_worktree' || n.workspacePolicy === 'readonly_base'
  )
  const boundPolicy = hasGitNode
    ? 'isolated_worktree'
    : (snapshot.run.spec.nodes[0]?.workspacePolicy ?? 'none')

  const handlePauseAllRunning = async (): Promise<void> => {
    for (let pass = 0; pass < 3; pass += 1) {
      const latest =
        pass === 0
          ? snapshot
          : await loadRunSnapshot(snapshot.run.runId, { forceAuthoritative: true })
      const active = latest?.nodes.filter((n) => n.status === 'Running') ?? []
      if (active.length === 0) {
        break
      }
      await Promise.all(
        active.map((node) => pauseNode(snapshot.run.runId, node.nodeId, 'user_paused_from_bar'))
      )
    }
  }

  const handleResumeAllPaused = async (): Promise<void> => {
    for (const node of pausedNodes) {
      await resumeNode(snapshot.run.runId, node.nodeId)
    }
  }

  const emptyFinishedTrack = isRoundFinished && totalDraftNodes === 0

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0A0A0B]">
      {trackExpanded ? (
        isRoundFinished ? (
          <OrchestrationTrack
            paneId={paneId}
            snapshot={null}
            canCollapse
            collapseRunId={snapshot.run.runId}
            compactDraft
            planning={planning}
            onRequestAiPlan={() => void handleRequestAiPlan()}
            onCancelAiPlan={() => void cancelPlanInPane(paneId)}
            onRecallDraftGoal={(goal) => setDispatchText(goal)}
          />
        ) : (
          <OrchestrationTrack paneId={paneId} snapshot={snapshot} canCollapse />
        )
      ) : (
        <RunningProgressRibbon snapshot={snapshot} />
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 scrollbar-sleek">
        <div className="mx-auto flex w-full max-w-[780px] flex-col gap-7">
          {threadBundles.map((bundle) => (
            <DagRoundSection
              key={bundle.snapshot.run.runId}
              roundSnapshot={bundle.snapshot}
              showRoundDivider={threadBundles.length > 1}
              activities={bundle.activities}
              nodeDetailsByKey={nodeDetailsByKey}
              inFlightActions={inFlightActions}
              onInspect={openInspector}
              onOpenApply={openApplyModal}
              onApproveNode={approveNode}
              onRejectRetryNode={(runId, nodeId, overridePrompt) =>
                retryNode(runId, nodeId, { abortIfRunning: false, overridePrompt })
              }
            />
          ))}
        </div>
      </div>

      <ComposerCapsule
        mode="dag_workflow"
        testIdPrefix={`dag-active-${paneId}`}
        value={dispatchText}
        onChange={setDispatchText}
        onSubmit={() => {
          if (canResumeAll) {
            void handleResumeAllPaused()
            return
          }
          if (isRoundFinished) {
            void handleLaunchNextRound()
          }
        }}
        submitting={inFlight}
        planning={isRoundFinished && planning}
        allowEmptySubmit={isRoundFinished && !emptyFinishedTrack && canLaunchWithEmptyInput}
        plannerModelSlot={emptyFinishedTrack ? emptyTrackPlannerSlot : undefined}
        onCancelPlan={() => void cancelPlanInPane(paneId)}
        placeholder={
          isRunActive
            ? '点击上方流程节点可随时追加局部指令…'
            : emptyFinishedTrack
              ? '输入需求让 AI 重新生成下一轮编排草案…'
              : hasDraftGoal
                ? '可直接点「发起新一轮」，或输入修改意见再次「AI 重排」…'
                : '输入下一轮任务指令（沿用当前轨道，或点击左下角一键换模板）…'
        }
        submitLabel={
          isRunActive
            ? '暂停编排'
            : canResumeAll
              ? '恢复编排'
              : emptyFinishedTrack
                ? '生成编排'
                : '发起新一轮'
        }
        submitKind={
          isRunActive
            ? 'pause_dag'
            : canResumeAll
              ? 'resume_dag'
              : emptyFinishedTrack
                ? 'plan_dag'
                : 'start_dag'
        }
        onPauseDag={() => void handlePauseAllRunning()}
        onResumeDag={() => void handleResumeAllPaused()}
        workspacePolicy={boundPolicy}
        workspaceLabel={repoLabel}
        repoPath={repoPath}
        workspaceReadOnly
        onWorkspaceChange={() => undefined}
        dagSummaryText={
          isRunActive
            ? `运行中 · 阶段 ${activeStageIdx + 1}/${Math.max(1, latestLayers.length)}`
            : canResumeAll
              ? `已暂停 · ${pausedNodes.length} 个节点`
              : draftSummaryText
        }
        dagSummarySlot={isRoundFinished ? templatePopoverSlot : undefined}
        attachments={isRoundFinished ? attachments : undefined}
        onAddAttachments={
          isRoundFinished
            ? (items) => setScopedAttachments(dagScopeKey, (prev) => mergeAttachments(prev, items))
            : undefined
        }
        onRemoveAttachment={
          isRoundFinished
            ? (path) =>
                setScopedAttachments(dagScopeKey, (prev) =>
                  prev.filter((item) => item.sourcePath !== path)
                )
            : undefined
        }
      />
    </div>
  )
}
