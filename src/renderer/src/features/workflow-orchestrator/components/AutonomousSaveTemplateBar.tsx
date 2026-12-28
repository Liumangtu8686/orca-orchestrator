import React, { useState } from 'react'
import { ArrowUpRight, BookmarkPlus, Check, X } from 'lucide-react'
import type { WorkflowTemplateRecord } from '../../../../../shared/workflow/workflow-types'

type AutonomousSaveTemplateBarProps = {
  defaultName: string
  onSave: (name: string) => Promise<WorkflowTemplateRecord | null>
  onFineTune: (template: WorkflowTemplateRecord) => void
}

export function AutonomousSaveTemplateBar({
  defaultName,
  onSave,
  onFineTune
}: AutonomousSaveTemplateBarProps): React.JSX.Element {
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [name, setName] = useState(defaultName.slice(0, 48))
  const [savedTemplate, setSavedTemplate] = useState<WorkflowTemplateRecord | null>(null)

  const handleSave = async (): Promise<void> => {
    const trimmed = name.trim()
    if (!trimmed || saving) {
      return
    }
    setSaving(true)
    try {
      const tpl = await onSave(trimmed)
      if (tpl) {
        setSavedTemplate(tpl)
        setEditing(false)
      }
    } finally {
      setSaving(false)
    }
  }

  if (savedTemplate) {
    return (
      <div
        data-testid="autonomous-template-saved-bar"
        className="flex items-center gap-2 text-xs text-[#10B981]"
      >
        <Check size={13} aria-hidden />
        <span>已存入常用流程</span>
        <button
          type="button"
          data-testid="autonomous-finetune-template-btn"
          onClick={() => onFineTune(savedTemplate)}
          className="inline-flex items-center gap-1 rounded-lg border border-white/[0.12] bg-[#1C1C1F] px-2.5 py-1 text-xs text-[#F4F4F5] transition-colors hover:bg-[#232327]"
        >
          <span>去微调</span>
          <ArrowUpRight size={12} aria-hidden />
        </button>
      </div>
    )
  }

  if (editing) {
    return (
      <div
        data-testid="autonomous-save-template-form"
        className="flex flex-wrap items-center gap-1.5"
      >
        <input
          type="text"
          autoFocus
          data-testid="autonomous-save-template-input"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void handleSave()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              setEditing(false)
            }
          }}
          placeholder="输入流程名称…"
          className="h-7 w-52 rounded-lg border border-white/[0.12] bg-[#0A0A0B] px-2.5 text-xs text-[#F4F4F5] placeholder:text-[#71717A] focus:border-white/30 focus:outline-none"
        />
        <button
          type="button"
          data-testid="autonomous-save-template-submit"
          disabled={saving || !name.trim()}
          onClick={() => void handleSave()}
          className="orca-orch-cta inline-flex h-7 items-center rounded-lg px-2.5 text-xs disabled:opacity-40"
        >
          <span>保存</span>
        </button>
        <button
          type="button"
          onClick={() => setEditing(false)}
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[#A1A1AA] hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
          aria-label="取消保存"
        >
          <X size={12} />
        </button>
      </div>
    )
  }

  return (
    <button
      type="button"
      data-testid="autonomous-save-template-btn"
      onClick={() => {
        setName(defaultName.slice(0, 48))
        setEditing(true)
      }}
      className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-white/[0.1] bg-[#1C1C1F] px-2.5 text-xs text-[#D4D4D8] transition-colors hover:bg-[#232327] hover:text-[#F4F4F5]"
    >
      <BookmarkPlus size={12} aria-hidden />
      <span>存为常用流程</span>
    </button>
  )
}
