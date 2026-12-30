import React from 'react'
import { ChevronUp, ClipboardList } from 'lucide-react'
import type { WorkflowRunSnapshot } from '../../../../../shared/workflow/workflow-types'
import { groupRunNodesIntoStages } from '../store/orchestrator-draft-helpers'
import { NodeEntityCard } from './NodeEntityCard'
import { StageConnectorSvg } from './StageConnector'

type LiveRunTrackViewProps = {
  snapshot: WorkflowRunSnapshot
  boardCount: number
  canCollapse: boolean
  inspectorTarget: { runId: string; nodeId: string } | null
  onOpenBoard: (runId: string) => void
  onCollapse: (runId: string) => void
  onOpenInspector: (target: { runId: string; nodeId: string }) => void
}

export function TrackCollapseActions({
  runId,
  boardCount,
  canCollapse,
  onOpenBoard,
  onCollapse
}: {
  runId: string
  boardCount: number
  canCollapse: boolean
  onOpenBoard: (runId: string) => void
  onCollapse: (runId: string) => void
}): React.JSX.Element {
  return (
    <>
      {boardCount > 0 ? (
        <button
          type="button"
          data-testid="track-board-btn"
          onClick={() => onOpenBoard(runId)}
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
          onClick={() => onCollapse(runId)}
          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[#A1A1AA] hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
        >
          <span>收起流程</span>
          <ChevronUp size={13} />
        </button>
      ) : null}
    </>
  )
}

export function LiveRunTrackView({
  snapshot,
  boardCount,
  canCollapse,
  inspectorTarget,
  onOpenBoard,
  onCollapse,
  onOpenInspector
}: LiveRunTrackViewProps): React.JSX.Element {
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
          <TrackCollapseActions
            runId={snapshot.run.runId}
            boardCount={boardCount}
            canCollapse={canCollapse}
            onOpenBoard={onOpenBoard}
            onCollapse={onCollapse}
          />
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
                        onClick={() => onOpenInspector({ runId: snapshot.run.runId, nodeId })}
                      />
                    )
                  })}
                </div>
                {nextLayer ? (
                  <div className="relative flex w-24 shrink-0 items-center justify-center">
                    <StageConnectorSvg leftCount={layerIds.length} rightCount={nextLayer.length} />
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
