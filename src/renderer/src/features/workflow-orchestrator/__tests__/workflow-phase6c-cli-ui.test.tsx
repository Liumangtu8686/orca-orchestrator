// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  BlueprintNode,
  CliRadarEntry,
  WorkflowBlueprint
} from '../../../../../shared/workflow/workflow-types'
import { BlueprintNodeConfigForm } from '../components/BlueprintNodeConfigForm'
import { ModelEffortPopover } from '../components/ModelEffortPopover'
import { buildBlueprintModelChoices } from '../utils/blueprint-ai-planner'

afterEach(() => {
  cleanup()
})

function makeRadarCli(overrides: Partial<CliRadarEntry> & { id: string }): CliRadarEntry {
  return {
    name: overrides.id,
    primary: true,
    installed: true,
    online: true,
    status: 'online',
    command: overrides.id,
    executable: overrides.id,
    version: '1.0.0',
    authDetail: 'ok',
    capabilitiesSource: 'declared_profile',
    capabilities: {
      nonInteractive: true,
      streamingJson: true,
      readonlySupported: true,
      interruptVerified: false
    },
    adapterRegistered: true,
    latencyMs: 20,
    availableModels: [],
    defaultModel: null,
    supportedEfforts: ['low', 'medium', 'high'],
    effortSupport: 'full',
    ...overrides
  }
}

