import React, { useMemo, useState } from 'react'
import { Minus, Plus, RotateCcw } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type {
  BlueprintNode,
  CliRadarEntry,
  WorkflowBlueprint,
  WorkflowCliId,
  WorkflowEffort
} from '../../../../../shared/workflow/workflow-types'
import { cliDisplayName } from './status-helpers'

type BlueprintNodeConfigFormProps = {
  blueprint: WorkflowBlueprint
  node: BlueprintNode
  stageIndex: number
  clis: CliRadarEntry[]
  saving: boolean
  onSave: (updatedNode: BlueprintNode) => Promise<boolean>
}

type ModelChoice = {
  value: string
  label: string
  cliId: Exclude<WorkflowCliId, 'shell'>
  model: string | null
}

const EFFORT_OPTIONS: { value: WorkflowEffort; label: string }[] = [
  { value: 'low', label: '轻快' },
  { value: 'medium', label: '均衡' },
  { value: 'high', label: '高深度' }
]

function buildModelChoices(
  clis: CliRadarEntry[],
  currentCliId: Exclude<WorkflowCliId, 'shell'>,
  currentModel: string | null
): ModelChoice[] {
  const choices: ModelChoice[] = []
  const seen = new Set<string>()
  const pushChoice = (cliId: Exclude<WorkflowCliId, 'shell'>, model: string | null): void => {
    const val = `${cliId}::${model ?? ''}`
    if (seen.has(val)) {
      return
    }
    seen.add(val)
    choices.push({
      value: val,
      label: model ? `${cliDisplayName(cliId)} · ${model}` : `${cliDisplayName(cliId)} · 默认模型`,
      cliId,
      model
    })
  }

  pushChoice(currentCliId, currentModel)
  for (const cli of clis) {
    if (cli.id === 'shell' || cli.id === 'custom' || !cli.adapterRegistered) {
      continue
    }
    const id = cli.id as Exclude<WorkflowCliId, 'shell'>
    if (cli.availableModels.length === 0) {
      pushChoice(id, cli.defaultModel)
    } else {
      for (const m of cli.availableModels) {
        pushChoice(id, m.id)
      }
    }
  }
  pushChoice('codex', 'gpt-6.1-sol')
  pushChoice('codex', 'gpt-5.6-sol')
  pushChoice('agy', 'Gemini 4 Neon')
  return choices
}

