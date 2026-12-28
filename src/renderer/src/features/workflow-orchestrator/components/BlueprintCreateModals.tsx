import React, { useState } from 'react'
import { X } from 'lucide-react'
import type { WorkflowBlueprintGroup } from '../../../../../shared/workflow/workflow-types'

type CreateGroupModalProps = {
  onClose: () => void
  onSubmit: (name: string, description: string) => Promise<boolean>
}

export function BlueprintCreateGroupModal({
  onClose,
  onSubmit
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
      </form>
    </div>
  )
}

type CreateBlueprintModalProps = {
  groups: WorkflowBlueprintGroup[]
  defaultGroupId?: string | null
  onClose: () => void
  onSubmit: (groupId: string, name: string, description: string) => Promise<boolean>
}

export function BlueprintCreateModal({
  groups,
  defaultGroupId,
  onClose,
  onSubmit
}: CreateBlueprintModalProps): React.JSX.Element {
  const [groupId, setGroupId] = useState(defaultGroupId || groups[0]?.groupId || '')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)

  const handleSave = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!groupId || !name.trim() || saving) {
      return
    }
    setSaving(true)
    const ok = await onSubmit(groupId, name.trim(), description.trim())
    setSaving(false)
    if (ok) {
      onClose()
    }
  }

  return (
    <div
      data-testid="create-blueprint-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => void handleSave(e)}
        className="orca-orch-elevated w-full max-w-sm rounded-2xl border border-white/[0.1] bg-[#141416] p-4"
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-medium text-[#F4F4F5]">新建工作模式</h3>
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
            <span className="text-xs text-[#A1A1AA]">所属分组</span>
            <select
              data-testid="create-blueprint-group-select"
              value={groupId}
              onChange={(e) => setGroupId(e.target.value)}
              className="h-9 rounded-lg border border-white/[0.1] bg-[#0F0F11] px-3 text-xs text-[#F4F4F5] focus:border-[#10B981]/60 focus:outline-none"
            >
              {groups.map((g) => (
                <option key={g.groupId} value={g.groupId}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-xs text-[#A1A1AA]">工作模式名称</span>
            <input
              type="text"
              autoFocus
              required
              data-testid="create-blueprint-name-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：每日构建与自检流"
              className="h-9 rounded-lg border border-white/[0.1] bg-[#0F0F11] px-3 text-xs text-[#F4F4F5] placeholder:text-[#52525B] focus:border-[#10B981]/60 focus:outline-none"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-xs text-[#A1A1AA]">模式描述（可选）</span>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="创建后可点击画布节点随时编辑编排"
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
            disabled={!groupId || !name.trim() || saving}
            data-testid="create-blueprint-submit-btn"
            className="rounded-lg bg-[#10B981] px-3.5 py-1.5 text-xs font-medium text-[#06241B] hover:bg-[#34D399] disabled:opacity-40"
          >
            {saving ? '创建中…' : '创建模式'}
          </button>
        </div>
      </form>
    </div>
  )
}
