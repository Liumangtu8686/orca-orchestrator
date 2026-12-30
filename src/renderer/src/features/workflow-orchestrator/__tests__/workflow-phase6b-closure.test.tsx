// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  UNGROUPED_BLUEPRINT_GROUP_ID,
  type CliRadarEntry,
  type WorkflowBlueprint,
  type WorkflowBlueprintDefinition,
  type WorkflowBlueprintGroup
} from '../../../../../shared/workflow/workflow-types'
import { BlueprintSidebar } from '../components/BlueprintSidebar'
import { BlueprintWorkspaceStage } from '../components/BlueprintWorkspaceStage'
import { setWorkflowRpcTransport, type WorkflowRpcTransport } from '../rpc/workflow-rpc-client'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import { DEFAULT_DRAFT_BLUEPRINT_NAME, DRAFT_BLUEPRINT_ID } from '../utils/blueprint-distill'

vi.mock('@/components/comment-markdown/comment-markdown-lazy', () => ({
  CommentMarkdownAsync: ({ content }: { content: string }) => <div>{content}</div>
}))

const NOW = '2026-12-29T06:00:00.000Z'

const GROUPS: WorkflowBlueprintGroup[] = [
  {
    groupId: 'group_dev',
    name: '研发与审计',
    description: '',
    isBuiltin: true,
    sortOrder: 0,
    createdAt: NOW,
    updatedAt: NOW
  }
]

const CLIS: CliRadarEntry[] = [
  {
    id: 'codex',
    name: 'OpenAI Codex CLI',
    primary: true,
    installed: false,
    online: false,
    status: 'offline',
    command: 'codex',
    executable: null,
    version: null,
    authDetail: null,
    capabilitiesSource: 'declared_profile',
    capabilities: {
      nonInteractive: true,
      streamingJson: true,
      readonlySupported: true,
      interruptVerified: false
    },
    adapterRegistered: true,
    latencyMs: 0,
    availableModels: [{ id: 'gpt-6.1-sol', label: 'gpt-6.1-sol', defaultEffort: 'medium' }],
    defaultModel: 'gpt-6.1-sol',
    supportedEfforts: ['low', 'medium', 'high'],
    effortSupport: 'full'
  },
  {
    id: 'agy',
    name: 'Antigravity CLI',
    primary: true,
    installed: true,
    online: true,
    status: 'online',
    command: 'agy',
    executable: 'C:\\tools\\agy.cmd',
    version: '1.0.0',
    authDetail: null,
    capabilitiesSource: 'declared_profile',
    capabilities: {
      nonInteractive: true,
      streamingJson: true,
      readonlySupported: true,
      interruptVerified: false
    },
    adapterRegistered: true,
    latencyMs: 0,
    availableModels: [
      { id: 'gemini-3.5-pro', label: 'gemini-3.5-pro', defaultEffort: 'medium' },
      { id: 'gemini-3.5-flash', label: 'gemini-3.5-flash', defaultEffort: 'low' }
    ],
    defaultModel: 'gemini-3.5-pro',
    supportedEfforts: ['low', 'medium', 'high'],
    effortSupport: 'full'
  }
]

function makeBp(overrides: Partial<WorkflowBlueprint> = {}): WorkflowBlueprint {
  return {
    blueprintId: 'blueprint_custom01',
    groupId: 'group_dev',
    name: DEFAULT_DRAFT_BLUEPRINT_NAME,
    description: '',
    isBuiltin: false,
    revision: 1,
    sortOrder: 0,
    createdAt: NOW,
    updatedAt: NOW,
    inputs: [{ key: 'goal', label: '任务需求', kind: 'textarea', required: true }],
    stages: [
      {
        stageId: 'stage_1',
        title: '核心执行',
        nodes: [
          {
            nodeId: 'step_1',
            title: '实现功能',
            nodeKind: 'ai',
            cliId: 'agy',
            model: 'gemini-3.5-pro',
            effort: 'medium',
            prompt: '{{input.goal}}',
            readonly: false
          }
        ]
      }
    ],
    ...overrides
  }
}

