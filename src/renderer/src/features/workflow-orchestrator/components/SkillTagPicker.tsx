import React, { useMemo, useState } from 'react'
import { Check, Plus, Search, Sparkles, X } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { WorkflowSkillSummary } from '../../../../../shared/workflow/workflow-types'

type SkillTagPickerProps = {
  selected: string[]
  availableSkills: WorkflowSkillSummary[]
  loading?: boolean
  onOpen?: () => void
  onChange: (next: string[]) => void
}

function sourceBadgeLabel(kind: WorkflowSkillSummary['sourceKind']): string {
  switch (kind) {
    case 'repo':
      return '项目'
    case 'home':
      return '全局'
    case 'plugin':
      return '插件'
    case 'bundled':
      return '内置'
  }
}

/** Discreet inline "+ 指定技能" tag picker inside NodeEditModal (hidden for shell nodes). */
export function SkillTagPicker({
  selected,
  availableSkills,
  loading = false,
  onOpen,
  onChange
}: SkillTagPickerProps): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) {
      return availableSkills.slice(0, 24)
    }
    return availableSkills
      .filter(
        (s) =>
          s.name.toLowerCase().includes(q) || (s.description?.toLowerCase().includes(q) ?? false)
      )
      .slice(0, 24)
  }, [availableSkills, query])

  const selectedLower = useMemo(
    () => new Set(selected.map((name) => name.toLowerCase())),
    [selected]
  )

  const toggleSkill = (name: string): void => {
    const lower = name.toLowerCase()
    if (selectedLower.has(lower)) {
      onChange(selected.filter((item) => item.toLowerCase() !== lower))
    } else if (selected.length < 12) {
      onChange([...selected, name])
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-[#71717A]">指定技能（可选）</span>
        <button
          type="button"
          data-testid="node-edit-skills-toggle"
          onClick={() => {
            const next = !expanded
            setExpanded(next)
            if (next) {
              onOpen?.()
            }
          }}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[#A1A1AA] transition-colors hover:bg-[#1C1C1F] hover:text-[#F4F4F5]"
        >
          <Plus size={11} aria-hidden />
          <span>{expanded ? '收起列表' : '指定技能'}</span>
        </button>
      </div>

      {selected.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {selected.map((name) => (
            <span
              key={name}
              className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#1C1C1F] px-2 py-0.5 text-[11px] text-[#E4E4E7]"
            >
              <Sparkles size={10} className="text-[#A1A1AA]" aria-hidden />
              <span className="max-w-[160px] truncate">{name}</span>
              <button
                type="button"
                onClick={() => toggleSkill(name)}
                className="text-[#71717A] hover:text-[#F4F4F5]"
                aria-label={`移除技能 ${name}`}
              >
                <X size={10} />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {expanded ? (
        <div
          data-testid="node-edit-skills-picker"
          className="flex flex-col gap-1.5 rounded-lg border border-white/[0.08] bg-[#0A0A0B] p-2"
        >
          <div className="flex items-center gap-1.5 rounded-md border border-white/[0.06] bg-[#141416] px-2 py-1">
            <Search size={11} className="shrink-0 text-[#71717A]" aria-hidden />
            <input
              type="text"
              data-testid="node-edit-skills-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索已安装技能…"
              className="w-full bg-transparent text-xs text-[#F4F4F5] placeholder:text-[#52525B] focus:outline-none"
            />
          </div>

          <div className="flex max-h-[140px] flex-col gap-0.5 overflow-y-auto scrollbar-sleek">
            {loading && availableSkills.length === 0 ? (
              <span className="px-2 py-2 text-[11px] text-[#71717A]">正在读取本机技能目录…</span>
            ) : filtered.length === 0 ? (
              <span className="px-2 py-2 text-[11px] text-[#71717A]">未匹配到已安装技能</span>
            ) : (
              filtered.map((skill) => {
                const picked = selectedLower.has(skill.name.toLowerCase())
                return (
                  <button
                    key={skill.id}
                    type="button"
                    data-testid={`skill-option-${skill.name}`}
                    onClick={() => toggleSkill(skill.name)}
                    className={cn(
                      'flex w-full items-start justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors',
                      picked ? 'bg-[#232327] text-[#F4F4F5]' : 'text-[#D4D4D8] hover:bg-[#141416]'
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium">{skill.name}</span>
                        <span className="shrink-0 rounded bg-white/[0.06] px-1 py-0.5 text-[9.5px] text-[#71717A]">
                          {sourceBadgeLabel(skill.sourceKind)}
                        </span>
                      </div>
                      {skill.description ? (
                        <div className="mt-0.5 truncate text-[10.5px] text-[#71717A]">
                          {skill.description}
                        </div>
                      ) : null}
                    </div>
                    {picked ? <Check size={12} className="mt-0.5 shrink-0 text-[#F4F4F5]" /> : null}
                  </button>
                )
              })
            )}
          </div>
        </div>
      ) : null}
    </div>
  )
}