const SAMPLE_CLIS: CliRadarEntry[] = [
  makeRadarCli({
    id: 'agy',
    name: 'Antigravity CLI',
    availableModels: [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon' }],
    defaultModel: 'gemini-4-neon'
  }),
  makeRadarCli({
    id: 'grok',
    name: 'Grok Build CLI',
    availableModels: [
      { id: 'grok-4.7', label: 'grok-4.7', defaultEffort: 'medium' },
      { id: 'grok-4.7-build-fast', label: 'grok-4.7-build-fast', defaultEffort: 'medium' }
    ],
    defaultModel: 'grok-4.7',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
    effortSupport: 'full'
  }),
  makeRadarCli({
    id: 'cursor',
    name: 'Cursor Agent CLI',
    availableModels: Array.from({ length: 14 }, (_, idx) => ({
      id: idx === 0 ? 'auto' : `cursor-model-${idx}`,
      label: idx === 0 ? 'Auto' : `Cursor Model ${idx}`,
      supportedEfforts: []
    })),
    defaultModel: 'auto',
    supportedEfforts: [],
    effortSupport: 'none'
  }),
  makeRadarCli({
    id: 'codex',
    name: 'OpenAI Codex CLI',
    installed: false,
    online: false,
    status: 'offline',
    command: null,
    executable: null,
    availableModels: [{ id: 'gpt-6-luna', label: 'gpt-6-luna' }],
    defaultModel: 'gpt-6-luna'
  }),
  makeRadarCli({
    id: 'kiro',
    name: 'Kiro CLI',
    installed: false,
    online: false,
    status: 'offline',
    command: null,
    executable: null,
    availableModels: [{ id: 'auto', label: 'auto' }],
    defaultModel: 'auto'
  })
]

describe('Phase 6C UI: Grok/Cursor pickers & hiding uninstalled CLIs', () => {
  it('shows only installed CLIs (agy/grok/cursor) in ModelEffortPopover and filters long Cursor model list', () => {
    const onChange = vi.fn()
    render(
      <ModelEffortPopover
        clis={SAMPLE_CLIS}
        cliId="grok"
        model="grok-4.7"
        effort="medium"
        onChange={onChange}
      />
    )

    fireEvent.click(screen.getByTestId('model-effort-trigger'))

    expect(screen.getByTestId('cli-tab-agy')).toBeTruthy()
    expect(screen.getByTestId('cli-tab-grok')).toBeTruthy()
    expect(screen.getByTestId('cli-tab-cursor')).toBeTruthy()
    expect(screen.queryByTestId('cli-tab-codex')).toBeNull()
    expect(screen.queryByTestId('cli-tab-kiro')).toBeNull()

    fireEvent.click(screen.getByTestId('cli-tab-cursor'))
    const filterInput = screen.getByTestId('model-filter-input')
    fireEvent.change(filterInput, { target: { value: 'model-12' } })
    fireEvent.click(screen.getByTestId('model-option-cursor-cursor-model-12'))

    expect(onChange).toHaveBeenCalledWith({
      cliId: 'cursor',
      model: 'cursor-model-12',
      effort: null
    })
  })

  it('echoes missing legacy CLI on trigger without polluting picker tabs with uninstalled CLIs', () => {
    const onChange = vi.fn()
    render(
      <ModelEffortPopover
        clis={SAMPLE_CLIS}
        cliId="codex"
        model="gpt-6-luna"
        effort="medium"
        onChange={onChange}
      />
    )

    const trigger = screen.getByTestId('model-effort-trigger')
    expect(trigger.textContent).toContain('Codex（本机未安装）')
    fireEvent.click(trigger)
    expect(screen.getByTestId('model-effort-missing-cli-hint').textContent).toContain('本机未安装')
    expect(screen.queryByTestId('cli-tab-codex')).toBeNull()
    expect(screen.queryByTestId('cli-tab-kiro')).toBeNull()
    expect(screen.getByTestId('cli-tab-grok')).toBeTruthy()
  })

  it('hides uninstalled CLIs in BlueprintNodeConfigForm, echoes legacy missing CLI until switched, and hides effort for Cursor', () => {
    const installedChoices = buildBlueprintModelChoices(SAMPLE_CLIS, 'grok', 'grok-4.7')
    expect(installedChoices.some((c) => c.cliId === 'codex' || c.cliId === 'kiro')).toBe(false)
    expect(installedChoices.some((c) => c.cliId === 'grok' && c.model === 'grok-4.7')).toBe(true)
    expect(installedChoices.some((c) => c.cliId === 'cursor' && c.model === 'auto')).toBe(true)

    const legacyNode: BlueprintNode = {
      nodeId: 'legacy_review',
      title: '老蓝图复审',
      nodeKind: 'ai',
      cliId: 'codex',
      model: 'gpt-6-luna',
      effort: 'medium',
      prompt: '{{input.goal}}',
      readonly: true,
      rejectPolicy: null
    }
    const blueprint: WorkflowBlueprint = {
      blueprintId: 'bp_legacy',
      groupId: 'group_development',
      name: '老蓝图',
      description: '',
      sortOrder: 0,
      isBuiltin: false,
      revision: 1,
      inputs: [],
      stages: [{ stageId: 'st_1', title: '阶段 1', nodes: [legacyNode] }],
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z'
    }

    const onAutoSave = vi.fn().mockResolvedValue(true)
    render(
      <BlueprintNodeConfigForm
        blueprint={blueprint}
        node={legacyNode}
        stageIndex={0}
        clis={SAMPLE_CLIS}
        autoSaveStatus="idle"
        canDelete={false}
        onAutoSave={onAutoSave}
        onDeleteNode={vi.fn()}
      />
    )

    const select = screen.getByTestId('node-config-model-select') as HTMLSelectElement
    const initialOptionValues = Array.from(select.options).map((o) => o.value)
    expect(initialOptionValues).toContain('codex::gpt-6-luna')
    expect(initialOptionValues.some((v) => v.startsWith('kiro::'))).toBe(false)
    expect(screen.getByTestId('node-config-cli-missing-warning')).toBeTruthy()

    // Switch to Cursor -> codex disappears immediately and effort buttons collapse to fixed hint
    fireEvent.change(select, { target: { value: 'cursor::auto' } })
    const afterOptionValues = Array.from(select.options).map((o) => o.value)
    expect(afterOptionValues.some((v) => v.startsWith('codex::'))).toBe(false)
    expect(screen.queryByTestId('node-config-cli-missing-warning')).toBeNull()
    expect(screen.getByTestId('node-config-effort-fixed-hint')).toBeTruthy()
    expect(onAutoSave).toHaveBeenCalledWith(
      expect.objectContaining({
        cliId: 'cursor',
        model: 'auto',
        effort: null
      })
    )
  })
})
