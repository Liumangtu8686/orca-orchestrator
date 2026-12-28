import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight, RefreshCw } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type {
  CliRadarEntry,
  WorkflowCliId,
  WorkflowEffort
} from '../../../../../shared/workflow/workflow-types'
import {
  normalizeEffortForModel,
  resolveModelSupportedEfforts
} from '../../../../../shared/workflow/workflow-effort'
import { cliDisplayName, effortMenuLabelZh, effortShortLabelZh } from './status-helpers'

const FALLBACK_CLIS: CliRadarEntry[] = [
  {
    id: 'codex',
    name: 'OpenAI Codex CLI',
    primary: true,
    installed: true,
    online: true,
    status: 'online',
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
    availableModels: [
      { id: 'gpt-6-luna', label: 'gpt-6-luna', defaultEffort: 'medium' },
      { id: 'gpt-5.6-luna', label: 'gpt-5.6-luna', defaultEffort: 'medium' }
    ],
    defaultModel: 'gpt-6-luna',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    effortSupport: 'full'
  },
  {
    id: 'kiro',
    name: 'Kiro CLI',
    primary: false,
    installed: true,
    online: true,
    status: 'online',
    command: 'kiro-cli',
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
    availableModels: [
      { id: 'auto', label: 'auto', supportedEfforts: [] },
      { id: 'claude-sonnet-4.5', label: 'claude-sonnet-4.5' },
      { id: 'claude-haiku-4.5', label: 'claude-haiku-4.5', supportedEfforts: [] }
    ],
    defaultModel: 'auto',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    effortSupport: 'model_dependent'
  },
  {
    id: 'agy',
    name: 'Antigravity CLI',
    primary: true,
    installed: true,
    online: false,
    status: 'unauthenticated',
    command: 'agy',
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
    availableModels: [
      { id: 'gemini-3.5-pro', label: 'gemini-3.5-pro' },
      { id: 'gemini-3.5-flash', label: 'gemini-3.5-flash' }
    ],
    defaultModel: 'gemini-3.5-pro',
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    effortSupport: 'full'
  }
]

type ModelEffortPopoverProps = {
  clis: CliRadarEntry[]
  clisLoading?: boolean
  onRefreshClis?: () => void
  cliId: WorkflowCliId
  model: string | null
  effort: WorkflowEffort
  disabled?: boolean
  placement?: 'up' | 'down'
  align?: 'left' | 'right'
  onlineOnly?: boolean
  prefixLabel?: string
  compactModel?: boolean
  headerHint?: string
  triggerClassName?: string
  lockedCliId?: WorkflowCliId | null
  lockedCliHint?: string
  triggerTestId?: string
  onChange: (next: { cliId: WorkflowCliId; model: string | null; effort: WorkflowEffort }) => void
}

