import React, { useState } from 'react'
import { X } from 'lucide-react'

type CreateGroupModalProps = {
  onClose: () => void
  onSubmit: (name: string, description: string) => Promise<boolean>
  onRestoreExamples?: () => void
}

export function BlueprintCreateGroupModal({
  onClose,
  onSubmit,
  onRestoreExamples
}: CreateGroupModalProps): React.JSX.Element {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)

  const handleSave = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!name.trim() || saving) {
      return
    }
    setSaving(true)
    const ok = await onSubmit(name.trim(), description.trim())
    setSaving(false)
    if (ok) {
      onClose()
    }
  }

  return (
    <div
      data-testid="create-group-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSave(e)}
        className="orca-orch-elevated w-full max-w-sm rounded-2xl border border-white/[0.1] bg-[#141416] p-4"
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-medium text-[#F4F4F5]">新建工作模式分组</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="rounded p-1 text-[#71717A] hover:bg-white/[0.08] hover:text-[#F4F4F5]"
          >
            <X size={14} />
          </button>
        </div>

        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-xs text-[#A1A1AA]">分组名称</span>
            <input
              type="text"
              autoFocus
              required
              data-testid="create-group-name-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：运维发布 / 数据清洗"
              className="h-9 rounded-lg border border-white/[0.1] bg-[#0F0F11] px-3 text-xs text-[#F4F4F5] placeholder:text-[#52525B] focus:border-[#10B981]/60 focus:outline-none"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-[#A1A1AA]">分组说明（可选）</span>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="简要描述该分组下的工作模式用途"
              className="h-9 rounded-lg border border-white/[0.1] bg-[#0F0F11] px-3 text-xs text-[#F4F4F5] placeholder:text-[#52525B] focus:border-[#10B981]/60 focus:outline-none"
            />
          </label>
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-xs text-[#A1A1AA] hover:bg-white/[0.06] hover:text-[#F4F4F5]"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={!name.trim() || saving}
            data-testid="create-group-submit-btn"
            className="rounded-lg bg-[#10B981] px-3.5 py-1.5 text-xs font-medium text-[#06241B] hover:bg-[#34D399] disabled:opacity-40"
          >
            {saving ? '创建中…' : '创建分组'}
          </button>
        </div>
        {onRestoreExamples ? (
          <div className="mt-3 border-t border-white/[0.06] pt-3 text-center">
            <button
              type="button"
              data-testid="blueprint-restore-examples-modal"
              onClick={() => {
                onRestoreExamples()
                onClose()
              }}
              className="text-xs text-[#71717A] underline-offset-2 hover:text-[#D4D4D8] hover:underline"
            >
              恢复内置示例模板
            </button>
          </div>
        ) : null}
      </form>
    </div>
  )
}
