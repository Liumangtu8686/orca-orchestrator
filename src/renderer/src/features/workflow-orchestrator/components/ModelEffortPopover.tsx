import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight, RefreshCw, Search } from 'lucide-react'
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
import {
  cliDisplayName,
  effortMenuLabelZh,
  effortShortLabelZh,
  isInstalledRegisteredAiCli
} from './status-helpers'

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
  const [modelFilter, setModelFilter] = useState('')
  const rootRef = useRef<HTMLDivElement | null>(null)

  const installedList = useMemo(() => {
    const installed = clis.filter(isInstalledRegisteredAiCli)
    if (!onlineOnly) {
      return installed
    }
    const online = installed.filter((c) => c.online)
    return online.length > 0 ? online : installed
  }, [clis, onlineOnly])

  const currentRadarEntry = useMemo(() => clis.find((c) => c.id === cliId) ?? null, [clis, cliId])
  const isCurrentCliMissing = Boolean(
    clis.length > 0 &&
    cliId !== 'shell' &&
    cliId !== 'custom' &&
    currentRadarEntry &&
    !currentRadarEntry.installed
  )

  const list = useMemo(() => {
    if (installedList.length > 0) {
      return installedList
    }
    if (currentRadarEntry && !currentRadarEntry.installed) {
      return [currentRadarEntry]
    }
    return []
  }, [installedList, currentRadarEntry])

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
      setModelFilter('')
      return
    }
    const preferredTab =
      lockedCliId ?? (list.some((c) => c.id === cliId) ? cliId : (list[0]?.id ?? cliId))
    setSelectedCliId(preferredTab)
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
  }, [open, cliId, lockedCliId, list])

  const activeEntry = list.find((c) => c.id === (lockedCliId ?? selectedCliId)) ?? list[0]
  const currentEntry = list.find((c) => c.id === cliId) ?? currentRadarEntry ?? list[0]
  const effectiveCliId = (
    !isCurrentCliMissing && onlineOnly && currentEntry ? currentEntry.id : cliId
  ) as WorkflowCliId
  const displayModel = model || currentEntry?.defaultModel || '默认'
  const triggerEffortZh = effortShortLabelZh(effort)
  const effectiveDisabled = disabled || (list.length === 0 && !onRefreshClis)
  const fullTooltip = `${cliDisplayName(effectiveCliId)}${isCurrentCliMissing ? '（本机未安装）' : ''} · ${displayModel}${
    triggerEffortZh ? ` · ${triggerEffortZh}` : ''
  }`

  const showModelSearch = Boolean(activeEntry && activeEntry.availableModels.length > 10)
  const filteredModels = useMemo(() => {
    if (!activeEntry) {
      return []
    }
    const q = modelFilter.trim().toLowerCase()
    if (!q) {
      return activeEntry.availableModels
    }
    return activeEntry.availableModels.filter(
      (m) => m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q)
    )
  }, [activeEntry, modelFilter])
  const useScrollableList = Boolean(
    activeEntry && (activeEntry.availableModels.length > 10 || activeEntry.effortSupport === 'none')
  )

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
              isCurrentCliMissing
                ? 'bg-[#F59E0B]'
                : currentEntry?.online
                  ? 'bg-[#10B981]'
                  : 'bg-[#71717A]'
            )}
          />
        )}
        <span className="font-medium text-[#F4F4F5]">
          {clis.length === 0 && clisLoading
            ? '探测模型中…'
            : `${cliDisplayName(effectiveCliId)}${isCurrentCliMissing ? '（本机未安装）' : ''}`}
        </span>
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

      {open && !effectiveDisabled ? (
        <div
          data-testid="model-effort-popover"
          className={cn(
            'orca-orch-elevated absolute z-50 w-[280px] rounded-xl p-1.5',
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
          {isCurrentCliMissing ? (
            <div
              data-testid="model-effort-missing-cli-hint"
              className="mb-1.5 rounded-md border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-2 py-1 text-[10.5px] leading-snug text-[#FCD34D]"
            >
              当前引用的 {cliDisplayName(cliId)} 本机未安装，请选择下方已安装的执行器。
            </div>
          ) : null}
          {/* Compact Top CLI Segmented Switch + Refresh */}
          <div className="mb-1.5 flex items-center justify-between gap-1 border-b border-white/[0.08] pb-1.5">
            <div className="flex flex-1 flex-wrap items-center gap-0.5 rounded-lg bg-[#0F0F11] p-0.5">
              {list.map((entry) => {
                const active = entry.id === activeEntry?.id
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
                      setModelFilter('')
                    }}
                    className={cn(
                      'flex min-w-[64px] flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 text-[11.5px] transition-colors',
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
                    <span className="truncate">
                      {cliDisplayName(entry.id)}
                      {!entry.installed ? '（未安装）' : ''}
                    </span>
                  </button>
                )
              })}
              {list.length === 0 ? (
                <span className="px-2 py-1 text-[11px] text-[#71717A]">
                  {clisLoading ? '正在探测本机执行器…' : '本机暂无已安装的 AI 执行器'}
                </span>
              ) : null}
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

          {showModelSearch ? (
            <div className="mb-1.5 flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#0F0F11] px-2 py-1">
              <Search size={11} className="shrink-0 text-[#71717A]" aria-hidden />
              <input
                type="text"
                data-testid="model-filter-input"
                value={modelFilter}
                onChange={(e) => setModelFilter(e.target.value)}
                placeholder={`筛选 ${activeEntry ? cliDisplayName(activeEntry.id) : ''} 模型…`}
                className="min-w-0 flex-1 bg-transparent text-[11.5px] text-[#F4F4F5] placeholder:text-[#52525B] focus:outline-none"
              />
            </div>
          ) : null}

          {/* Narrow Sans-Serif Single-Column Model List with Right Cascading Effort Flyout */}
          {activeEntry ? (
            <div
              className={cn(
                'flex flex-col gap-0.5',
                useScrollableList && 'max-h-[280px] overflow-y-auto scrollbar-sleek'
              )}
            >
              {filteredModels.map((m) => {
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
                          <span className="shrink-0 text-[11px] text-[#71717A]">
                            {shownEffortZh}
                          </span>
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
              {filteredModels.length === 0 ? (
                <div className="px-2.5 py-2 text-center text-[11px] text-[#71717A]">
                  未找到匹配的模型
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
