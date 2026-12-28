import React, { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Trash2, X } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type {
  ApprovalPolicy,
  CliRadarEntry,
  NodeMcpPolicy,
  WorkflowCliId,
  WorkflowEffort,
  WorkflowSkillSummary,
  WorkspacePolicy
} from '../../../../../shared/workflow/workflow-types'
import type { DraftNodeItem } from '../store/orchestrator-types'
import { SkillTagPicker } from './SkillTagPicker'
import { cliDisplayName, effortMenuLabelZh } from './status-helpers'

const EMPTY_SKILLS: WorkflowSkillSummary[] = []

type NodeEditModalProps = {
  node: DraftNodeItem | null
  clis: CliRadarEntry[]
  projectIsGit: boolean
  sessionWorkspacePolicy?: WorkspacePolicy
  availableSkills?: WorkflowSkillSummary[]
  skillsLoading?: boolean
  onLoadSkills?: () => void
  onClose: () => void
  onSave: (patch: Partial<DraftNodeItem>) => void
  onDelete: () => void
}

function buildAdvancedSummary(args: {
  projectIsGit: boolean
  workspacePolicy?: WorkspacePolicy
  mcpPolicy: NodeMcpPolicy
  pinnedSkillsCount: number
}): string {
  const parts: string[] = []
  const isReadonly = args.projectIsGit && args.workspacePolicy === 'readonly_base'
  if (isReadonly) {
    parts.push('只读审阅')
  }
  const defaultMcp: NodeMcpPolicy = isReadonly ? 'disabled' : 'inherit'
  if (args.mcpPolicy !== defaultMcp) {
    parts.push(args.mcpPolicy === 'disabled' ? '禁用外部 MCP' : '启用外部 MCP')
  }
  if (args.pinnedSkillsCount > 0) {
    parts.push(`${args.pinnedSkillsCount} 技能`)
  }
  return parts.join(' · ')
}

