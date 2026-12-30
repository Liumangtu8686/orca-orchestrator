import React, { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Minus, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type {
  BlueprintNode,
  CliRadarEntry,
  WorkflowBlueprint,
  WorkflowEffort
} from '../../../../../shared/workflow/workflow-types'
import type { BlueprintAutoSaveStatus } from '../store/orchestrator-types'
import {
  buildBlueprintModelChoices,
  buildUpdatedBlueprintNode,
  toInitialNodeFormDraft,
  type BlueprintNodeFormDraft
} from '../utils/blueprint-ai-planner'
import {
  normalizeEffortForModel,
  resolveModelSupportedEfforts
} from '../../../../../shared/workflow/workflow-effort'
import { pickDefaultAiTarget } from '../utils/blueprint-distill'
import { cliDisplayName, isInstalledRegisteredAiCli } from './status-helpers'

type BlueprintNodeConfigFormProps = {
  blueprint: WorkflowBlueprint
  node: BlueprintNode
  stageIndex: number
  clis: CliRadarEntry[]
  autoSaveStatus: BlueprintAutoSaveStatus
  canDelete: boolean
  onAutoSave: (updatedNode: BlueprintNode) => Promise<boolean>
  onDeleteNode: () => void
}

const EFFORT_LABELS: Record<Exclude<WorkflowEffort, null>, string> = {
  low: '轻快',
  medium: '均衡',
  high: '高深度',
  xhigh: '超高',
  max: '极高'
}

export function BlueprintNodeConfigForm({
  blueprint,
  node,
  stageIndex,
  clis,
  autoSaveStatus,
  canDelete,
  onAutoSave,
  onDeleteNode
}: BlueprintNodeConfigFormProps): React.JSX.Element {
  const [draft, setDraft] = useState<BlueprintNodeFormDraft>(() =>
    toInitialNodeFormDraft(node, clis)
  )
  const dirtyRef = useRef(false)
  const latestDraftRef = useRef(draft)
  const latestBaseNodeRef = useRef(node)
  const onAutoSaveRef = useRef(onAutoSave)
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  latestDraftRef.current = draft
  latestBaseNodeRef.current = node
  onAutoSaveRef.current = onAutoSave

  const upstreamNodes = useMemo(
    () =>
      blueprint.stages
        .slice(0, stageIndex)
        .flatMap((stage) => stage.nodes.map((n) => ({ nodeId: n.nodeId, title: n.title }))),
    [blueprint.stages, stageIndex]
  )
  const upstreamNodeIds = useMemo(
    () => new Set(upstreamNodes.map((u) => u.nodeId)),
    [upstreamNodes]
  )
  const upstreamNodeIdsRef = useRef(upstreamNodeIds)
  upstreamNodeIdsRef.current = upstreamNodeIds

  const flushSave = (): void => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    if (!dirtyRef.current) {
      return
    }
    const nextNode = buildUpdatedBlueprintNode(
      latestBaseNodeRef.current,
      latestDraftRef.current,
      upstreamNodeIdsRef.current
    )
    dirtyRef.current = false
    if (nextNode) {
      void onAutoSaveRef.current(nextNode)
    }
  }

  const updateDraft = (patch: Partial<BlueprintNodeFormDraft>, immediate = false): void => {
    setDraft((prev) => {
      const next = { ...prev, ...patch }
      latestDraftRef.current = next
      return next
    })
    dirtyRef.current = true
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    if (immediate) {
      const nextNode = buildUpdatedBlueprintNode(
        latestBaseNodeRef.current,
        latestDraftRef.current,
        upstreamNodeIdsRef.current
      )
      dirtyRef.current = false
      if (nextNode) {
        void onAutoSaveRef.current(nextNode)
      }
      return
    }
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null
      flushSave()
    }, 350)
  }

  const handleDeleteClick = (): void => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    dirtyRef.current = false
    onDeleteNode()
  }

  useEffect(() => {
    return () => {
      flushSave()
    }
  }, [])

  const modelChoices = useMemo(
    () => buildBlueprintModelChoices(clis, draft.aiCliId, draft.aiModel),
    [clis, draft.aiCliId, draft.aiModel]
  )
  const currentModelValue = `${draft.aiCliId}::${draft.aiModel ?? ''}`
  const currentCliEntry = useMemo(
    () => clis.find((c) => c.id === draft.aiCliId) ?? null,
    [clis, draft.aiCliId]
  )
  const isCurrentCliMissing = Boolean(
    draft.nodeKind === 'ai' &&
    draft.aiCliId !== 'custom' &&
    currentCliEntry &&
    !currentCliEntry.installed
  )
  const installedFallbackTarget = useMemo(() => {
    const installed = clis.filter(isInstalledRegisteredAiCli)
    if (installed.length === 0) {
      return null
    }
    const target = pickDefaultAiTarget(installed, { readonlyRequired: draft.aiReadonly })
    const entry = installed.find((c) => c.id === target.cliId) ?? null
    const mustDisableReadonly = Boolean(
      draft.aiReadonly && entry && !entry.capabilities.readonlySupported
    )
    return { ...target, mustDisableReadonly }
  }, [clis, draft.aiReadonly])

  const supportedEffortLevels = useMemo<Exclude<WorkflowEffort, null>[]>(() => {
    if (!currentCliEntry) {
      return ['low', 'medium', 'high']
    }
    return resolveModelSupportedEfforts(currentCliEntry, draft.aiModel).filter(
      (level): level is Exclude<WorkflowEffort, null> => level !== 'max'
    )
  }, [currentCliEntry, draft.aiModel])

  return (
    <div
      data-testid="blueprint-node-config-form"
      className="flex min-h-0 flex-1 flex-col justify-between gap-4"
    >
      <div className="flex flex-col gap-3.5">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-[#A1A1AA]">节点名称</span>
          <input
            type="text"
            required
            data-testid="node-config-title-input"
            value={draft.title}
            onChange={(e) => updateDraft({ title: e.target.value })}
            onBlur={flushSave}
            className="h-9 rounded-lg border border-white/[0.1] bg-[#0B0B0D] px-3 text-xs text-[#F4F4F5] focus:border-[#38BDF8]/60 focus:outline-none"
          />
        </label>

        <div className="flex flex-col gap-1">
          <span className="text-xs text-[#A1A1AA]">执行类型</span>
          <div className="grid grid-cols-3 gap-1.5 rounded-lg border border-white/[0.08] bg-[#0B0B0D] p-1">
            {(
              [
                { kind: 'ai', label: 'AI 节点' },
                { kind: 'shell', label: '本地脚本' },
                { kind: 'human_gate', label: '人工门禁' }
              ] as const
            ).map((opt) => (
              <button
                key={opt.kind}
                type="button"
                data-testid={`node-config-kind-${opt.kind}`}
                onClick={() => updateDraft({ nodeKind: opt.kind }, true)}
                className={cn(
                  'rounded-md py-1.5 text-[11px] font-medium transition-colors',
                  draft.nodeKind === opt.kind
                    ? 'bg-[#232327] text-[#F4F4F5]'
                    : 'text-[#71717A] hover:text-[#D4D4D8]'
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {draft.nodeKind === 'ai' ? (
          <>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-[#A1A1AA]">执行模型</span>
              <select
                data-testid="node-config-model-select"
                value={currentModelValue}
                onChange={(e) => {
                  const found = modelChoices.find((c) => c.value === e.target.value)
                  if (found) {
                    const targetCli = clis.find((c) => c.id === found.cliId)
                    const nextEffort = targetCli
                      ? normalizeEffortForModel(targetCli, found.model, draft.aiEffort)
                      : draft.aiEffort
                    updateDraft(
                      { aiCliId: found.cliId, aiModel: found.model, aiEffort: nextEffort },
                      true
                    )
                  }
                }}
                className="h-9 rounded-lg border border-white/[0.1] bg-[#0B0B0D] px-2.5 text-xs text-[#F4F4F5] focus:border-[#38BDF8]/60 focus:outline-none"
              >
                {modelChoices.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>

            {isCurrentCliMissing ? (
              <div
                data-testid="node-config-cli-missing-warning"
                className="flex flex-col gap-2 rounded-lg border border-[#F59E0B]/35 bg-[#F59E0B]/10 px-2.5 py-2 text-[11px] text-[#FCD34D]"
              >
                <div className="flex items-start gap-1.5">
                  <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden />
                  <span>
                    本机未安装 {cliDisplayName(draft.aiCliId)} 工具，运行前请切换为已安装的执行器。
                  </span>
                </div>
                {installedFallbackTarget ? (
                  <button
                    type="button"
                    data-testid="node-config-switch-installed-cli-btn"
                    onClick={() =>
                      updateDraft(
                        {
                          aiCliId: installedFallbackTarget.cliId,
                          aiModel: installedFallbackTarget.model,
                          aiEffort: installedFallbackTarget.effort,
                          ...(installedFallbackTarget.mustDisableReadonly
                            ? { aiReadonly: false }
                            : {})
                        },
                        true
                      )
                    }
                    className="self-start rounded-md border border-[#F59E0B]/40 bg-[#F59E0B]/15 px-2 py-1 text-[11px] font-medium text-[#FEF3C7] transition-colors hover:bg-[#F59E0B]/25"
                  >
                    {installedFallbackTarget.mustDisableReadonly
                      ? `切换为 ${cliDisplayName(installedFallbackTarget.cliId)}（并关闭只读）`
                      : `切换为 ${cliDisplayName(installedFallbackTarget.cliId)}`}
                  </button>
                ) : null}
              </div>
            ) : null}

            <div className="flex flex-col gap-1">
              <span className="text-xs text-[#A1A1AA]">思考深度</span>
              {supportedEffortLevels.length > 0 ? (
                <div
                  className={cn(
                    'grid gap-1.5',
                    supportedEffortLevels.length >= 4 ? 'grid-cols-4' : 'grid-cols-3'
                  )}
                >
                  {supportedEffortLevels.map((level) => (
                    <button
                      key={level}
                      type="button"
                      data-testid={`node-config-effort-${level}`}
                      onClick={() => updateDraft({ aiEffort: level }, true)}
                      className={cn(
                        'h-8 rounded-lg border text-xs font-medium transition-colors',
                        draft.aiEffort === level
                          ? 'border-[#38BDF8]/60 bg-[#172836] text-[#7DD3FC]'
                          : 'border-white/[0.08] bg-[#141416] text-[#A1A1AA] hover:text-[#F4F4F5]'
                      )}
                    >
                      {EFFORT_LABELS[level]}
                    </button>
                  ))}
                </div>
              ) : (
                <div
                  data-testid="node-config-effort-fixed-hint"
                  className="rounded-lg border border-white/[0.06] bg-[#141416] px-2.5 py-2 text-[11px] text-[#71717A]"
                >
                  当前所选模型自带预设思考深度，无需单独调整。
                </div>
              )}
            </div>

            <div className="flex items-center justify-between rounded-xl border border-white/[0.08] bg-[#141416] px-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-[#F4F4F5]">只读审阅模式</div>
                <div className="text-[11px] text-[#71717A]">仅查看文件，不允许改动仓库代码</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={draft.aiReadonly}
                data-testid="node-config-readonly-toggle"
                onClick={() => updateDraft({ aiReadonly: !draft.aiReadonly }, true)}
                className={cn(
                  'relative h-5 w-9 shrink-0 rounded-full transition-colors',
                  draft.aiReadonly ? 'bg-[#10B981]' : 'bg-[#27272A]'
                )}
              >
                <span
                  className={cn(
                    'block h-4 w-4 rounded-full bg-white transition-transform',
                    draft.aiReadonly ? 'translate-x-4.5' : 'translate-x-0.5'
                  )}
                />
              </button>
            </div>

            <label className="flex flex-col gap-1">
              <span className="text-xs text-[#A1A1AA]">节点职责说明</span>
              <textarea
                rows={4}
                data-testid="node-config-prompt-textarea"
                value={draft.prompt}
                onChange={(e) => updateDraft({ prompt: e.target.value })}
                onBlur={flushSave}
                placeholder="描述该节点负责做什么。可用 {{input.goal}}、{{prev.summary}}，或用 @节点名 / 预期输入：image 指定上游产物"
                className="rounded-lg border border-white/[0.1] bg-[#0B0B0D] p-2.5 text-xs leading-relaxed text-[#F4F4F5] focus:border-[#38BDF8]/60 focus:outline-none"
              />
            </label>
          </>
        ) : null}

        {draft.nodeKind === 'shell' ? (
          <label className="flex flex-col gap-1">
            <span className="text-xs text-[#A1A1AA]">本地执行命令</span>
            <textarea
              rows={3}
              data-testid="node-config-command-textarea"
              value={draft.command}
              onChange={(e) => updateDraft({ command: e.target.value })}
              onBlur={flushSave}
              placeholder="输入跨平台本地校验或构建命令"
              className="rounded-lg border border-white/[0.1] bg-[#0B0B0D] p-2.5 font-mono text-xs text-[#F4F4F5] focus:border-[#38BDF8]/60 focus:outline-none"
            />
          </label>
        ) : null}

        {draft.nodeKind === 'human_gate' ? (
          <label className="flex flex-col gap-1">
            <span className="text-xs text-[#A1A1AA]">人工审阅指引（可选）</span>
            <textarea
              rows={3}
              data-testid="node-config-instructions-textarea"
              value={draft.instructions}
              onChange={(e) => updateDraft({ instructions: e.target.value })}
              onBlur={flushSave}
              placeholder="例如：请核对改动差异与测试结果，确认无误后点击放行"
              className="rounded-lg border border-white/[0.1] bg-[#0B0B0D] p-2.5 text-xs text-[#F4F4F5] focus:border-[#F59E0B]/60 focus:outline-none"
            />
          </label>
        ) : null}

        {upstreamNodes.length > 0 ? (
          <div className="flex flex-col gap-2.5 rounded-xl border border-white/[0.1] bg-[#141416] p-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-[#D4D4D8]">
              <RotateCcw size={12} className="text-[#A1A1AA]" aria-hidden />
              <span>不通过退回规则</span>
            </div>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[#A1A1AA]">退回目标节点</span>
              <select
                data-testid="node-config-reject-target-select"
                value={upstreamNodeIds.has(draft.rejectTarget) ? draft.rejectTarget : ''}
                onChange={(e) => updateDraft({ rejectTarget: e.target.value }, true)}
                className="h-8 rounded-lg border border-white/[0.1] bg-[#0B0B0D] px-2.5 text-xs text-[#F4F4F5] focus:border-[#38BDF8]/60 focus:outline-none"
              >
                <option value="">不退回</option>
                {upstreamNodes.map((u) => (
                  <option key={u.nodeId} value={u.nodeId}>
                    退回至：{u.title}
                  </option>
                ))}
              </select>
            </label>

            {draft.rejectTarget ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#A1A1AA]">最多退回次数</span>
                <div className="inline-flex items-center gap-2 rounded-lg border border-white/[0.1] bg-[#0B0B0D] px-1.5 py-0.5">
                  <button
                    type="button"
                    aria-label="减少最大退回次数"
                    onClick={() => updateDraft({ maxLoops: Math.max(1, draft.maxLoops - 1) }, true)}
                    className="rounded p-1 text-[#A1A1AA] hover:bg-white/[0.08] hover:text-[#F4F4F5]"
                  >
                    <Minus size={11} />
                  </button>
                  <span
                    data-testid="node-config-max-loops-value"
                    className="min-w-6 text-center font-mono text-xs text-[#F4F4F5]"
                  >
                    {draft.maxLoops}
                  </span>
                  <button
                    type="button"
                    aria-label="增加最大退回次数"
                    onClick={() =>
                      updateDraft({ maxLoops: Math.min(10, draft.maxLoops + 1) }, true)
                    }
                    className="rounded p-1 text-[#A1A1AA] hover:bg-white/[0.08] hover:text-[#F4F4F5]"
                  >
                    <Plus size={11} />
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-white/[0.08] pt-3">
        <span data-testid="node-config-autosave-hint" className="text-[11px] text-[#71717A]">
          {autoSaveStatus === 'saving'
            ? '正在自动保存…'
            : autoSaveStatus === 'error'
              ? '自动保存失败，请重试'
              : '改动会自动保存并重排画布'}
        </span>
        <button
          type="button"
          data-testid="node-config-delete-btn"
          title={
            canDelete
              ? '删除当前节点'
              : '工作模式至少保留 1 个节点；如需删除整个工作模式，请在左侧栏菜单操作'
          }
          onClick={handleDeleteClick}
          className={cn(
            'inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium transition-colors',
            canDelete
              ? 'border-[#EF4444]/30 bg-[#EF4444]/10 text-[#FCA5A5] hover:bg-[#EF4444]/20'
              : 'border-white/[0.12] bg-white/[0.04] text-[#A1A1AA] hover:border-[#F59E0B]/40 hover:text-[#FCD34D]'
          )}
        >
          <Trash2 size={11} aria-hidden />
          <span>删除节点</span>
        </button>
      </div>
    </div>
  )
}
