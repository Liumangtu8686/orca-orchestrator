import React from 'react'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import type { PaneId } from '../store/orchestrator-types'
import { SoloChatWorkspace } from './SoloChatWorkspace'

type WorkspacePaneProps = {
  paneId: PaneId
}

export function WorkspacePane({ paneId }: WorkspacePaneProps): React.JSX.Element {
  const pane = useWorkflowOrchestratorStore((s) => s.panes[paneId])
  const snapshot = useWorkflowOrchestratorStore((s) =>
    pane.runId ? (s.snapshotsByRunId[pane.runId]?.snapshot ?? null) : null
  )
  const setActivePaneId = useWorkflowOrchestratorStore((s) => s.setActivePaneId)

  return (
    <section
      data-testid={`workspace-pane-${paneId}`}
      onMouseDown={() => setActivePaneId(paneId)}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#0A0A0B]"
    >
      <SoloChatWorkspace paneId={paneId} snapshot={snapshot} />
    </section>
  )
}
