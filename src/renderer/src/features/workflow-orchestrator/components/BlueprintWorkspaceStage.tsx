import React, { useMemo, useState } from 'react'
import { cn } from '@/lib/class-names'
import type { WorkflowRunSnapshot } from '../../../../../shared/workflow/workflow-types'
import { nodeDetailKey, useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import { BlueprintNodeDrawer } from './BlueprintNodeDrawer'
import { BlueprintRunHistoryDrawer } from './BlueprintRunHistoryDrawer'
import { BlueprintRunInputBar } from './BlueprintRunInputBar'
import { BlueprintStateMachineCanvas } from './BlueprintStateMachineCanvas'

function resolveHeaderStatusPill(snapshot: WorkflowRunSnapshot | null): {
  text: string
  dotClass: string
} {
  if (!snapshot) {
    return { text: '就绪 · 等待运行', dotClass: 'bg-[#71717A]' }
  }
  const bpState = snapshot.blueprintState
  if (bpState?.circuitBreaker) {
    return { text: '已触发打回上限熔断 · 等待人工确认', dotClass: 'orca-orch-vital-warn' }
  }
  const hasWaitingGate = snapshot.nodes.some((n) => n.status === 'WaitingApproval')
  if (hasWaitingGate) {
    return { text: '停在人工门禁 · 等待拍板', dotClass: 'orca-orch-vital-warn' }
  }
  if (snapshot.run.state === 'Running') {
    const stageNum = Math.min((bpState?.stageIndex ?? 0) + 1, bpState?.blueprint.stages.length ?? 1)
    return { text: `执行中 · 阶段 ${stageNum}`, dotClass: 'orca-orch-vital-running' }
  }
  if (snapshot.run.state === 'Completed') {
    return { text: '已完成', dotClass: 'bg-[#10B981]' }
  }
  if (snapshot.run.state === 'Failed') {
    return { text: '执行失败', dotClass: 'bg-[#EF4444]' }
  }
  if (snapshot.run.state === 'Cancelled') {
    return { text: '已停止', dotClass: 'bg-[#71717A]' }
  }
  return { text: '就绪', dotClass: 'bg-[#71717A]' }
}

export function BlueprintWorkspaceStage(): React.JSX.Element {
  const blueprints = useWorkflowOrchestratorStore((s) => s.blueprints)
  const selectedBlueprintId = useWorkflowOrchestratorStore((s) => s.selectedBlueprintId)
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
  const selectBlueprintRun = useWorkflowOrchestratorStore((s) => s.selectBlueprintRun)
  const openNodeDrawer = useWorkflowOrchestratorStore((s) => s.openBlueprintNodeDrawer)
  const closeNodeDrawer = useWorkflowOrchestratorStore((s) => s.closeBlueprintNodeDrawer)
  const setDrawerTab = useWorkflowOrchestratorStore((s) => s.setBlueprintNodeDrawerTab)
  const updateBlueprintNode = useWorkflowOrchestratorStore((s) => s.updateBlueprintNode)
  const runBlueprint = useWorkflowOrchestratorStore((s) => s.runBlueprint)
  const cancelRun = useWorkflowOrchestratorStore((s) => s.cancelRun)
  const decideBlueprintGate = useWorkflowOrchestratorStore((s) => s.decideBlueprintGate)

  const [inputsByBp, setInputsByBp] = useState<Record<string, Record<string, string>>>({})

  const blueprint = blueprints.find((b) => b.blueprintId === selectedBlueprintId) ?? null
  const activeRunId = blueprint ? (activeRunIdByBp[blueprint.blueprintId] ?? null) : null
  const snapshot = activeRunId ? (snapshotsByRunId[activeRunId]?.snapshot ?? null) : null
  const blueprintRuns = blueprint ? (runsByBp[blueprint.blueprintId] ?? []) : []

  const formValues = useMemo(() => {
    if (!blueprint) {
      return {}
    }
    const existing = inputsByBp[blueprint.blueprintId] ?? {}
    const merged: Record<string, string> = {}
    for (const field of blueprint.inputs) {
      merged[field.key] = existing[field.key] ?? field.defaultValue ?? ''
    }
    return merged
  }, [blueprint, inputsByBp])

  if (!blueprint) {
    return (
      <div
        data-testid="blueprint-workspace-empty"
        className="orca-blueprint-dot-grid flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center text-xs text-[#71717A]"
      >
        <div className="text-sm font-medium text-[#D4D4D8]">请选择或新建一个工作模式</div>
        <div className="mt-1">选中左侧任意工作模式后，将自动展示状态机画布与实时推进面板</div>
      </div>
    )
  }

  const effectiveBp = snapshot?.blueprintState?.blueprint ?? blueprint
  const selectedNodeEntry = selectedNodeId
    ? (() => {
        for (let i = 0; i < effectiveBp.stages.length; i += 1) {
          const found = effectiveBp.stages[i]!.nodes.find((n) => n.nodeId === selectedNodeId)
          if (found) {
            return { node: found, stageIndex: i }
          }
        }
        return null
      })()
    : null

  const pill = resolveHeaderStatusPill(snapshot)
  const isRunning = snapshot?.run.state === 'Running'
  const submittingRun = Boolean(inFlightActions[`bp_run:${blueprint.blueprintId}`])
  const savingNode = Boolean(inFlightActions[`bp_update:${blueprint.blueprintId}`])

  const handleRun = (): void => {
    const dirField = blueprint.inputs.find((f) => f.kind === 'directory')
    const dirValue = dirField ? formValues[dirField.key] : undefined
    void runBlueprint(blueprint.blueprintId, formValues, dirValue)
  }

  return (
    <section
      data-testid="blueprint-workspace-stage"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#0A0A0B]"
    >
      {/* Top Sub-Header */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0F0F11]/90 px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <h1 className="truncate text-[13.5px] font-semibold text-[#F4F4F5]">{blueprint.name}</h1>
          <span
            data-testid="blueprint-steward-banner"
            className="hidden shrink-0 items-center rounded-full border border-[#38BDF8]/30 bg-[#122230] px-2.5 py-0.5 text-[11px] font-medium text-[#7DD3FC] sm:inline-flex"
          >
            流程管家 · 仅盯盘推进与汇报（不改流）
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span
            data-testid="blueprint-header-status-pill"
            className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.1] bg-[#141416] px-2.5 py-1 text-[11px] font-medium text-[#D4D4D8]"
          >
            <span className={cn('h-1.5 w-1.5 rounded-full', pill.dotClass)} />
            <span>{pill.text}</span>
          </span>
        </div>
      </div>

      {/* Main Canvas + Optional Right Node Dual-Tab Drawer */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="orca-blueprint-dot-grid relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <BlueprintStateMachineCanvas
            blueprint={blueprint}
            snapshot={snapshot}
            nodeDetailsByKey={nodeDetailsByKey}
            selectedNodeId={selectedNodeId}
            inFlightActions={inFlightActions}
            onSelectNode={(nodeId) => openNodeDrawer(nodeId)}
            onDecideGate={(nodeId, decision, comment) => {
              if (snapshot) {
                void decideBlueprintGate(snapshot.run.runId, nodeId, decision, comment)
              }
            }}
          />

          <BlueprintRunInputBar
            blueprint={blueprint}
            values={formValues}
            onChangeValue={(key, val) =>
              setInputsByBp((prev) => ({
                ...prev,
                [blueprint.blueprintId]: { ...prev[blueprint.blueprintId], [key]: val }
              }))
            }
            onRun={handleRun}
            onCancel={snapshot ? () => void cancelRun(snapshot.run.runId) : undefined}
            running={isRunning}
            submitting={submittingRun}
          />
        </div>

        {selectedNodeEntry ? (
          <BlueprintNodeDrawer
            blueprint={blueprint}
            node={selectedNodeEntry.node}
            stageIndex={selectedNodeEntry.stageIndex}
            tab={drawerTab}
            onTabChange={setDrawerTab}
            onClose={closeNodeDrawer}
            snapshot={snapshot}
            runtime={snapshot?.nodes.find((n) => n.nodeId === selectedNodeEntry.node.nodeId)}
            detail={
              snapshot
                ? nodeDetailsByKey[nodeDetailKey(snapshot.run.runId, selectedNodeEntry.node.nodeId)]
                : undefined
            }
            clis={clis}
            saving={savingNode}
            onSaveNode={(updatedNode) => updateBlueprintNode(blueprint.blueprintId, updatedNode)}
          />
        ) : null}
      </div>

      {historyOpen ? (
        <BlueprintRunHistoryDrawer
          blueprintName={blueprint.name}
          runs={blueprintRuns}
          activeRunId={activeRunId}
          onSelectRun={(runId) => void selectBlueprintRun(blueprint.blueprintId, runId)}
          onClose={() => setHistoryOpen(false)}
        />
      ) : null}
    </section>
  )
}
