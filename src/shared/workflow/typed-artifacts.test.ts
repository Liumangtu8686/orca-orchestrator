import { describe, expect, it } from 'vitest'
import {
  buildEdgeHandoffs,
  extractVerdict,
  highSignalSummary,
  nodeExecutorChip,
  nodeRoleLabel,
  pickArtifactPreviewMode,
  projectNodeArtifacts,
  resolveArtifactHandoff,
  summarizeArtifactCapsules
} from './typed-artifacts'

describe('typed artifacts', () => {
  const projected = projectNodeArtifacts({
    nodeId: 'draw',
    nodeTitle: '出图',
    summary: 'VERDICT: REJECT\n画面主体偏暗\n建议重绘',
    diffContent: '--- a/a.ts\n+++ b/a.ts\n+one\n-two',
    changedFiles: [{ path: 'a.ts' }],
    artifacts: [
      { name: '封面', relativePath: 'cover.png', mime: 'image/png' },
      { name: '封面2', relativePath: 'data:image/png;base64,aaa', mime: 'image/png' },
      { name: '成片', relativePath: 'clip.mp4', mime: 'video/mp4' },
      { name: '旁白', relativePath: 'voice.mp3', mime: 'audio/mpeg' },
      { name: '清单', relativePath: 'notes.json' }
    ]
  })

  it('classifies text, diff, image, audio, video, and structured artifacts', () => {
    expect(projected.map((item) => item.kind)).toEqual([
      'text',
      'code_diff',
      'image',
      'image',
      'video',
      'audio',
      'structured'
    ])
    expect(extractVerdict(projected[0]?.summary ?? '')).toBe('REJECT')
    expect(extractVerdict('VERDICT: NEEDS_INPUT: 需要确认主体')).toBe('NEEDS_INPUT')
    expect(highSignalSummary('VERDICT: PASS\n第一行\n第二行\n第三行')).toBe('第一行\n第二行')
    const capsules = summarizeArtifactCapsules(projected)
    expect(capsules.map((item) => item.label)).toEqual([
      '1 份文档',
      '±2 行改动',
      '2 张图',
      '1 段音频',
      '1 段视频',
      '1 份结构化数据'
    ])
    expect(capsules.find((item) => item.kind === 'image')?.thumbPath).toContain('data:image')
    expect(nodeRoleLabel({ nodeKind: 'shell' })).toBe('本地脚本')
    expect(nodeRoleLabel({ nodeKind: 'human_gate' })).toBe('人工门禁')
    expect(nodeRoleLabel({ nodeKind: 'ai', cliId: 'custom' })).toBe('MCP')
    expect(nodeRoleLabel({ nodeKind: 'ai', cliId: 'grok' })).toBe('AI')
    expect(nodeExecutorChip({ nodeKind: 'ai', cliId: 'grok', model: 'grok-4.6' })).toBe(
      'Grok · grok-4.6'
    )
    expect(nodeExecutorChip({ nodeKind: 'shell' })).toBe('本地脚本')
    const approved = projectNodeArtifacts({
      nodeId: 'gate',
      nodeTitle: '人工复核并放行',
      nodeKind: 'human_gate',
      summary: 'Approved'
    })
    expect(summarizeArtifactCapsules(approved).map((item) => item.label)).toEqual([])
    const withFile = projectNodeArtifacts({
      nodeId: 'gate',
      nodeTitle: '人工复核并放行',
      nodeKind: 'human_gate',
      summary: 'Approved',
      artifacts: [{ name: '纪要', relativePath: 'notes.md' }]
    })
    expect(summarizeArtifactCapsules(withFile).map((item) => item.label)).toEqual(['1 份文档'])
  })

  it('projects binary png, wav, and mp4 changes as media instead of one diff', () => {
    const projected = projectNodeArtifacts({
      nodeId: 'create_script',
      nodeTitle: '大纲与脚本生成',
      summary: '生成封面和音频',
      diffContent: [
        'Binary files /dev/null and b/demo_cover.png differ',
        'Binary files /dev/null and b/demo_audio.wav differ',
        'Binary files /dev/null and b/clip.mp4 differ',
        'Binary files /dev/null and b/payload.bin differ'
      ].join('\n'),
      changedFiles: [
        { path: 'demo_cover.png', status: 'A', isBinary: true, sizeBytes: 50715 },
        { path: 'demo_audio.wav', status: 'A', isBinary: true, sizeBytes: 88244 },
        { path: 'clip.mp4', status: 'A', isBinary: true, sizeBytes: 12 },
        { path: 'payload.bin', status: 'A', isBinary: true, sizeBytes: 4 }
      ]
    })
    expect(summarizeArtifactCapsules(projected).map((item) => item.label)).toEqual([
      '1 份文档',
      '1 份改动',
      '1 张图',
      '1 段音频',
      '1 段视频'
    ])
    expect(projected.find((item) => item.kind === 'image')?.relativePath).toBe('demo_cover.png')
    expect(projected.find((item) => item.kind === 'audio')?.relativePath).toBe('demo_audio.wav')
    expect(projected.find((item) => item.kind === 'video')?.relativePath).toBe('clip.mp4')
    expect(projected.find((item) => item.kind === 'code_diff')?.files).toEqual(['payload.bin'])
  })

  it('forwards upstream artifacts unless the next node names an input or @节点', () => {
    const open = resolveArtifactHandoff({
      fromArtifacts: projected,
      toNodes: [{ title: '下一跳', prompt: '继续处理 {{prev.summary}}' }]
    })
    expect(open.rule).toBe('默认透传上游产物')
    expect(open.artifacts).toHaveLength(projected.length)

    const filtered = resolveArtifactHandoff({
      fromArtifacts: projected,
      toNodes: [{ title: '配音', prompt: '使用 @出图\n预期输入：video, audio' }]
    })
    expect(filtered.rule).toBe('按预期输入 / @节点名 筛选')
    expect(filtered.artifacts.map((item) => item.kind)).toEqual(['video', 'audio'])

    const namedAway = resolveArtifactHandoff({
      fromArtifacts: projected,
      toNodes: [{ title: '别的', prompt: '只接 @文案节点' }]
    })
    expect(namedAway.artifacts).toHaveLength(0)

    const edges = buildEdgeHandoffs({
      edges: [{ id: 'e1', fromNodeId: 'draw', toNodeId: 'mix', fromStageIndex: 0 }],
      stages: [
        { stageIndex: 0, nodeIds: ['draw'] },
        { stageIndex: 1, nodeIds: ['mix'] }
      ],
      nodes: [
        { nodeId: 'draw', title: '出图', prompt: '' },
        { nodeId: 'mix', title: '混流', prompt: '@出图', expectedInputs: ['image'] }
      ],
      artifactsByNodeId: { draw: projected }
    })
    expect(edges.e1?.artifacts.every((item) => item.kind === 'image')).toBe(true)
    expect(pickArtifactPreviewMode(projected, '')).toBe('diff')
    expect(
      pickArtifactPreviewMode(
        projected.filter((item) => item.kind === 'video'),
        ''
      )
    ).toBe('media')
  })
})
