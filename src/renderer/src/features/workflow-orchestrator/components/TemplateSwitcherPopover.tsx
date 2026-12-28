import React, { useEffect, useRef, useState } from 'react'
import { BookmarkPlus, ChevronDown, Loader2, Sparkles, Trash2, X } from 'lucide-react'
import type { WorkflowTemplateRecord } from '../../../../../shared/workflow/workflow-types'

type TemplateSwitcherPopoverProps = {
  summaryText: string
  templates: WorkflowTemplateRecord[]
  canSaveCurrent: boolean
  planning: boolean
  plannerModelBadge?: string
  onOpen?: () => void
  onSelectTemplate: (template: WorkflowTemplateRecord) => void
  onSaveCurrentTemplate: (name: string) => Promise<boolean>
  onDeleteTemplate: (templateId: string) => Promise<boolean>
  onRequestAiPlan: () => void
  onCancelAiPlan: () => void
  onClearTrack?: () => void
}

/** Narrow agy-style popover anchored on the bottom-left "N 阶段 · M 节点" pill for 1-click gear shifting. */
export function TemplateSwitcherPopover({
  summaryText,
  templates,
  canSaveCurrent,
  planning,
  plannerModelBadge,
  onOpen,
  onSelectTemplate,
  onSaveCurrentTemplate,
  onDeleteTemplate,
  onRequestAiPlan,
  onCancelAiPlan,
  onClearTrack
}: TemplateSwitcherPopoverProps): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [savingForm, setSavingForm] = useState(false)
  const [templateName, setTemplateName] = useState('')
  const [saving, setSaving] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) {
      return
    }
    const onPointerDown = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false)
        setSavingForm(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setOpen(false)
        setSavingForm(false)
      }
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const handleSave = async (): Promise<void> => {
    const trimmed = templateName.trim()
    if (!trimmed || saving) {
      return
    }
    setSaving(true)
    try {
      const ok = await onSaveCurrentTemplate(trimmed)
      if (ok) {
        setTemplateName('')
        setSavingForm(false)
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        data-testid="template-switcher-trigger"
        onClick={() => {
          const next = !open
          setOpen(next)
          if (next) {
            onOpen?.()
          }
        }}
        className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/[0.08] bg-[#1C1C1F] px-2.5 text-xs text-[#D4D4D8] transition-colors hover:border-white/[0.16] hover:bg-[#232327] hover:text-[#F4F4F5]"
      >
        <span>{summaryText}</span>
        <ChevronDown size={11} className="text-[#71717A]" aria-hidden />
      </button>

      {open ? (
        <div
          data-testid="template-switcher-popover"
          className="orca-orch-spotlight absolute bottom-9 left-0 z-40 flex w-[280px] flex-col overflow-hidden rounded-xl"
        >
          <div className="flex items-center justify-between border-b border-white/[0.07] px-3 py-2">
            <span className="text-[11px] font-medium text-[#A1A1AA]">切换编排模板</span>
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                setSavingForm(false)
              }}
              className="rounded p-0.5 text-[#71717A] hover:text-[#F4F4F5]"
              aria-label="关闭模板菜单"
            >
              <X size={12} />
            </button>
          </div>

          <div className="flex max-h-[240px] flex-col gap-0.5 overflow-y-auto p-1.5 scrollbar-sleek">
            {templates.map((tpl) => {
              const nodeCount = tpl.stages.reduce((acc, s) => acc + s.nodes.length, 0)
              return (
                <div
                  key={tpl.templateId}
                  className="group flex items-center gap-1 rounded-lg px-2 py-1.5 transition-colors hover:bg-[#232327]"
                >
                  <button
                    type="button"
                    data-testid={`template-item-${tpl.templateId}`}
                    onClick={() => {
                      onSelectTemplate(tpl)
                      setOpen(false)
                    }}
                    className="flex min-w-0 flex-1 flex-col text-left"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-[#F4F4F5]">
                        {tpl.name}
                      </span>
                      {tpl.isBuiltin ? (
                        <span className="rounded bg-white/[0.06] px-1 py-0.5 text-[9.5px] text-[#71717A]">
                          内置
                        </span>
                      ) : null}
                    </div>
                    <span className="truncate text-[11px] text-[#71717A]">
                      {tpl.description || `${tpl.stages.length} 阶段 · ${nodeCount} 节点`}
                    </span>
                  </button>
                  {!tpl.isBuiltin ? (
                    <button
                      type="button"
                      data-testid={`template-delete-${tpl.templateId}`}
                      onClick={() => void onDeleteTemplate(tpl.templateId)}
                      className="rounded p-1 text-[#71717A] opacity-0 transition-opacity hover:bg-[#EF4444]/15 hover:text-[#FCA5A5] group-hover:opacity-100"
                      aria-label={`删除 ${tpl.name}`}
                    >
                      <Trash2 size={12} />
                    </button>
                  ) : null}
                </div>
              )
            })}
          </div>

          <div className="flex flex-col gap-1.5 border-t border-white/[0.07] bg-[#0F0F11] p-2">
            {savingForm ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  data-testid="template-save-name-input"
                  value={templateName}
                  onChange={(e) => setTemplateName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void handleSave()
                    }
                  }}
                  placeholder="输入模板名称…"
                  className="min-w-0 flex-1 rounded-md border border-white/[0.1] bg-[#0A0A0B] px-2 py-1 text-xs text-[#F4F4F5] placeholder:text-[#52525B] focus:border-white/25 focus:outline-none"
                  autoFocus
                />
                <button
                  type="button"
                  data-testid="template-save-confirm-btn"
                  disabled={saving || !templateName.trim()}
                  onClick={() => void handleSave()}
                  className="orca-orch-cta h-6 shrink-0 rounded-md px-2 text-[11px] disabled:opacity-35"
                >
                  保存
                </button>
              </div>
            ) : canSaveCurrent ? (
              <button
                type="button"
                data-testid="template-save-open-btn"
                onClick={() => setSavingForm(true)}
                className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs text-[#A1A1AA] transition-colors hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
              >
                <BookmarkPlus size={12} aria-hidden />
                <span>将当前轨道存为常用模板</span>
              </button>
            ) : null}

            <button
              type="button"
              data-testid="template-ai-plan-btn"
              onClick={() => {
                if (planning) {
                  onCancelAiPlan()
                } else {
                  setOpen(false)
                  onRequestAiPlan()
                }
              }}
              className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs text-[#D4D4D8] transition-colors hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
            >
              <span className="inline-flex min-w-0 items-center gap-1.5">
                {planning ? (
                  <Loader2 size={12} className="shrink-0 animate-spin text-[#A1A1AA]" aria-hidden />
                ) : (
                  <Sparkles size={12} className="shrink-0 text-[#A1A1AA]" aria-hidden />
                )}
                <span className="truncate">
                  {planning ? '正在生成编排…（点击取消）' : '✦ AI 生成 / 重排编排'}
                </span>
              </span>
              {!planning && plannerModelBadge ? (
                <span className="ml-2 max-w-[100px] shrink-0 truncate text-[10.5px] text-[#71717A]">
                  {plannerModelBadge}
                </span>
              ) : null}
            </button>

            {canSaveCurrent && !planning && onClearTrack ? (
              <div className="mt-0.5 border-t border-white/[0.07] pt-1.5">
                <button
                  type="button"
                  data-testid="template-clear-track-btn"
                  onClick={() => {
                    onClearTrack()
                    setOpen(false)
                    setSavingForm(false)
                  }}
                  className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs text-[#A1A1AA] transition-colors hover:bg-[#EF4444]/10 hover:text-[#FCA5A5]"
                >
                  <Trash2 size={12} aria-hidden />
                  <span>清空轨道</span>
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