function setupTransport(initialBlueprints: WorkflowBlueprint[]): {
  createdDefs: WorkflowBlueprintDefinition[]
  setPlannerCalls: unknown[]
} {
  let bps = [...initialBlueprints]
  const createdDefs: WorkflowBlueprintDefinition[] = []
  const setPlannerCalls: unknown[] = []
  const transport: WorkflowRpcTransport = {
    call: vi.fn(async (method: string, params: unknown) => {
      if (method === 'workflow.blueprint.group.list' || method === 'workflow.blueprintGroup.list') {
        return { groups: GROUPS }
      }
      if (method === 'workflow.blueprint.delete') {
        const id = (params as { blueprintId: string }).blueprintId
        bps = bps.filter((item) => item.blueprintId !== id)
        return { ok: true, data: {} }
      }
      if (method === 'workflow.blueprint.list') {
        return { blueprints: bps }
      }
      if (method === 'workflow.blueprint.runs.list') {
        return { runs: [], total: 0 }
      }
      if (method === 'workflow.blueprint.create') {
        const def = params as WorkflowBlueprintDefinition
        createdDefs.push(def)
        const created: WorkflowBlueprint = {
          ...def,
          blueprintId: `bp_created_${createdDefs.length}`,
          isBuiltin: false,
          revision: 1,
          createdAt: NOW,
          updatedAt: NOW
        }
        bps = [...bps, created]
        return { ok: true, data: { blueprint: created } }
      }
      if (method === 'workflow.blueprint.update') {
        const p = params as {
          blueprintId: string
          expectedRevision: number
          definition?: WorkflowBlueprintDefinition
        }
        const cur = bps.find((b) => b.blueprintId === p.blueprintId)!
        const updated: WorkflowBlueprint = {
          ...cur,
          ...p.definition,
          revision: cur.revision + 1,
          updatedAt: NOW
        }
        bps = bps.map((b) => (b.blueprintId === updated.blueprintId ? updated : b))
        return { ok: true, data: { blueprint: updated } }
      }
      if (method === 'workflow.prefs.setPlannerModel') {
        setPlannerCalls.push(params)
        return { ok: true, data: { pref: params, effective: params, fallbackUsed: false } }
      }
      return { ok: true, data: {} }
    }) as WorkflowRpcTransport['call'],
    subscribeEvents: async () => ({ unsubscribe: () => {} })
  }
  setWorkflowRpcTransport(transport)
  return { createdDefs, setPlannerCalls }
}

