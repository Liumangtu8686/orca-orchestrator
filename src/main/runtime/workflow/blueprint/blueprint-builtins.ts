import type {
  BlueprintNode,
  WorkflowBlueprintDefinition
} from '#shared/workflow/workflow-phase6a-types'

function ai(
  nodeId: string,
  title: string,
  prompt: string,
  readonly = false,
  model = 'gpt-6.1-sol',
  target?: string
): BlueprintNode {
  return {
    nodeId,
    title,
    nodeKind: 'ai',
    cliId: 'codex',
    model,
    effort: model === 'gpt-6.1-sol' ? 'high' : 'medium',
    prompt,
    readonly,
    rejectPolicy: target ? { targetNodeId: target, maxLoops: 2 } : null
  }
}
function shell(nodeId: string, title: string, target?: string): BlueprintNode {
  return {
    nodeId,
    title,
    nodeKind: 'shell',
    command: 'echo Workflow receipt verified',
    rejectPolicy: target ? { targetNodeId: target, maxLoops: 2 } : null
  }
}
function gate(nodeId: string, title: string, target?: string): BlueprintNode {
  return {
    nodeId,
    title,
    nodeKind: 'human_gate',
    rejectPolicy: target ? { targetNodeId: target, maxLoops: 2 } : null
  }
}
const inputs = (label: string, directory: string): WorkflowBlueprintDefinition['inputs'] => [
  { key: 'goal', label, kind: 'textarea', required: true },
  { key: 'directory', label: directory, kind: 'directory', required: false }
]

export const BUILTIN_BLUEPRINT_GROUPS = [
  {
    groupId: 'group_development',
    name: '研发与审计',
    description: '本地研发、交叉审查与只读评估',
    sortOrder: 0
  },
  { groupId: 'group_content', name: '内容与脚本', description: '本地脚本与素材生产', sortOrder: 1 }
]
export const BUILTIN_BLUEPRINTS: (WorkflowBlueprintDefinition & { blueprintId: string })[] = [
  {
    blueprintId: 'blueprint_development',
    groupId: 'group_development',
    name: '研发迭代与交叉审查流',
    description: '实现、并行质检和人工审阅；请将回执示例替换为项目实际门禁命令。',
    sortOrder: 0,
    inputs: inputs('迭代目标', '目标仓库（可选）'),
    stages: [
      {
        stageId: 'stage_implementation',
        title: '拆解与实现',
        nodes: [ai('implement', '代码实现与单测', '{{input.goal}}\n打回意见：{{reject.reason}}')]
      },
      {
        stageId: 'stage_review',
        title: '并行质检与独立复审',
        nodes: [
          shell('local_checks', '本地门禁校验', 'implement'),
          ai(
            'independent_review',
            'Codex 独立只读复审',
            '独立复审：{{input.goal}}\n上阶段：{{prev.summary}}',
            true,
            'gpt-6.1-sol',
            'implement'
          )
        ]
      },
      {
        stageId: 'stage_approval',
        title: '人工拍板',
        nodes: [gate('approve_diff', '审阅 Diff 并放行', 'implement')]
      }
    ]
  },
  {
    blueprintId: 'blueprint_assessment',
    groupId: 'group_development',
    name: '项目只读评估流',
    description: '只读调研、人工选型和本地回执',
    sortOrder: 1,
    inputs: inputs('评估问题', '目标目录（可选）'),
    stages: [
      {
        stageId: 'stage_research',
        title: '只读调研',
        nodes: [ai('research', '只读调研与方案对比', '{{input.goal}}', true, 'gpt-5.6-sol')]
      },
      { stageId: 'stage_decision', title: '人工决策', nodes: [gate('select_plan', '人工选方案')] },
      {
        stageId: 'stage_receipt',
        title: '回执校验',
        nodes: [shell('verify_receipt', '跨平台回执验证')]
      }
    ]
  },
  {
    blueprintId: 'blueprint_content',
    groupId: 'group_content',
    name: '本地脚本与素材生产流',
    description: '脚本生成、并行校验和人工导出；格式校验命令为可编辑回执示例。',
    sortOrder: 0,
    inputs: inputs('创作主题与要求', '输出目录（可选）'),
    stages: [
      {
        stageId: 'stage_create',
        title: '创作生成',
        nodes: [
          {
            nodeId: 'create_script',
            title: '大纲与脚本生成',
            nodeKind: 'ai',
            cliId: 'agy',
            model: 'Gemini 4 Neon',
            effort: 'medium',
            prompt: '{{input.goal}}\n打回意见：{{reject.reason}}',
            readonly: false
          }
        ]
      },
      {
        stageId: 'stage_quality',
        title: '并行质检',
        nodes: [
          shell('format_check', '格式脚本校验', 'create_script'),
          ai(
            'compliance',
            '只读合规检查',
            '检查合规：{{prev.summary}}',
            true,
            'gpt-5.6-sol',
            'create_script'
          )
        ]
      },
      {
        stageId: 'stage_export',
        title: '人工放行',
        nodes: [gate('approve_export', '人工放行导出', 'create_script')]
      }
    ]
  }
]
