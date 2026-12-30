/** Lightweight typed artifacts shared by canvas cards, edge handoff, and the live drawer. */

import { absorbBinaryMediaChanges } from './project-binary-media'

export const TYPED_ARTIFACT_KINDS = [
  'text',
  'structured',
  'code_diff',
  'image',
  'audio',
  'video',
  'file'
] as const

export type TypedArtifactKind = (typeof TYPED_ARTIFACT_KINDS)[number]

export type TypedArtifact = {
  id: string
  kind: TypedArtifactKind
  name: string
  path: string | null
  /** Original workspace-relative name when `path` is an absolute snapshot. */
  relativePath?: string | null
  sizeBytes?: number | null
  /** Changed paths for a `code_diff` artifact. */
  files?: readonly string[]
  mime: string | null
  summary: string
  metadata: Record<string, string | number | boolean | null>
  sourceNodeId: string
  sourceNodeTitle: string
}

export type ArtifactProjectionInput = {
  nodeId: string
  nodeTitle: string
  nodeKind?: string
  summary?: string | null
  diffContent?: string | null
  changedFiles?: readonly {
    path: string
    status?: string
    isBinary?: boolean
    sizeBytes?: number
  }[]
  artifacts?: readonly {
    name: string
    relativePath: string
    snapshotPath?: string | null
    mime?: string | null
    isBinary?: boolean
    sizeBytes?: number
  }[]
}

export type ArtifactCapsule = {
  kind: TypedArtifactKind
  label: string
  thumbPath: string | null
}

export type ArtifactPreviewMode = 'diff' | 'media' | 'files' | 'body'

export type NodeRoleLabel = 'AI' | '本地脚本' | 'MCP' | '人工门禁'

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif'])
const AUDIO_EXT = new Set(['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'])
const VIDEO_EXT = new Set(['mp4', 'webm', 'mov', 'mkv'])
const STRUCTURED_EXT = new Set(['json', 'yaml', 'yml', 'toml'])
const TEXT_EXT = new Set(['md', 'txt', 'markdown'])
const DIFF_EXT = new Set(['diff', 'patch'])
const KIND_ALIAS: Record<string, TypedArtifactKind> = {
  text: 'text',
  structured: 'structured',
  code_diff: 'code_diff',
  image: 'image',
  audio: 'audio',
  video: 'video',
  file: 'file',
  文档: 'text',
  正文: 'text',
  图片: 'image',
  图: 'image',
  音频: 'audio',
  视频: 'video',
  改动: 'code_diff',
  文件: 'file'
}

function extensionOf(path: string): string {
  const base = path.split(/[/\\]/).pop() ?? path
  const dot = base.lastIndexOf('.')
  if (dot === -1) {
    return ''
  }
  return base.slice(dot + 1).toLowerCase()
}

export function classifyArtifactKind(input: {
  name: string
  path: string
  mime?: string | null
  isBinary?: boolean
}): TypedArtifactKind {
  const mime = (input.mime ?? '').toLowerCase()
  if (mime.startsWith('image/')) {
    return 'image'
  }
  if (mime.startsWith('audio/')) {
    return 'audio'
  }
  if (mime.startsWith('video/')) {
    return 'video'
  }
  const ext = extensionOf(input.path || input.name)
  if (IMAGE_EXT.has(ext)) {
    return 'image'
  }
  if (AUDIO_EXT.has(ext)) {
    return 'audio'
  }
  if (VIDEO_EXT.has(ext)) {
    return 'video'
  }
  if (DIFF_EXT.has(ext)) {
    return 'code_diff'
  }
  if (STRUCTURED_EXT.has(ext)) {
    return 'structured'
  }
  if (TEXT_EXT.has(ext) || mime.startsWith('text/')) {
    return 'text'
  }
  return 'file'
}

export function countDiffLines(content: string): number {
  let count = 0
  for (const line of content.split('\n')) {
    const added = line.startsWith('+') && !line.startsWith('+++')
    const removed = line.startsWith('-') && !line.startsWith('---')
    if (added || removed) {
      count += 1
    }
  }
  return count
}