describe('Phase 6B closure fixes', () => {
  beforeEach(() => {
    useWorkflowOrchestratorStore.getState().resetForTests()
  })

  afterEach(() => {
    cleanup()
    setWorkflowRpcTransport(null)
    vi.restoreAllMocks()
  })

  it('shows warning notice instead of silent disabled delete when only 1 node remains, and deletes cleanly when >1 nodes', async () => {
    const singleNodeBp = makeBp({ blueprintId: 'bp_single', name: '单节点流' })
    setupTransport([singleNodeBp])
    useWorkflowOrchestratorStore.setState({
      workbenchMode: 'orchestrate',
      blueprintGroups: GROUPS,
      blueprints: [singleNodeBp],
      selectedBlueprintId: singleNodeBp.blueprintId,
      selectedBlueprintNodeId: 'step_1',
      clis: CLIS
    })

    render(
      <TooltipProvider>
        <BlueprintWorkspaceStage />
      </TooltipProvider>
    )

    const deleteBtn = screen.getByTestId('node-config-delete-btn')
    expect((deleteBtn as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(deleteBtn)

    await waitFor(() => {
      const notice = useWorkflowOrchestratorStore.getState().notice
      expect(notice?.tone).toBe('warning')
      expect(notice?.text).toContain('至少保留 1 个节点')
    })

    // Add a second node, then delete it cleanly
    fireEvent.click(screen.getByTestId('blueprint-stage-add-node-stage_1'))
    await waitFor(() => {
      const bp = useWorkflowOrchestratorStore
        .getState()
        .blueprints.find((b) => b.blueprintId === 'bp_single')
      expect(bp?.stages[0]?.nodes).toHaveLength(2)
    })

    fireEvent.click(screen.getByTestId('node-config-delete-btn'))
    await waitFor(() => {
      const bp = useWorkflowOrchestratorStore
        .getState()
        .blueprints.find((b) => b.blueprintId === 'bp_single')
      expect(bp?.stages[0]?.nodes).toHaveLength(1)
    })
  })

  it('mounts planner ModelEffortPopover in both AI draft empty canvas and AI adjust popover with fallback hint', async () => {
    const existing = makeBp({ blueprintId: 'bp_nonempty', name: '双节点流' })
    const { setPlannerCalls } = setupTransport([existing])
    useWorkflowOrchestratorStore.setState({
      workbenchMode: 'orchestrate',
      blueprintGroups: GROUPS,
      blueprints: [existing],
      selectedBlueprintId: DRAFT_BLUEPRINT_ID,
      draftBlueprint: makeBp({
        blueprintId: DRAFT_BLUEPRINT_ID,
        name: '未命名工作模式 2',
        stages: []
      }),
      clis: CLIS,
      plannerModelPref: { cliId: 'codex', model: 'gpt-6.1-sol', effort: 'medium' },
      plannerModelEffective: { cliId: 'agy', model: 'gemini-3.5-pro', effort: 'medium' },
      plannerModelFallbackUsed: true
    })

    render(
      <TooltipProvider>
        <BlueprintWorkspaceStage />
      </TooltipProvider>
    )

    expect(screen.getByTestId('blueprint-empty-model-picker')).toBeTruthy()
    expect(screen.getByTestId('blueprint-empty-model-fallback-hint').textContent).toContain(
      '已自动切换至'
    )

    fireEvent.click(screen.getByTestId('blueprint-empty-model-picker'))
    fireEvent.click(screen.getByTestId('model-option-agy-gemini-3.5-flash'))
    await waitFor(() => {
      expect(setPlannerCalls).toHaveLength(1)
    })

    // Switch to non-empty blueprint and open AI adjust popover
    act(() => {
      useWorkflowOrchestratorStore.setState({
        selectedBlueprintId: existing.blueprintId,
        plannerModelPref: { cliId: 'codex', model: 'gpt-6.1-sol', effort: 'medium' },
        plannerModelEffective: { cliId: 'agy', model: 'gemini-3.5-pro', effort: 'medium' },
        plannerModelFallbackUsed: true
      })
    })
    fireEvent.click(screen.getByTestId('blueprint-ai-adjust-btn'))
    expect(screen.getByTestId('blueprint-adjust-model-picker')).toBeTruthy()
    expect(screen.getByTestId('blueprint-adjust-model-fallback-hint').textContent).toContain(
      '已自动切换至'
    )
  })

  it('deduplicates default draft names and hides delete menu on builtin blueprints', async () => {
    const builtinBp = makeBp({
      blueprintId: 'blueprint_builtin_dev',
      name: '研发迭代流',
      isBuiltin: true
    })
    const existingUnnamed = makeBp({
      blueprintId: 'blueprint_unnamed_1',
      groupId: UNGROUPED_BLUEPRINT_GROUP_ID,
      name: DEFAULT_DRAFT_BLUEPRINT_NAME,
      isBuiltin: false
    })
    setupTransport([builtinBp, existingUnnamed])
    useWorkflowOrchestratorStore.setState({
      workbenchMode: 'orchestrate',
      blueprintGroups: GROUPS,
      blueprints: [builtinBp, existingUnnamed],
      selectedBlueprintId: builtinBp.blueprintId,
      clis: CLIS
    })

    render(
      <TooltipProvider>
        <BlueprintSidebar />
      </TooltipProvider>
    )

    // Builtin blueprint menu hides delete
    fireEvent.click(screen.getByTestId('blueprint-item-menu-btn-blueprint_builtin_dev'))
    expect(screen.queryByTestId('blueprint-menu-delete-blueprint_builtin_dev')).toBeNull()

    // Non-builtin blueprint menu still shows delete
    fireEvent.click(screen.getByTestId('blueprint-item-menu-btn-blueprint_unnamed_1'))
    expect(screen.getByTestId('blueprint-menu-delete-blueprint_unnamed_1')).toBeTruthy()

    // New draft deduplicates against existing 未命名工作模式
    fireEvent.click(screen.getByTestId('blueprint-add-mode-btn'))
    expect(useWorkflowOrchestratorStore.getState().draftBlueprint?.name).toBe('未命名工作模式 2')
  })

  it('smoothly scrolls selected node card into center view when drawer opens', async () => {
    const bp = makeBp({ blueprintId: 'bp_scroll', name: '多阶段流' })
    setupTransport([bp])
    const scrollIntoViewMock = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoViewMock
    })
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0)
      return 1
    })

    useWorkflowOrchestratorStore.setState({
      workbenchMode: 'orchestrate',
      blueprintGroups: GROUPS,
      blueprints: [bp],
      selectedBlueprintId: bp.blueprintId,
      selectedBlueprintNodeId: null,
      clis: CLIS
    })

    render(
      <TooltipProvider>
        <BlueprintWorkspaceStage />
      </TooltipProvider>
    )

    fireEvent.click(screen.getByTestId('blueprint-node-card-step_1'))
    await waitFor(() => {
      expect(scrollIntoViewMock).toHaveBeenCalledWith({
        behavior: 'smooth',
        inline: 'center',
        block: 'nearest'
      })
    })
    expect(screen.getByTestId('blueprint-canvas-fit-btn').textContent).toContain('自适应画布')
    expect(screen.getByTestId('blueprint-canvas-zoom').textContent).toContain('%')
  })

  it('renames in place, moves by submenu or drop, and confirms delete without blanking the canvas', async () => {
    const keep = makeBp({
      blueprintId: 'bp_keep',
      name: '保留的模式',
      groupId: 'group_dev'
    })
    const moving = makeBp({
      blueprintId: 'bp_move',
      name: '待整理模式',
      groupId: UNGROUPED_BLUEPRINT_GROUP_ID
    })
    setupTransport([keep, moving])
    useWorkflowOrchestratorStore.setState({
      workbenchMode: 'orchestrate',
      blueprintGroups: GROUPS,
      blueprints: [keep, moving],
      selectedBlueprintId: moving.blueprintId,
      clis: CLIS
    })
    render(
      <TooltipProvider>
        <BlueprintSidebar />
        <BlueprintWorkspaceStage />
      </TooltipProvider>
    )

    fireEvent.doubleClick(screen.getByTestId('blueprint-item-bp_move'))
    const input = screen.getByTestId('blueprint-rename-input-bp_move')
    fireEvent.change(input, { target: { value: '整理后的模式' } })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 })
    await waitFor(() => {
      expect(screen.getByTestId('blueprint-title-display').textContent).toBe('整理后的模式')
    })

    fireEvent.click(screen.getByTestId('blueprint-item-menu-btn-bp_move'))
    fireEvent.click(screen.getByTestId('blueprint-menu-move-bp_move'))
    fireEvent.click(screen.getByTestId('blueprint-move-group-bp_move-group_dev'))
    await waitFor(() => {
      expect((screen.getByTestId('blueprint-group-select') as HTMLSelectElement).value).toBe(
        'group_dev'
      )
    })
    expect(screen.getByTestId('blueprint-group-drop-group_dev').textContent).toContain('(2)')

    fireEvent.dragStart(screen.getByTestId('blueprint-item-bp_keep'))
    fireEvent.drop(screen.getByTestId(`blueprint-group-drop-${UNGROUPED_BLUEPRINT_GROUP_ID}`))
    await waitFor(() => {
      const moved = useWorkflowOrchestratorStore
        .getState()
        .blueprints.find((item) => item.blueprintId === 'bp_keep')
      expect(moved?.groupId).toBe(UNGROUPED_BLUEPRINT_GROUP_ID)
    })

    fireEvent.click(screen.getByTestId('blueprint-item-menu-btn-bp_move'))
    fireEvent.click(screen.getByTestId('blueprint-menu-delete-bp_move'))
    expect(screen.getByTestId('blueprint-delete-confirm-bp_move').textContent).toContain('确认删除')
    fireEvent.click(screen.getByTestId('blueprint-delete-confirm-bp_move'))
    await waitFor(() => {
      expect(screen.getByTestId('blueprint-title-display').textContent).not.toBe('整理后的模式')
    })
    expect(screen.getByTestId('blueprint-workspace-stage')).toBeTruthy()
    expect(screen.queryByText('整理后的模式')).toBeNull()
  })
})
