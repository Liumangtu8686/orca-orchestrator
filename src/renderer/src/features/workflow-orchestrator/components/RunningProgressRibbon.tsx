import React, { useMemo } from 'react'
import { ChevronDown, ClipboardList } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { WorkflowRunSnapshot } from '../../../../../shared/workflow/workflow-types'
import { groupRunNodesIntoStages } from '../store/orchestrator-draft-helpers'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import { cliDisplayName, nodeStatusDotClass, nodeStatusLabel } from './status-helpers'

type RunningProgressRibbonProps = {
  snapshot: WorkflowRunSnapshot
}

/** Single-row compact progress ribbon showing parallel stage nodes side-by-side without merging. */
export function RunningProgressRibbon({ snapshot }: RunningProgressRibbonProps): React.JSX.Element {
  const inspectorTarget = useWorkflowOrchestratorStore((s) => s.inspectorTarget)
  const openInspector = useWorkflowOrchestratorStore((s) => s.openInspector)
  const openBoardDrawer = useWorkflowOrchestratorStore((s) => s.openBoardDrawer)
  const boardCount = useWorkflowOrchestratorStore(
    (s) => s.boardByRunId[snapshot.run.runId]?.entries.length ?? 0
  )
  const setRunTrackExpanded = useWorkflowOrchestratorStore((s) => s.setRunTrackExpanded)

  const layers = useMemo(() => groupRunNodesIntoStages(snapshot), [snapshot])
  const specById = useMemo(
    () => new Map(snapshot.run.spec.nodes.map((n) => [n.nodeId, n])),
    [snapshot]
  )
  const runtimeById = useMemo(() => new Map(snapshot.nodes.map((n) => [n.nodeId, n])), [snapshot])

  return (
    <div
      data-testid="running-progress-ribbon"
      className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0F0F11] px-4"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto scrollbar-none">
        {layers.map((layerIds, stageIdx) => {
          const isParallel = layerIds.length > 1
          const hasRunning = layerIds.some((id) => runtimeById.get(id)?.status === 'Running')
          const hasWaiting = layerIds.some(
            (id) => runtimeById.get(id)?.status === 'WaitingApproval'
          )
          return (
            <React.Fragment key={layerIds.join('_')}>
              <div
                className={cn(
                  'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px]',
                  hasWaiting
                    ? 'border-[#F59E0B]/35 bg-[#F59E0B]/[0.08]'
                    : hasRunning
                      ? 'border-[#38BDF8]/35 bg-[#38BDF8]/[0.08]'
                      : 'border-white/[0.08] bg-[#141416]'
                )}
              >
                <span className="text-[#71717A]">
                  阶段 {stageIdx + 1}
                  {isParallel ? ' 并行:' : ':'}
                </span>
                {layerIds.map((nodeId, nIdx) => {
                  const spec = specById.get(nodeId)
                  const runtime = runtimeById.get(nodeId)
                  if (!spec || !runtime) {
                    return null
                  }
                  const selected =
                    inspectorTarget?.runId === snapshot.run.runId &&
                    inspectorTarget?.nodeId === nodeId
                  return (
                    <React.Fragment key={nodeId}>
                      {nIdx > 0 ? <span className="text-[#52525B]">·</span> : null}
                      <button
                        type="button"
                        data-testid={`ribbon-node-${nodeId}`}
                        onClick={() => openInspector({ runId: snapshot.run.runId, nodeId })}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded px-1 py-0.5 transition-colors hover:bg-white/[0.06]',
                          selected
                            ? 'text-[#F4F4F5] underline underline-offset-4'
                            : 'text-[#D4D4D8]'
                        )}
                      >
                        <span
                          className={cn(
                            'h-1.5 w-1.5 shrink-0 rounded-full',
                            nodeStatusDotClass(runtime.status)
                          )}
                        />
                        <span className="font-medium">{cliDisplayName(spec.cliId)}</span>
                        <span className="max-w-[104px] truncate text-[#A1A1AA]">
                          {isParallel ? spec.title : `(${nodeStatusLabel(runtime.status)})`}
                        </span>
                        {isParallel ? (
                          <span className="text-[10.5px] text-[#71717A]">
                            {nodeStatusLabel(runtime.status)}
                          </span>
                        ) : null}
                      </button>
                    </React.Fragment>
                  )
                })}
              </div>

              {stageIdx < layers.length - 1 ? (
                <span className="shrink-0 text-xs text-[#52525B]">→</span>
              ) : null}
            </React.Fragment>
          )
        })}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {boardCount > 0 ? (
          <button
            type="button"
            data-testid="ribbon-board-btn"
            onClick={() => openBoardDrawer(snapshot.run.runId)}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-[#A1A1AA] transition-colors hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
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
          data-testid="expand-track-btn"
          onClick={() => setRunTrackExpanded(snapshot.run.runId, true)}
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-[#A1A1AA] transition-colors hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
        >
          <span>展开流程</span>
          <ChevronDown size={13} aria-hidden />
        </button>
      </div>
    </div>
  )
}
