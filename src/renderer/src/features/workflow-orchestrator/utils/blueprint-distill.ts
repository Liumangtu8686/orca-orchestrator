import type {
  BlueprintNode,
  BlueprintStage,
  WorkflowBlueprintDefinition
} from '../../../../../shared/workflow/workflow-phase6a-types'
import type { WorkflowRunSnapshot } from '../../../../../shared/workflow/workflow-types'

function slugNodeId(raw: string, fallback: string, used: Set<string>): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/^[^a-z]+/, '')
    .slice(0, 24)
  let candidate = cleaned.length >= 2 ? cleaned : fallback
  let idx = 2
  while (used.has(candidate)) {
    candidate = `${candidate.slice(0, 24)}_${idx}`
    idx += 1
  }
  used.add(candidate)
  return candidate
}

/** Converts a completed solo/autonomous run into a valid reusable Blueprint definition. */
export function distillRunSnapshotToBlueprint(
  snapshot: WorkflowRunSnapshot,
  groupId: string
): WorkflowBlueprintDefinition {
  const usedIds = new Set<string>()
  const specById = new Map(snapshot.run.spec.nodes.map((n) => [n.nodeId, n]))
  const stages: BlueprintStage[] = []

  const autonomousSteps = (snapshot.autonomous?.steps ?? []).filter(
    (s) => s.kind === 'dispatch' && s.nodeIds.length > 0
  )

  if (autonomousSteps.length > 0) {
    autonomousSteps.forEach((step, idx) => {
      const nodes: BlueprintNode[] = []
      for (const nodeId of step.nodeIds) {
        const spec = specById.get(nodeId)
        if (!spec) {
          continue
        }
        const safeId = slugNodeId(spec.nodeId, `step_${idx + 1}`, usedIds)
        if (spec.cliId === 'shell') {
          nodes.push({
            nodeId: safeId,
            title: spec.title,
            nodeKind: 'shell',
            command: spec.prompt.trim() || 'echo ok'
          })
        } else {
          nodes.push({
            nodeId: safeId,
            title: spec.title,
            nodeKind: 'ai',
            cliId: spec.cliId,
            model: spec.model,
            effort: spec.effort,
            prompt: spec.cleanPrompt?.trim() || spec.prompt.trim() || '{{input.goal}}',
            readonly: spec.workspacePolicy === 'readonly_base'
          })
        }
      }
      if (nodes.length > 0) {
        stages.push({
          stageId: `stage_${idx + 1}`,
          title: step.title || `阶段 ${idx + 1}`,
          nodes
        })
      }
    })
  } else {
    const first = snapshot.run.spec.nodes[0]
    if (first) {
      const safeId = slugNodeId(first.nodeId, 'main_step', usedIds)
      stages.push({
        stageId: 'stage_1',
        title: '核心处理',
        nodes:
          first.cliId === 'shell'
            ? [
                {
                  nodeId: safeId,
                  title: first.title || '命令执行',
                  nodeKind: 'shell',
                  command: first.prompt.trim() || 'echo ok'
                }
              ]
            : [
                {
                  nodeId: safeId,
                  title: first.title || 'AI 执行',
                  nodeKind: 'ai',
                  cliId: first.cliId,
                  model: first.model,
                  effort: first.effort,
                  prompt: '{{input.goal}}',
                  readonly: first.workspacePolicy === 'readonly_base'
                }
              ]
      })
    }
  }

  if (stages.length === 0) {
    stages.push({
      stageId: 'stage_1',
      title: '拆解与实现',
      nodes: [
        {
          nodeId: 'implement',
          title: '核心执行',
          nodeKind: 'ai',
          cliId: 'codex',
          model: 'gpt-6.1-sol',
          effort: 'high',
          prompt: '{{input.goal}}',
          readonly: false
        }
      ]
    })
  }

  stages.push({
    stageId: `stage_${stages.length + 1}`,
    title: '人工拍板',
    nodes: [
      {
        nodeId: slugNodeId('human_review', 'gate_final', usedIds),
        title: '审阅结果并放行',
        nodeKind: 'human_gate',
        rejectPolicy: {
          targetNodeId: stages[0]!.nodes[0]!.nodeId,
          maxLoops: 2
        }
      }
    ]
  })

  return {
    groupId,
    name: `${snapshot.run.title.slice(0, 40) || '提炼工作流'}（编排模式）`,
    description: '由单聊会话提炼生成的可复用状态机工作模式',
    sortOrder: 0,
    inputs: [
      { key: 'goal', label: '任务目标', kind: 'textarea', required: true },
      { key: 'directory', label: '目标仓库（可选）', kind: 'directory', required: false }
    ],
    stages
  }
}

export function buildStarterBlueprintDefinition(
  groupId: string,
  name: string,
  description: string
): WorkflowBlueprintDefinition {
  return {
    groupId,
    name: name.trim(),
    description: description.trim() || '自定义自动布局状态机工作模式',
    sortOrder: 0,
    inputs: [
      {
        key: 'goal',
        label: '任务目标',
        kind: 'textarea',
        required: true,
        placeholder: '描述本次要达成的目标…'
      },
      {
        key: 'directory',
        label: '目标仓库（可选）',
        kind: 'directory',
        required: false,
        placeholder: '留空则无需绑定本地仓库'
      }
    ],
    stages: [
      {
        stageId: 'stage_1',
        title: '核心执行',
        nodes: [
          {
            nodeId: 'execute',
            title: '方案与实现',
            nodeKind: 'ai',
            cliId: 'codex',
            model: 'gpt-6.1-sol',
            effort: 'high',
            prompt: '{{input.goal}}\n打回意见：{{reject.reason}}',
            readonly: false
          }
        ]
      },
      {
        stageId: 'stage_2',
        title: '人工拍板',
        nodes: [
          {
            nodeId: 'approve_gate',
            title: '人工复核放行',
            nodeKind: 'human_gate',
            rejectPolicy: { targetNodeId: 'execute', maxLoops: 2 }
          }
        ]
      }
    ]
  }
}