function NodeAdvancedSection({
  open,
  onToggle,
  summary,
  projectIsGit,
  sessionWorkspacePolicy,
  workspacePolicy,
  mcpPolicy,
  pinnedSkills,
  availableSkills,
  skillsLoading,
  onLoadSkills,
  onWorkspaceChange,
  onMcpChange,
  onSkillsChange
}: {
  open: boolean
  onToggle: () => void
  summary: string
  projectIsGit: boolean
  sessionWorkspacePolicy?: WorkspacePolicy
  workspacePolicy?: WorkspacePolicy
  mcpPolicy: NodeMcpPolicy
  pinnedSkills: string[]
  availableSkills: WorkflowSkillSummary[]
  skillsLoading: boolean
  onLoadSkills?: () => void
  onWorkspaceChange: (policy: WorkspacePolicy, nextMcp: NodeMcpPolicy) => void
  onMcpChange: (policy: NodeMcpPolicy) => void
  onSkillsChange: (skills: string[]) => void
}): React.JSX.Element {
  return (
    <div className="rounded-xl border border-white/[0.08] bg-[#0F0F11]">
      <button
        type="button"
        data-testid="node-edit-advanced-toggle"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs text-[#A1A1AA] transition-colors hover:text-[#F4F4F5]"
      >
        <span className="inline-flex items-center gap-1.5 font-medium">
          {open ? <ChevronDown size={13} aria-hidden /> : <ChevronRight size={13} aria-hidden />}
          <span>高级设置</span>
        </span>
        {!open && summary ? (
          <span
            data-testid="node-edit-advanced-summary"
            className="truncate text-[11px] text-[#71717A]"
          >
            {summary}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          data-testid="node-edit-advanced-panel"
          className="flex flex-col gap-3 border-t border-white/[0.06] px-3 py-3"
        >
          {projectIsGit ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] text-[#71717A]">工作区策略</span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => onWorkspaceChange('isolated_worktree', 'inherit')}
                  className={cn(
                    'flex-1 rounded-lg border px-2 py-1.5 text-xs',
                    workspacePolicy !== 'readonly_base'
                      ? 'border-white/25 bg-[#232327] text-[#F4F4F5]'
                      : 'border-white/[0.08] bg-[#141416] text-[#A1A1AA]'
                  )}
                >
                  隔离沙箱
                </button>
                <button
                  type="button"
                  onClick={() => onWorkspaceChange('readonly_base', 'disabled')}
                  className={cn(
                    'flex-1 rounded-lg border px-2 py-1.5 text-xs',
                    workspacePolicy === 'readonly_base'
                      ? 'border-white/25 bg-[#232327] text-[#F4F4F5]'
                      : 'border-white/[0.08] bg-[#141416] text-[#A1A1AA]'
                  )}
                >
                  只读审阅
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#71717A]">工作区策略</span>
                <span className="rounded-md border border-white/[0.08] bg-[#141416] px-2 py-0.5 text-[11px] text-[#A1A1AA]">
                  {sessionWorkspacePolicy === 'ephemeral_dir' ? '临时目录' : '无项目'}
                </span>
              </div>
              {(sessionWorkspacePolicy ?? 'none') === 'none' ? (
                <span
                  data-testid="node-edit-no-project-hint"
                  className="text-[11px] leading-snug text-[#71717A]"
                >
                  绑定本地项目后可切换隔离沙箱 / 只读审阅
                </span>
              ) : null}
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-[#71717A]">外部 MCP</span>
            <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#141416] p-0.5 text-[11px]">
              <button
                type="button"
                data-testid="node-edit-mcp-inherit"
                onClick={() => onMcpChange('inherit')}
                className={cn(
                  'rounded-md px-2.5 py-0.5 transition-colors',
                  mcpPolicy === 'inherit'
                    ? 'bg-[#232327] text-[#F4F4F5]'
                    : 'text-[#71717A] hover:text-[#D4D4D8]'
                )}
              >
                跟随仓库
              </button>
              <button
                type="button"
                data-testid="node-edit-mcp-disabled"
                onClick={() => onMcpChange('disabled')}
                className={cn(
                  'rounded-md px-2.5 py-0.5 transition-colors',
                  mcpPolicy === 'disabled'
                    ? 'bg-[#232327] text-[#F4F4F5]'
                    : 'text-[#71717A] hover:text-[#D4D4D8]'
                )}
              >
                禁用外部
              </button>
            </div>
          </div>

          <SkillTagPicker
            selected={pinnedSkills}
            availableSkills={availableSkills}
            loading={skillsLoading}
            onOpen={onLoadSkills}
            onChange={onSkillsChange}
          />
        </div>
      ) : null}
    </div>
  )
}

export function NodeEditModal({
  node,
  clis,
  projectIsGit,
  sessionWorkspacePolicy,
  availableSkills = EMPTY_SKILLS,
  skillsLoading = false,
  onLoadSkills,
  onClose,
  onSave,
  onDelete
}: NodeEditModalProps): React.JSX.Element | null {
  const [title, setTitle] = useState('')
  const [cliId, setCliId] = useState<WorkflowCliId>('codex')
  const [model, setModel] = useState('')
  const [effort, setEffort] = useState<WorkflowEffort>(null)
  const [workspacePolicy, setWorkspacePolicy] = useState<WorkspacePolicy | undefined>(undefined)
  const [approvalPolicy, setApprovalPolicy] = useState<ApprovalPolicy>('auto')
  const [mcpPolicy, setMcpPolicy] = useState<NodeMcpPolicy>('inherit')
  const [pinnedSkills, setPinnedSkills] = useState<string[]>([])
  const [prompt, setPrompt] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)

  useEffect(() => {
    if (!node) {
      return
    }
    setTitle(node.title)
    setCliId(node.cliId)
    setModel(node.model ?? '')
    setEffort(node.effort)
    setWorkspacePolicy(node.workspacePolicy)
    setApprovalPolicy(node.approvalPolicy)
    setMcpPolicy(
      node.mcpPolicy ?? (node.workspacePolicy === 'readonly_base' ? 'disabled' : 'inherit')
    )
    setPinnedSkills(node.pinnedSkills ? [...node.pinnedSkills] : [])
    setPrompt(node.prompt)
    setAdvancedOpen(false)
  }, [node])

  useEffect(() => {
    if (!node) {
      return
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [node, onClose])

  if (!node) {
    return null
  }

  const cliEntries = clis.filter((c) => c.adapterRegistered)
  const baseAiClis: WorkflowCliId[] =
    cliEntries.length > 0
      ? (cliEntries.map((c) => c.id) as WorkflowCliId[])
      : ['codex', 'kiro', 'agy']
  const selectableClis: WorkflowCliId[] = [...baseAiClis.filter((id) => id !== 'shell'), 'shell']
  const isShell = cliId === 'shell'
  const currentCliMeta = clis.find((c) => c.id === cliId)
  const presetModels = currentCliMeta?.availableModels ?? []
  const currentModelMeta = presetModels.find((m) => m.id === model)
  const supportedEfforts =
    isShell || (cliId === 'kiro' && model === 'auto')
      ? []
      : (currentModelMeta?.supportedEfforts ??
        currentCliMeta?.supportedEfforts ?? ['low', 'medium', 'high', 'xhigh', 'max'])

  const advancedSummary = buildAdvancedSummary({
    projectIsGit,
    workspacePolicy,
    mcpPolicy,
    pinnedSkillsCount: pinnedSkills.length
  })

  const handleSave = (): void => {
    const validEffort = !isShell && effort && supportedEfforts.includes(effort) ? effort : null
    onSave({
      title: title.trim() || node.title,
      cliId,
      model: isShell ? null : model.trim() || null,
      effort: validEffort,
      workspacePolicy:
        isShell && workspacePolicy === 'readonly_base' ? 'isolated_worktree' : workspacePolicy,
      approvalPolicy,
      mcpPolicy: isShell ? undefined : mcpPolicy,
      pinnedSkills: isShell ? [] : pinnedSkills,
      prompt: isShell ? prompt.trim() || 'pnpm test' : prompt
    })
    onClose()
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose()
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        data-testid="node-edit-modal"
        className="orca-orch-spotlight flex w-full max-w-[480px] flex-col overflow-hidden rounded-2xl"
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
          <span className="text-[13.5px] font-medium text-[#F4F4F5]">节点配置</span>
          <div className="flex items-center gap-1.5">
            <span className="rounded border border-white/[0.08] bg-[#1C1C1F] px-1.5 py-0.5 font-mono text-[10px] text-[#71717A]">
              Esc
            </span>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 text-[#A1A1AA] hover:bg-[#232327] hover:text-[#F4F4F5]"
              aria-label="关闭"
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="flex max-h-[72vh] flex-col gap-3.5 overflow-y-auto p-4 scrollbar-sleek">
          {/* Core 1: Engine / Model / Effort */}
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-col gap-1.5">
              <span className="text-[11px] text-[#71717A]">模型选择</span>
              <div className="flex flex-wrap gap-1.5">
                {selectableClis.map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setCliId(id)
                      if (id === 'shell') {
                        setModel('')
                        setEffort(null)
                        if (workspacePolicy === 'readonly_base') {
                          setWorkspacePolicy('isolated_worktree')
                        }
                        if (!prompt.trim()) {
                          setPrompt('pnpm test')
                        }
                        return
                      }
                      const nextMeta = clis.find((c) => c.id === id)
                      const nextModel = nextMeta?.defaultModel ?? ''
                      setModel(nextModel)
                      const nextModelMeta = nextMeta?.availableModels.find(
                        (m) => m.id === nextModel
                      )
                      const nextAllowed =
                        id === 'kiro' && nextModel === 'auto'
                          ? []
                          : (nextModelMeta?.supportedEfforts ?? nextMeta?.supportedEfforts ?? [])
                      if (!effort || !nextAllowed.includes(effort)) {
                        setEffort(nextModelMeta?.defaultEffort ?? null)
                      }
                    }}
                    className={cn(
                      'rounded-lg border px-2.5 py-1.5 text-xs transition-colors',
                      cliId === id
                        ? 'border-white/25 bg-[#232327] font-medium text-[#F4F4F5]'
                        : 'border-white/[0.08] bg-[#141416] text-[#A1A1AA] hover:text-[#F4F4F5]'
                    )}
                  >
                    {id === 'shell' ? '⚙ 命令 · 0 Token' : cliDisplayName(id)}
                  </button>
                ))}
              </div>
            </div>

            {!isShell && presetModels.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {presetModels.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setModel(m.id)
                      const allowed =
                        cliId === 'kiro' && m.id === 'auto'
                          ? []
                          : (m.supportedEfforts ?? currentCliMeta?.supportedEfforts ?? [])
                      if (!effort || !allowed.includes(effort)) {
                        setEffort(m.defaultEffort ?? null)
                      }
                    }}
                    className={cn(
                      'rounded-lg border px-2.5 py-1 text-xs transition-colors',
                      model === m.id
                        ? 'border-white/25 bg-[#232327] font-medium text-[#F4F4F5]'
                        : 'border-white/[0.08] bg-[#0F0F11] text-[#A1A1AA] hover:text-[#F4F4F5]'
                    )}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            ) : null}

            {!isShell && supportedEfforts.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {([null, ...supportedEfforts] as WorkflowEffort[]).map((lv) => (
                  <button
                    key={lv ?? 'default'}
                    type="button"
                    onClick={() => setEffort(lv)}
                    className={cn(
                      'rounded-md border px-2.5 py-1 text-[11.5px] transition-colors',
                      effort === lv
                        ? 'border-white/25 bg-[#232327] text-[#F4F4F5]'
                        : 'border-white/[0.08] bg-[#0F0F11] text-[#A1A1AA] hover:text-[#F4F4F5]'
                    )}
                  >
                    {effortMenuLabelZh(lv)}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {/* Core 2: Title & Task Prompt */}
          <div className="flex flex-col gap-2.5">
            <label className="flex flex-col gap-1.5">
              <span className="text-[11px] text-[#71717A]">节点标题</span>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="rounded-lg border border-white/[0.08] bg-[#0A0A0B] px-3 py-2 text-xs text-[#F4F4F5] focus:border-white/25 focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[11px] text-[#71717A]">
                {isShell ? '执行命令（支持多行脚本）' : '任务说明（可选）'}
              </span>
              <textarea
                rows={isShell ? 4 : 3}
                data-testid={isShell ? 'node-edit-shell-command' : 'node-edit-prompt'}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder={isShell ? 'pnpm test && tsc --noEmit' : '补充该节点的聚焦目标或约束…'}
                className={cn(
                  'resize-none rounded-lg border border-white/[0.08] bg-[#0A0A0B] p-2.5 text-xs text-[#F4F4F5] placeholder:text-[#52525B] focus:border-white/25 focus:outline-none',
                  isShell && 'font-mono'
                )}
              />
            </label>
          </div>

          {/* Core 3: Flow Control */}
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] text-[#71717A]">流转方式</span>
            <div className="flex gap-1.5">
              {(
                [
                  { id: 'auto', label: '自动继续' },
                  { id: 'after_run', label: '跑完暂停' }
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setApprovalPolicy(opt.id)}
                  className={cn(
                    'flex-1 rounded-lg border px-2 py-1.5 text-xs transition-colors',
                    approvalPolicy === opt.id
                      ? 'border-white/25 bg-[#232327] text-[#F4F4F5]'
                      : 'border-white/[0.08] bg-[#141416] text-[#A1A1AA] hover:text-[#F4F4F5]'
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Collapsed Advanced Settings (AI nodes only) */}
          {!isShell ? (
            <NodeAdvancedSection
              open={advancedOpen}
              onToggle={() => setAdvancedOpen((v) => !v)}
              summary={advancedSummary}
              projectIsGit={projectIsGit}
              sessionWorkspacePolicy={sessionWorkspacePolicy}
              workspacePolicy={workspacePolicy}
              mcpPolicy={mcpPolicy}
              pinnedSkills={pinnedSkills}
              availableSkills={availableSkills}
              skillsLoading={skillsLoading}
              onLoadSkills={onLoadSkills}
              onWorkspaceChange={(policy, nextMcp) => {
                setWorkspacePolicy(policy)
                setMcpPolicy(nextMcp)
              }}
              onMcpChange={setMcpPolicy}
              onSkillsChange={setPinnedSkills}
            />
          ) : null}
        </div>

        <div className="flex items-center justify-between border-t border-white/[0.08] bg-[#0F0F11] px-4 py-3">
          <button
            type="button"
            onClick={() => {
              onDelete()
              onClose()
            }}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-[#A1A1AA] transition-colors hover:bg-[#EF4444]/10 hover:text-[#FCA5A5]"
          >
            <Trash2 size={12} />
            <span>移除节点</span>
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-white/[0.08] bg-[#1C1C1F] px-3 py-1.5 text-xs text-[#D4D4D8] hover:bg-[#232327]"
            >
              取消
            </button>
            <button
              type="button"
              data-testid="node-edit-save-btn"
              onClick={handleSave}
              className="orca-orch-cta rounded-lg px-3.5 py-1.5 text-xs"
            >
              保存
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
