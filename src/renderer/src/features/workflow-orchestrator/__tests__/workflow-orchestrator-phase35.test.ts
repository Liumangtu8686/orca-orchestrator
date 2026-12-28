import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildDagCreateParams } from '../store/orchestrator-draft-helpers'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import { formatWorkspaceChipText, probeDirectoryBinding } from '../utils/workspace-probe'

describe('Phase 3.5 orchestrator DnD, auto-Git probe, and Spotlight state', () => {
  beforeEach(() => {
    useWorkflowOrchestratorStore.getState().resetForTests()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete (globalThis as { window?: unknown }).window
  })

  it('defaults consoleOpen=true for full-screen startup takeover and preserves project across mode switches', () => {
    const store = useWorkflowOrchestratorStore.getState()
    expect(store.consoleOpen).toBe(true)

    store.updatePaneDraft('primary', {
      workspacePolicy: 'isolated_worktree',
      workspaceLabel: 'orca-orchestrator',
      repoPath: 'D:\\Projects\\orca-orchestrator',
      baseRef: 'main'
    })
    store.startNewDraftInPane('primary', 'dag_workflow')

    const nextDraft = useWorkflowOrchestratorStore.getState().panes.primary.draft
    expect(nextDraft.mode).toBe('dag_workflow')
    expect(nextDraft.workspacePolicy).toBe('isolated_worktree')
    expect(nextDraft.repoPath).toBe('D:\\Projects\\orca-orchestrator')
    expect(nextDraft.workspaceLabel).toBe('orca-orchestrator')
  })

  it('supports free-stage DnD merge/split, auto-collapses empty stages, and locks fan-in edges to summary_diff', () => {
    const store = useWorkflowOrchestratorStore.getState()
    store.updatePaneDraft('primary', {
      mode: 'dag_workflow',
      workspacePolicy: 'isolated_worktree',
      repoPath: 'D:\\Projects\\orca-orchestrator',
      baseRef: 'main'
    })

    // Start with 2 default stages [S0(1), S1(1)]
    let stages = useWorkflowOrchestratorStore.getState().panes.primary.draft.stages
    expect(stages).toHaveLength(2)

    // Add parallel node to stage 1 -> [S0(1), S1(2)]
    store.addNodeToDraftStage('primary', stages[1].stageId, 'codex')
    // Insert a 3rd stage at slot 2 -> [S0(1), S1(2), S2(1)]
    store.insertDraftStageAt('primary', 2, 'codex')

    stages = useWorkflowOrchestratorStore.getState().panes.primary.draft.stages
    expect(stages.map((s) => s.nodes.length)).toEqual([1, 2, 1])

    // Single incoming edge S0 -> S1 can toggle inherit_patch <-> summary_diff
    const initialEdgeS1 = stages[1].edgeTransferMode
    store.toggleStageEdgeTransfer('primary', stages[1].stageId)
    expect(
      useWorkflowOrchestratorStore.getState().panes.primary.draft.stages[1].edgeTransferMode
    ).not.toBe(initialEdgeS1)
    store.toggleStageEdgeTransfer('primary', stages[1].stageId)

    // Multi-upstream fan-in S1(2) -> S2(1) MUST remain locked to summary_diff
    store.toggleStageEdgeTransfer('primary', stages[2].stageId)
    expect(
      useWorkflowOrchestratorStore.getState().panes.primary.draft.stages[2].edgeTransferMode
    ).toBe('summary_diff')

    // Verify compiled DAG spec enforces applyPatchToWorkspace=false on fan-in edges
    const spec = buildDagCreateParams(
      useWorkflowOrchestratorStore.getState().panes.primary.draft,
      'Refactor auth'
    )
    const fanInEdges = (spec.edges ?? []).filter((e) => e.to === spec.nodes[3].nodeId)
    expect(fanInEdges).toHaveLength(2)
    expect(fanInEdges.every((e) => e.transfer?.applyPatchToWorkspace === false)).toBe(true)

    // Move sole node from S2 into S0 -> empty S2 auto-collapses
    const s0Id = stages[0].stageId
    const s2Id = stages[2].stageId
    const s2NodeId = stages[2].nodes[0].localId
    store.moveDraftNodeToStage('primary', s2Id, s2NodeId, s0Id)
    stages = useWorkflowOrchestratorStore.getState().panes.primary.draft.stages
    expect(stages.map((s) => s.nodes.length)).toEqual([2, 2])

    // Split one node out of S0 into slot 1 -> [S0(1), S_new(1), S1(2)]
    store.splitDraftNodeToStage('primary', stages[0].stageId, stages[0].nodes[1].localId, 1)
    stages = useWorkflowOrchestratorStore.getState().panes.primary.draft.stages
    expect(stages.map((s) => s.nodes.length)).toEqual([1, 1, 2])
  })

  it('auto-detects Git repo vs plain folder via Orca native probeMemberPath', async () => {
    const probeMemberPath = vi
      .fn()
      .mockResolvedValueOnce({
        path: 'D:\\Projects\\orca-orchestrator',
        displayName: 'orca-orchestrator',
        kind: 'git'
      })
      .mockResolvedValueOnce({
        path: 'D:\\Videos\\demo',
        displayName: 'demo',
        kind: 'folder'
      })

    ;(globalThis as { window?: unknown }).window = {
      api: { projects: { probeMemberPath } }
    }

    const gitBinding = await probeDirectoryBinding('D:\\Projects\\orca-orchestrator', 'main')
    expect(gitBinding.workspacePolicy).toBe('isolated_worktree')
    expect(gitBinding.baseRef).toBe('main')
    expect(
      formatWorkspaceChipText(
        gitBinding.workspacePolicy,
        gitBinding.workspaceLabel,
        gitBinding.repoPath
      )
    ).toBe('orca-orchestrator · Git')

    const folderBinding = await probeDirectoryBinding('D:\\Videos\\demo')
    expect(folderBinding.workspacePolicy).toBe('ephemeral_dir')
    expect(folderBinding.baseRef).toBe('')
    expect(
      formatWorkspaceChipText(
        folderBinding.workspacePolicy,
        folderBinding.workspaceLabel,
        folderBinding.repoPath
      )
    ).toBe('demo · 目录')
  })

  it('manages Spotlight centered command modal open/close and trackExpanded state', () => {
    const store = useWorkflowOrchestratorStore.getState()
    expect(store.inspectorTarget).toBeNull()

    store.openInspector({ runId: 'run_test1234', nodeId: 'n1_codex' })
    expect(useWorkflowOrchestratorStore.getState().inspectorTarget).toEqual({
      runId: 'run_test1234',
      nodeId: 'n1_codex'
    })

    store.closeInspector()
    expect(useWorkflowOrchestratorStore.getState().inspectorTarget).toBeNull()

    store.setRunTrackExpanded('run_test1234', false)
    expect(useWorkflowOrchestratorStore.getState().trackExpandedByRunId.run_test1234).toBe(false)
    store.setRunTrackExpanded('run_test1234', true)
    expect(useWorkflowOrchestratorStore.getState().trackExpandedByRunId.run_test1234).toBe(true)
  })
})