export function projectNodeArtifacts(input: ArtifactProjectionInput): TypedArtifact[] {
  const out: TypedArtifact[] = []
  const summary = input.summary?.trim() ?? ''
  if (summary && input.nodeKind !== 'human_gate') {
    out.push({
      id: `${input.nodeId}:text`,
      kind: 'text',
      name: '正文',
      path: null,
      mime: 'text/markdown',
      summary: summary.slice(0, 280),
      metadata: {},
      sourceNodeId: input.nodeId,
      sourceNodeTitle: input.nodeTitle
    })
  }
  const diff = input.diffContent?.trim() ?? ''
  const absorbed = absorbBinaryMediaChanges({
    diff,
    changedFiles: input.changedFiles ?? [],
    takenPaths: (input.artifacts ?? []).map((art) => art.relativePath || art.name)
  })
  const changedLines = countDiffLines(diff)
  if (changedLines > 0 || absorbed.diffPaths.length > 0) {
    out.push({
      id: `${input.nodeId}:diff`,
      kind: 'code_diff',
      name: '代码改动',
      path: absorbed.diffPaths.at(0) ?? null,
      files: absorbed.diffPaths,
      mime: 'text/x-diff',
      summary: '',
      metadata: { changedLines, fileCount: absorbed.diffPaths.length },
      sourceNodeId: input.nodeId,
      sourceNodeTitle: input.nodeTitle
    })
  }
  for (const item of absorbed.media) {
    const name = item.path.split(/[/\\]/).pop() || item.path
    out.push({
      id: `${input.nodeId}:${item.path}`,
      kind: item.kind,
      name,
      path: item.path,
      relativePath: item.path,
      sizeBytes: item.sizeBytes,
      mime: item.mime,
      summary: '',
      metadata: {},
      sourceNodeId: input.nodeId,
      sourceNodeTitle: input.nodeTitle
    })
  }
  for (const art of input.artifacts ?? []) {
    const relative = art.relativePath?.trim() || ''
    const snapshot = art.snapshotPath?.trim() || ''
    const kind = classifyArtifactKind({
      name: art.name,
      path: relative || art.name,
      mime: art.mime,
      isBinary: art.isBinary
    })
    out.push({
      id: `${input.nodeId}:${relative || art.name}`,
      kind,
      name: art.name,
      path: relative || snapshot || null,
      relativePath: relative || null,
      sizeBytes: typeof art.sizeBytes === 'number' ? art.sizeBytes : null,
      mime: art.mime ?? null,
      summary: '',
      metadata: {},
      sourceNodeId: input.nodeId,
      sourceNodeTitle: input.nodeTitle
    })
  }
  return out
}

function capsuleLabel(kind: TypedArtifactKind, count: number, changedLines: number): string {
  if (kind === 'text') {
    return `${count} 份文档`
  }
  if (kind === 'structured') {
    return `${count} 份结构化数据`
  }
  if (kind === 'code_diff') {
    return changedLines > 0 ? `±${changedLines} 行改动` : `${count} 份改动`
  }
  if (kind === 'image') {
    return `${count} 张图`
  }
  if (kind === 'audio') {
    return `${count} 段音频`
  }
  if (kind === 'video') {
    return `${count} 段视频`
  }
  return `${count} 个文件`
}

export function isDisplayableMediaPath(path: string | null): boolean {
  if (!path) {
    return false
  }
  return (
    path.startsWith('data:') ||
    path.startsWith('blob:') ||
    path.startsWith('http://') ||
    path.startsWith('https://')
  )
}

const CAPSULE_ORDER: readonly TypedArtifactKind[] = [
  'text',
  'code_diff',
  'image',
  'audio',
  'video',
  'structured',
  'file'
]

export function summarizeArtifactCapsules(artifacts: readonly TypedArtifact[]): ArtifactCapsule[] {
  const capsules: ArtifactCapsule[] = []
  for (const kind of CAPSULE_ORDER) {
    const group = artifacts.filter((item) => item.kind === kind)
    if (group.length === 0) {
      continue
    }
    let changedLines = 0
    for (const item of group) {
      const lines = item.metadata.changedLines
      if (typeof lines === 'number') {
        changedLines += lines
      }
    }
    const thumb = group.find((item) => item.kind === 'image' && isDisplayableMediaPath(item.path))
    capsules.push({
      kind,
      label: capsuleLabel(kind, group.length, changedLines),
      thumbPath: thumb?.path ?? null
    })
  }
  return capsules
}

export function extractVerdict(text: string): 'PASS' | 'REJECT' | null {
  const match = /VERDICT:\s*(PASS|REJECT)\b/i.exec(text)
  const token = match?.[1]?.toUpperCase()
  if (token === 'REJECT') {
    return 'REJECT'
  }
  if (token === 'PASS') {
    return 'PASS'
  }
  return null
}

export function highSignalSummary(text: string): string {
  const lines: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || /^VERDICT:\s*(PASS|REJECT)\b/i.test(line)) {
      continue
    }
    lines.push(line)
    if (lines.length === 2) {
      break
    }
  }
  return lines.join('\n')
}

const CLI_CHIP_NAME: Record<string, string> = {
  codex: 'Codex',
  agy: 'agy',
  kiro: 'Kiro',
  grok: 'Grok',
  cursor: 'Cursor',
  gemini: 'Gemini',
  claude: 'Claude'
}

export function nodeExecutorChip(node: {
  nodeKind: string
  cliId?: string
  model?: string | null
}): string {
  if (node.nodeKind === 'shell') {
    return '本地脚本'
  }
  if (node.nodeKind === 'human_gate') {
    return '人工门禁'
  }
  if (node.nodeKind === 'ai' && node.cliId === 'custom') {
    return 'MCP'
  }
  if (node.nodeKind !== 'ai') {
    return 'AI'
  }
  const name = (node.cliId && CLI_CHIP_NAME[node.cliId]) || node.cliId || 'AI'
  const model = node.model?.trim()
  return model ? `${name} · ${model}` : name
}