export function BlueprintNodeConfigForm({
  blueprint,
  node,
  stageIndex,
  clis,
  saving,
  onSave
}: BlueprintNodeConfigFormProps): React.JSX.Element {
  const [title, setTitle] = useState(node.title)
  const [nodeKind, setNodeKind] = useState<BlueprintNode['nodeKind']>(node.nodeKind)
  const [aiCliId, setAiCliId] = useState<Exclude<WorkflowCliId, 'shell'>>(
    node.nodeKind === 'ai' ? node.cliId : 'codex'
  )
  const [aiModel, setAiModel] = useState<string | null>(
    node.nodeKind === 'ai' ? node.model : 'gpt-6.1-sol'
  )
  const [aiEffort, setAiEffort] = useState<WorkflowEffort>(
    node.nodeKind === 'ai' ? node.effort : 'high'
  )
  const [aiReadonly, setAiReadonly] = useState<boolean>(
    node.nodeKind === 'ai' ? node.readonly : false
  )
  const [prompt, setPrompt] = useState<string>(
    node.nodeKind === 'ai' ? node.prompt : '{{input.goal}}'
  )
  const [command, setCommand] = useState<string>(
    node.nodeKind === 'shell' ? node.command : 'echo Workflow check passed'
  )
  const [instructions, setInstructions] = useState<string>(
    node.nodeKind === 'human_gate' ? (node.instructions ?? '') : ''
  )
  const [rejectTarget, setRejectTarget] = useState<string>(node.rejectPolicy?.targetNodeId ?? '')
  const [maxLoops, setMaxLoops] = useState<number>(node.rejectPolicy?.maxLoops ?? 2)

  const upstreamNodes = useMemo(
    () =>
      blueprint.stages
        .slice(0, stageIndex)
        .flatMap((stage) => stage.nodes.map((n) => ({ nodeId: n.nodeId, title: n.title }))),
    [blueprint.stages, stageIndex]
  )

  const modelChoices = useMemo(
    () => buildModelChoices(clis, aiCliId, aiModel),
    [clis, aiCliId, aiModel]
  )
  const currentModelValue = `${aiCliId}::${aiModel ?? ''}`

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!title.trim() || saving) {
      return
    }
    const rejectPolicy = rejectTarget
      ? { targetNodeId: rejectTarget, maxLoops: Math.max(1, Math.min(10, maxLoops)) }
      : null

    let nextNode: BlueprintNode
    if (nodeKind === 'shell') {
      nextNode = {
        nodeId: node.nodeId,
        title: title.trim(),
        nodeKind: 'shell',
        command: command.trim() || 'echo ok',
        rejectPolicy
      }
    } else if (nodeKind === 'human_gate') {
      nextNode = {
        nodeId: node.nodeId,
        title: title.trim(),
        nodeKind: 'human_gate',
        instructions: instructions.trim() || undefined,
        rejectPolicy
      }
    } else {
      nextNode = {
        nodeId: node.nodeId,
        title: title.trim(),
        nodeKind: 'ai',
        cliId: aiCliId,
        model: aiModel,
        effort: aiEffort,
        prompt: prompt.trim() || '{{input.goal}}',
        readonly: aiReadonly,
        rejectPolicy
      }
    }
    await onSave(nextNode)
  }

  return (
    <form
      data-testid="blueprint-node-config-form"
      onSubmit={(e) => void handleSubmit(e)}
      className="flex min-h-0 flex-1 flex-col justify-between gap-4"
    >
      <div className="flex flex-col gap-3.5">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-[#A1A1AA]">节点名称</span>
          <input
            type="text"
            required
            data-testid="node-config-title-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="h-9 rounded-lg border border-white/[0.1] bg-[#0B0B0D] px-3 text-xs text-[#F4F4F5] focus:border-[#38BDF8]/60 focus:outline-none"
          />
        </label>

        <div className="flex flex-col gap-1">
          <span className="text-xs text-[#A1A1AA]">节点类型</span>
          <div className="grid grid-cols-3 gap-1.5 rounded-lg border border-white/[0.08] bg-[#0B0B0D] p-1">
            {(
              [
                { kind: 'ai', label: 'AI 节点' },
                { kind: 'shell', label: '0 Token 脚本' },
                { kind: 'human_gate', label: '人工门禁' }
              ] as const
            ).map((opt) => (
              <button
                key={opt.kind}
                type="button"
                data-testid={`node-config-kind-${opt.kind}`}
                onClick={() => setNodeKind(opt.kind)}
                className={cn(
                  'rounded-md py-1.5 text-[11px] font-medium transition-colors',
                  nodeKind === opt.kind
                    ? 'bg-[#232327] text-[#F4F4F5]'
                    : 'text-[#71717A] hover:text-[#D4D4D8]'
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {nodeKind === 'ai' ? (
          <>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-[#A1A1AA]">执行模型</span>
              <select
                data-testid="node-config-model-select"
                value={currentModelValue}
                onChange={(e) => {
                  const found = modelChoices.find((c) => c.value === e.target.value)
                  if (found) {
                    setAiCliId(found.cliId)
                    setAiModel(found.model)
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

            <div className="flex flex-col gap-1">
              <span className="text-xs text-[#A1A1AA]">推理深度</span>
              <div className="grid grid-cols-3 gap-1.5">
                {EFFORT_OPTIONS.map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    data-testid={`node-config-effort-${opt.value}`}
                    onClick={() => setAiEffort(opt.value)}
                    className={cn(
                      'h-8 rounded-lg border text-xs font-medium transition-colors',
                      aiEffort === opt.value
                        ? 'border-[#38BDF8]/60 bg-[#172836] text-[#7DD3FC]'
                        : 'border-white/[0.08] bg-[#141416] text-[#A1A1AA] hover:text-[#F4F4F5]'
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between rounded-xl border border-white/[0.08] bg-[#141416] px-3 py-2.5">
              <div>
                <div className="text-xs font-medium text-[#F4F4F5]">只读隔离模式</div>
                <div className="text-[11px] text-[#71717A]">只读沙箱隔离运行，禁止修改工作区</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={aiReadonly}
                data-testid="node-config-readonly-toggle"
                onClick={() => setAiReadonly((v) => !v)}
                className={cn(
                  'relative h-5 w-9 shrink-0 rounded-full transition-colors',
                  aiReadonly ? 'bg-[#10B981]' : 'bg-[#27272A]'
                )}
              >
                <span
                  className={cn(
                    'block h-4 w-4 rounded-full bg-white transition-transform',
                    aiReadonly ? 'translate-x-4.5' : 'translate-x-0.5'
                  )}
                />
              </button>
            </div>

            <label className="flex flex-col gap-1">
              <span className="text-xs text-[#A1A1AA]">指令模板</span>
              <textarea
                rows={4}
                data-testid="node-config-prompt-textarea"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="支持 {{input.goal}}、{{prev.summary}}、{{reject.reason}} 变量"
                className="rounded-lg border border-white/[0.1] bg-[#0B0B0D] p-2.5 text-xs leading-relaxed text-[#F4F4F5] focus:border-[#38BDF8]/60 focus:outline-none"
              />
            </label>
          </>
        ) : null}

        {nodeKind === 'shell' ? (
          <label className="flex flex-col gap-1">
            <span className="text-xs text-[#A1A1AA]">0 Token 命令模板</span>
            <textarea
              rows={3}
              data-testid="node-config-command-textarea"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="输入跨平台本地校验或脚本命令"
              className="rounded-lg border border-white/[0.1] bg-[#0B0B0D] p-2.5 font-mono text-xs text-[#F4F4F5] focus:border-[#38BDF8]/60 focus:outline-none"
            />
          </label>
        ) : null}

        {nodeKind === 'human_gate' ? (
          <label className="flex flex-col gap-1">
            <span className="text-xs text-[#A1A1AA]">拍板审阅指引（可选）</span>
            <textarea
              rows={3}
              data-testid="node-config-instructions-textarea"
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="例如：请核对代码差异与单测结果，确认无误后点击放行"
              className="rounded-lg border border-white/[0.1] bg-[#0B0B0D] p-2.5 text-xs text-[#F4F4F5] focus:border-[#F59E0B]/60 focus:outline-none"
            />
          </label>
        ) : null}

        {upstreamNodes.length > 0 ? (
          <div className="flex flex-col gap-2.5 rounded-xl border border-[#EF4444]/30 bg-[#1B1012]/80 p-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-[#FCA5A5]">
              <RotateCcw size={12} aria-hidden />
              <span>打回与熔断规则</span>
            </div>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[#A1A1AA]">不通过退回至</span>
              <select
                data-testid="node-config-reject-target-select"
                value={rejectTarget}
                onChange={(e) => setRejectTarget(e.target.value)}
                className="h-8 rounded-lg border border-white/[0.1] bg-[#0B0B0D] px-2.5 text-xs text-[#F4F4F5] focus:border-[#EF4444]/50 focus:outline-none"
              >
                <option value="">不启用打回</option>
                {upstreamNodes.map((u) => (
                  <option key={u.nodeId} value={u.nodeId}>
                    退回至：{u.title}
                  </option>
                ))}
              </select>
            </label>

            {rejectTarget ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#A1A1AA]">最大打回上限</span>
                <div className="inline-flex items-center gap-2 rounded-lg border border-white/[0.1] bg-[#0B0B0D] px-1.5 py-0.5">
                  <button
                    type="button"
                    aria-label="减少打回上限"
                    onClick={() => setMaxLoops((v) => Math.max(1, v - 1))}
                    className="rounded p-1 text-[#A1A1AA] hover:bg-white/[0.08] hover:text-[#F4F4F5]"
                  >
                    <Minus size={11} />
                  </button>
                  <span
                    data-testid="node-config-max-loops-value"
                    className="min-w-6 text-center font-mono text-xs text-[#F4F4F5]"
                  >
                    {maxLoops}
                  </span>
                  <button
                    type="button"
                    aria-label="增加打回上限"
                    onClick={() => setMaxLoops((v) => Math.min(10, v + 1))}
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

      <div className="border-t border-white/[0.08] pt-3">
        <div className="mb-2 text-center text-[11px] text-[#71717A]">保存后画布自动重排</div>
        <button
          type="submit"
          disabled={!title.trim() || saving}
          data-testid="node-config-save-btn"
          className="h-9 w-full rounded-lg bg-[#10B981] text-xs font-semibold text-[#052E20] transition-colors hover:bg-[#34D399] disabled:opacity-40"
        >
          {saving ? '保存中…' : '保存节点'}
        </button>
      </div>
    </form>
  )
}