/** agy-style narrow single-column model picker (~260px) with cascading effort flyout. */
export function ModelEffortPopover({
  clis,
  clisLoading = false,
  onRefreshClis,
  cliId,
  model,
  effort,
  disabled = false,
  placement = 'up',
  align = 'left',
  onlineOnly = false,
  prefixLabel,
  compactModel = false,
  headerHint,
  triggerClassName,
  lockedCliId = null,
  lockedCliHint,
  triggerTestId = 'model-effort-trigger',
  onChange
}: ModelEffortPopoverProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [selectedCliId, setSelectedCliId] = useState<string>(lockedCliId ?? cliId)
  const [cascadedModelId, setCascadedModelId] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)

  const list = useMemo(() => {
    const usable = clis.filter(
      (c) =>
        c.adapterRegistered && c.id !== 'shell' && c.id !== 'custom' && (!onlineOnly || c.online)
    )
    if (usable.length > 0) {
      return usable
    }
    return onlineOnly ? FALLBACK_CLIS.filter((c) => c.online) : FALLBACK_CLIS
  }, [clis, onlineOnly])

  useEffect(() => {
    if (disabled) {
      setOpen(false)
    }
  }, [disabled])

  useEffect(() => {
    if (lockedCliId) {
      setSelectedCliId(lockedCliId)
      setCascadedModelId(null)
    }
  }, [lockedCliId])

  useEffect(() => {
    if (!open) {
      setCascadedModelId(null)
      return
    }
    setSelectedCliId(lockedCliId ?? cliId)
    const onPointerDown = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, cliId, lockedCliId])

  const activeEntry = list.find((c) => c.id === (lockedCliId ?? selectedCliId)) ?? list[0]
  const currentEntry = list.find((c) => c.id === cliId) ?? list[0]
  const effectiveCliId = (onlineOnly && currentEntry ? currentEntry.id : cliId) as WorkflowCliId
  const displayModel = model || currentEntry?.defaultModel || '默认'
  const triggerEffortZh = effortShortLabelZh(effort)
  const effectiveDisabled = disabled || list.length === 0
  const fullTooltip = `${cliDisplayName(effectiveCliId)} · ${displayModel}${
    triggerEffortZh ? ` · ${triggerEffortZh}` : ''
  }`

  return (
    <div ref={rootRef} className="relative inline-flex">
      <button
        type="button"
        disabled={effectiveDisabled}
        data-testid={triggerTestId}
        title={compactModel ? fullTooltip : undefined}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'inline-flex h-7 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#1C1C1F] px-2.5 text-xs transition-colors',
          effectiveDisabled
            ? 'cursor-default text-[#71717A]'
            : 'text-[#D4D4D8] hover:border-white/[0.15] hover:bg-[#232327] hover:text-[#F4F4F5]',
          triggerClassName
        )}
      >
        {prefixLabel ? (
          <>
            <span className="text-[#71717A]">{prefixLabel}</span>
            <span className="text-[#52525B]">·</span>
          </>
        ) : compactModel ? null : (
          <span
            className={cn(
              'h-1.5 w-1.5 rounded-full',
              currentEntry?.online ? 'bg-[#10B981]' : 'bg-[#71717A]'
            )}
          />
        )}
        <span className="font-medium text-[#F4F4F5]">{cliDisplayName(effectiveCliId)}</span>
        {!compactModel ? (
          <>
            <span className="text-[#52525B]">·</span>
            <span className="max-w-[140px] truncate">{displayModel}</span>
          </>
        ) : null}
        {triggerEffortZh ? (
          <>
            <span className="text-[#52525B]">·</span>
            <span className="text-[11px] text-[#A1A1AA]">{triggerEffortZh}</span>
          </>
        ) : null}
        {!effectiveDisabled ? (
          <ChevronDown size={12} className="text-[#71717A]" aria-hidden />
        ) : null}
      </button>

      {open && !effectiveDisabled && activeEntry ? (
        <div
          data-testid="model-effort-popover"
          className={cn(
            'orca-orch-elevated absolute z-50 w-[264px] rounded-xl p-1.5',
            align === 'right' ? 'right-0' : 'left-0',
            placement === 'down' ? 'top-full mt-1.5' : 'bottom-full mb-2'
          )}
        >
          {headerHint ? (
            <div
              data-testid="model-effort-header-hint"
              className="mb-1.5 border-b border-white/[0.06] px-2 pb-1.5 pt-0.5 text-[10.5px] leading-snug text-[#71717A]"
            >
              {headerHint}
            </div>
          ) : null}
          {/* Compact Top CLI Segmented Switch + Refresh */}
          <div className="mb-1.5 flex items-center justify-between gap-1 border-b border-white/[0.08] pb-1.5">
            <div className="flex flex-1 items-center gap-0.5 rounded-lg bg-[#0F0F11] p-0.5">
              {list.map((entry) => {
                const active = entry.id === activeEntry.id
                const tabLocked = Boolean(lockedCliId && entry.id !== lockedCliId)
                return (
                  <button
                    key={entry.id}
                    type="button"
                    data-testid={`cli-tab-${entry.id}`}
                    disabled={tabLocked}
                    title={tabLocked ? lockedCliHint : undefined}
                    onClick={() => {
                      if (tabLocked) {
                        return
                      }
                      setSelectedCliId(entry.id)
                      setCascadedModelId(null)
                    }}
                    className={cn(
                      'flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 text-[11.5px] transition-colors',
                      active
                        ? 'bg-[#232327] font-medium text-[#F4F4F5]'
                        : tabLocked
                          ? 'cursor-not-allowed text-[#52525B] opacity-45'
                          : 'text-[#71717A] hover:text-[#D4D4D8]'
                    )}
                  >
                    <span
                      className={cn(
                        'h-1.5 w-1.5 shrink-0 rounded-full',
                        entry.online
                          ? 'bg-[#10B981]'
                          : entry.status === 'unauthenticated'
                            ? 'bg-[#F59E0B]'
                            : 'bg-[#52525B]'
                      )}
                    />
                    <span className="truncate">{cliDisplayName(entry.id)}</span>
                  </button>
                )
              })}
            </div>
            {onRefreshClis ? (
              <button
                type="button"
                onClick={onRefreshClis}
                disabled={clisLoading}
                title="刷新本地 CLI 与模型清单"
                aria-label="刷新模型清单"
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[#71717A] transition-colors hover:bg-[#1C1C1F] hover:text-[#F4F4F5] disabled:opacity-40"
              >
                <RefreshCw size={12} className={cn(clisLoading && 'animate-spin')} />
              </button>
            ) : null}
          </div>

          {lockedCliId && lockedCliHint ? (
            <div
              data-testid="model-effort-locked-cli-hint"
              className="mb-1.5 rounded-md bg-white/[0.03] px-2 py-1 text-[10.5px] leading-snug text-[#A1A1AA]"
            >
              {lockedCliHint}
            </div>
          ) : null}

          {/* Narrow Sans-Serif Single-Column Model List with Right Cascading Effort Flyout */}
          <div className="flex flex-col gap-0.5">
            {activeEntry.availableModels.map((m) => {
              const isSelected = cliId === activeEntry.id && displayModel === m.id
              const modelEfforts = resolveModelSupportedEfforts(activeEntry, m.id)
              const supportsEffort = modelEfforts.length > 0
              const showFlyout = supportsEffort && cascadedModelId === m.id
              const shownEffortZh = supportsEffort
                ? effortShortLabelZh(isSelected ? effort : (m.defaultEffort ?? null))
                : ''

              return (
                <div
                  key={m.id}
                  className="relative"
                  onMouseEnter={() => setCascadedModelId(supportsEffort ? m.id : null)}
                  onMouseLeave={() => setCascadedModelId((cur) => (cur === m.id ? null : cur))}
                >
                  <div
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] transition-colors',
                      isSelected || showFlyout
                        ? 'bg-[#232327] text-[#F4F4F5]'
                        : 'text-[#D4D4D8] hover:bg-[#1C1C1F]'
                    )}
                  >
                    <button
                      type="button"
                      data-testid={`model-option-${activeEntry.id}-${m.id}`}
                      onClick={() => {
                        onChange({
                          cliId: activeEntry.id as WorkflowCliId,
                          model: m.id,
                          effort: normalizeEffortForModel(activeEntry, m.id, effort)
                        })
                        setOpen(false)
                      }}
                      className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                    >
                      <span className="truncate font-sans">{m.label}</span>
                      {shownEffortZh ? (
                        <span className="shrink-0 text-[11px] text-[#71717A]">{shownEffortZh}</span>
                      ) : null}
                    </button>

                    <div className="flex shrink-0 items-center gap-1">
                      {isSelected ? <Check size={12} className="text-[#F4F4F5]" /> : null}
                      {supportsEffort ? (
                        <button
                          type="button"
                          aria-label={`选择 ${m.label} 推理强度`}
                          onClick={(e) => {
                            e.stopPropagation()
                            setCascadedModelId((cur) => (cur === m.id ? null : m.id))
                          }}
                          className="rounded p-0.5 text-[#71717A] hover:text-[#F4F4F5]"
                        >
                          <ChevronRight size={12} />
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {showFlyout ? (
                    <div
                      data-testid={`effort-submenu-${m.id}`}
                      className={cn(
                        'orca-orch-elevated absolute top-0 z-50 w-[144px] rounded-xl p-1',
                        align === 'right' ? 'right-full mr-1.5' : 'left-full ml-1.5'
                      )}
                    >
                      {/* Invisible pointer hover bridge between main list and flyout */}
                      <div
                        className={cn(
                          'absolute top-0 h-full w-2',
                          align === 'right' ? '-right-2' : '-left-2'
                        )}
                        aria-hidden
                      />
                      {([null, ...modelEfforts] as WorkflowEffort[]).map((level) => {
                        const activeEffort = isSelected && effort === level
                        return (
                          <button
                            key={level ?? 'default'}
                            type="button"
                            data-testid={`effort-option-${level ?? 'default'}`}
                            onClick={() => {
                              onChange({
                                cliId: activeEntry.id as WorkflowCliId,
                                model: m.id,
                                effort: level
                              })
                              setOpen(false)
                            }}
                            className={cn(
                              'flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors',
                              activeEffort
                                ? 'bg-[#232327] font-medium text-[#F4F4F5]'
                                : 'text-[#D4D4D8] hover:bg-[#1C1C1F]'
                            )}
                          >
                            <span>{effortMenuLabelZh(level)}</span>
                            {activeEffort ? <Check size={12} className="text-[#F4F4F5]" /> : null}
                          </button>
                        )
                      })}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        </div>
      ) : null}
    </div>
  )
}