export function nodeRoleLabel(node: { nodeKind: string; cliId?: string }): NodeRoleLabel {
  if (node.nodeKind === 'shell') {
    return '本地脚本'
  }
  if (node.nodeKind === 'human_gate') {
    return '人工门禁'
  }
  if (node.nodeKind === 'ai' && node.cliId === 'custom') {
    return 'MCP'
  }
  return 'AI'
}

export function pickArtifactPreviewMode(
  artifacts: readonly TypedArtifact[],
  diffContent: string
): ArtifactPreviewMode {
  const diffLines = countDiffLines(diffContent)
  const hasDiff =
    Boolean(diffContent.trim()) && diffLines > 0
      ? true
      : artifacts.some(
          (item) => item.kind === 'code_diff' && Number(item.metadata.changedLines ?? 0) > 0
        )
  const hasMedia = artifacts.some(
    (item) => item.kind === 'image' || item.kind === 'audio' || item.kind === 'video'
  )
  if (hasMedia && !hasDiff) {
    return 'media'
  }
  if (hasDiff) {
    return 'diff'
  }
  if (hasMedia) {
    return 'media'
  }
  if (artifacts.some((item) => item.kind === 'file')) {
    return 'files'
  }
  return 'body'
}

function mentionedTitles(prompt: string): string[] {
  const titles: string[] = []
  const re = /@([^\s@,，。；;：:]+)/g
  let match = re.exec(prompt)
  while (match) {
    const title = match[1] ?? ''
    if (title && !title.startsWith('{')) {
      titles.push(title)
    }
    match = re.exec(prompt)
  }
  return titles
}

function declaredTokens(prompt: string, expectedInputs: readonly string[] | undefined): string[] {
  const tokens = [...(expectedInputs ?? [])]
  const line = /预期输入\s*[:：]\s*([^\n]+)/.exec(prompt)
  if (line?.[1]) {
    for (const part of line[1].split(/[,，]/)) {
      const token = part.trim()
      if (token) {
        tokens.push(token)
      }
    }
  }
  return tokens
}

function artifactMatchesToken(artifact: TypedArtifact, token: string): boolean {
  const kind = KIND_ALIAS[token.toLowerCase()] ?? KIND_ALIAS[token]
  if (kind) {
    return artifact.kind === kind
  }
  return artifact.name === token || artifact.sourceNodeTitle === token
}

export function resolveArtifactHandoff(args: {
  fromArtifacts: readonly TypedArtifact[]
  toNodes: readonly { title: string; prompt: string; expectedInputs?: readonly string[] }[]
}): { artifacts: TypedArtifact[]; rule: string } {
  if (args.toNodes.length === 0) {
    return { artifacts: [...args.fromArtifacts], rule: '默认透传上游产物' }
  }
  const filters = args.toNodes.map((node) => ({
    mentions: mentionedTitles(node.prompt),
    tokens: declaredTokens(node.prompt, node.expectedInputs)
  }))
  const constrained = filters.some(
    (filter) => filter.mentions.length > 0 || filter.tokens.length > 0
  )
  if (!constrained) {
    return { artifacts: [...args.fromArtifacts], rule: '默认透传上游产物' }
  }
  const kept = args.fromArtifacts.filter((artifact) =>
    filters.some((filter) => {
      if (filter.mentions.length > 0 && !filter.mentions.includes(artifact.sourceNodeTitle)) {
        return false
      }
      if (
        filter.tokens.length > 0 &&
        !filter.tokens.some((token) => artifactMatchesToken(artifact, token))
      ) {
        return false
      }
      return filter.mentions.length > 0 || filter.tokens.length > 0
    })
  )
  return { artifacts: kept, rule: '按预期输入 / @节点名 筛选' }
}

export function buildEdgeHandoffs(args: {
  edges: readonly { id: string; fromNodeId: string; toNodeId: string; fromStageIndex: number }[]
  stages: readonly { stageIndex: number; nodeIds: readonly string[] }[]
  nodes: readonly {
    nodeId: string
    title: string
    prompt: string
    expectedInputs?: readonly string[]
  }[]
  artifactsByNodeId: Readonly<Record<string, readonly TypedArtifact[]>>
}): Record<string, { artifacts: TypedArtifact[]; rule: string }> {
  const byId = new Map(args.nodes.map((node) => [node.nodeId, node]))
  const result: Record<string, { artifacts: TypedArtifact[]; rule: string }> = {}
  for (const edge of args.edges) {
    const toStage = args.stages.find((stage) => stage.stageIndex === edge.fromStageIndex + 1)
    const fromStage = args.stages.find((stage) => stage.stageIndex === edge.fromStageIndex)
    const fromIds = edge.fromNodeId.startsWith('junction_')
      ? [...(fromStage?.nodeIds ?? [])]
      : [edge.fromNodeId]
    const toIds = edge.toNodeId.startsWith('junction_')
      ? [...(toStage?.nodeIds ?? [])]
      : [edge.toNodeId]
    const fromArtifacts = fromIds.flatMap((id) => [...(args.artifactsByNodeId[id] ?? [])])
    const toNodes = toIds.flatMap((id) => {
      const node = byId.get(id)
      return node ? [node] : []
    })
    result[edge.id] = resolveArtifactHandoff({ fromArtifacts, toNodes })
  }
  return result
}
