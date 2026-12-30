import React, { useEffect, useMemo, useRef, useState } from 'react'
import { FileCode2, FileText, Loader2, ScrollText, Terminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import type { WorkflowNodeDetailResult } from '../../../../../shared/workflow/workflow-types'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import type { LiveLogLine } from '../store/orchestrator-types'
import { cleanStructuredStreamText } from '../../../../../shared/workflow/workflow-output-sanitizer'
import { CommentMarkdownAsync } from '@/components/comment-markdown/comment-markdown-lazy'
import { StructuredDiffViewer } from './StructuredDiffViewer'
import { formatBytes } from './status-helpers'

type InspectorTab = 'output' | 'diff' | 'artifacts' | 'logs'

export function nodeOutputText(detail: WorkflowNodeDetailResult | null): string {
  const summary = cleanStructuredStreamText(detail?.manifest?.summary ?? '')
  if (summary) {
    return summary
  }
  const turns = detail?.chatTurns ?? []
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const text = cleanStructuredStreamText(turns[i]?.assistantSummary ?? '')
    if (text) {
      return text
    }
  }
  return ''
}

function defaultInspectorTab(detail: WorkflowNodeDetailResult | null): InspectorTab {
  if (detail?.diff.available && detail.diff.content.trim()) {
    return 'diff'
  }
  if (nodeOutputText(detail)) {
    return 'output'
  }
  return 'logs'
}

const MAX_RENDERED_LOG_ROWS = 250

export function NodeSandboxTabs({
  runId,
  nodeId,
  detail,
  loading,
  liveLogs
}: {
  runId: string
  nodeId: string
  detail: WorkflowNodeDetailResult | null
  loading: boolean
  liveLogs: LiveLogLine[]
}): React.JSX.Element {
  const [tab, setTab] = useState<InspectorTab>('output')
  const [selectedArtifact, setSelectedArtifact] = useState<string | null>(null)
  const [showAllLogs, setShowAllLogs] = useState(false)
  const loadNodeDetail = useWorkflowOrchestratorStore((s) => s.loadNodeDetail)
  const pickedKey = useRef<string | null>(null)
  const diffReady = Boolean(detail?.diff.available && detail.diff.content.trim())
  const outputReady = Boolean(nodeOutputText(detail))
  useEffect(() => {
    const key = `${nodeId}:${diffReady ? 1 : 0}:${outputReady ? 1 : 0}`
    if (pickedKey.current === key) {
      return
    }
    pickedKey.current = key
    setTab(defaultInspectorTab(detail))
  }, [nodeId, detail, diffReady, outputReady])

  const { visibleLogs, hiddenLogCount } = useMemo(() => {
    const persistedEntries = detail?.logs.entries ?? []
    const lastPersistedTs = persistedEntries.at(-1)?.createdAt ?? ''
    const persisted = persistedEntries.map((e) => ({
      id: `p_${e.id}`,
      stream: e.stream,
      chunk: e.chunk
    }))
    const live = liveLogs
      .filter((l) => !lastPersistedTs || l.createdAt > lastPersistedTs)
      .map((l) => ({
        id: `l_${l.id}`,
        stream: l.stream,
        chunk: l.chunk
      }))
    const merged = [...persisted, ...live]
    if (showAllLogs || merged.length <= MAX_RENDERED_LOG_ROWS) {
      return { visibleLogs: merged, hiddenLogCount: 0 }
    }
    return {
      visibleLogs: merged.slice(merged.length - MAX_RENDERED_LOG_ROWS),
      hiddenLogCount: merged.length - MAX_RENDERED_LOG_ROWS
    }
  }, [detail?.logs.entries, liveLogs, showAllLogs])

  const activeArtifact = useMemo(() => {
    const list = detail?.artifactPreviews ?? []
    if (selectedArtifact) {
      return list.find((a) => a.name === selectedArtifact) ?? list[0] ?? null
    }
    return list[0] ?? null
  }, [detail?.artifactPreviews, selectedArtifact])

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-2.5">
      <div className="flex items-center gap-4 border-b border-white/[0.08]">
        <button
          type="button"
          data-testid="spotlight-tab-output"
          onClick={() => setTab('output')}
          className={cn(
            'inline-flex items-center gap-1.5 border-b-2 pb-2 text-xs font-medium transition-colors',
            tab === 'output'
              ? 'border-[#F4F4F5] text-[#F4F4F5]'
              : 'border-transparent text-[#71717A] hover:text-[#D4D4D8]'
          )}
        >
          <ScrollText className="size-3.5" />
          产出正文
        </button>
        <button
          type="button"
          data-testid="spotlight-tab-diff"
          onClick={() => setTab('diff')}
          className={cn(
            'inline-flex items-center gap-1.5 border-b-2 pb-2 text-xs font-medium transition-colors',
            tab === 'diff'
              ? 'border-[#F4F4F5] text-[#F4F4F5]'
              : 'border-transparent text-[#71717A] hover:text-[#D4D4D8]'
          )}
        >
          <FileCode2 className="size-3.5" />
          Diff 对比
        </button>
        <button
          type="button"
          onClick={() => setTab('artifacts')}
          className={cn(
            'inline-flex items-center gap-1.5 border-b-2 pb-2 text-xs font-medium transition-colors',
            tab === 'artifacts'
              ? 'border-[#F4F4F5] text-[#F4F4F5]'
              : 'border-transparent text-[#71717A] hover:text-[#D4D4D8]'
          )}
        >
          <FileText className="size-3.5" />
          产物文件 ({detail?.artifactPreviews.length ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setTab('logs')}
          className={cn(
            'inline-flex items-center gap-1.5 border-b-2 pb-2 text-xs font-medium transition-colors',
            tab === 'logs'
              ? 'border-[#F4F4F5] text-[#F4F4F5]'
              : 'border-transparent text-[#71717A] hover:text-[#D4D4D8]'
          )}
        >
          <Terminal className="size-3.5" />
          运行日志
        </button>
      </div>

      {loading && !detail ? (
        <div className="flex items-center justify-center gap-2 py-8 text-xs text-[#71717A]">
          <Loader2 className="size-4 animate-spin" />
          <span>正在按需加载沙箱详情…</span>
        </div>
      ) : tab === 'output' ? (
        nodeOutputText(detail) ? (
          <div
            data-testid="spotlight-output-body"
            className="orca-orch-markdown scrollbar-sleek max-h-[52vh] overflow-auto rounded-xl border border-white/[0.08] bg-[#0A0A0B] p-3 text-[13px] text-[#E4E4E7]"
          >
            <CommentMarkdownAsync content={nodeOutputText(detail)} />
          </div>
        ) : (
          <p className="rounded-xl border border-dashed border-white/[0.1] px-3 py-6 text-center text-xs text-[#71717A]">
            当前节点尚无产出正文
          </p>
        )
      ) : tab === 'diff' ? (
        <div className="space-y-2">
          <StructuredDiffViewer
            diffText={detail?.diff.available ? detail.diff.content : ''}
            emptyText="当前节点尚无代码 Diff 输出"
            maxContainerHeightClass="max-h-72"
          />
          {detail?.diff.hasMore ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 w-full text-xs"
              disabled={loading}
              onClick={() =>
                void loadNodeDetail(runId, nodeId, {
                  diffOffsetBytes:
                    detail.diff.offsetBytes + new TextEncoder().encode(detail.diff.content).length,
                  appendDiff: true
                })
              }
            >
              继续加载更多 Diff（已载入{' '}
              {formatBytes(new TextEncoder().encode(detail.diff.content).length)} /{' '}
              {formatBytes(detail.diff.totalBytes)}）
            </Button>
          ) : null}
        </div>
      ) : tab === 'artifacts' ? (
        <div className="space-y-2">
          {detail && detail.artifactPreviews.length > 0 ? (
            <>
              <div className="flex flex-wrap gap-1.5">
                {detail.artifactPreviews.map((art) => (
                  <button
                    key={art.name}
                    type="button"
                    onClick={() => {
                      setSelectedArtifact(art.name)
                      void loadNodeDetail(runId, nodeId, { artifactName: art.name })
                    }}
                    className={cn(
                      'rounded-md border px-2 py-1 text-2xs font-medium transition-colors',
                      activeArtifact?.name === art.name
                        ? 'border-white/25 bg-[#232327] text-[#F4F4F5]'
                        : 'border-white/[0.08] bg-[#141416] text-[#A1A1AA] hover:text-[#F4F4F5]'
                    )}
                  >
                    {art.name} · {formatBytes(art.sizeBytes)}
                  </button>
                ))}
              </div>
              {activeArtifact ? (
                <div className="rounded-xl border border-white/[0.08] bg-[#0A0A0B] p-2.5">
                  <div className="mb-1.5 flex items-center justify-between text-2xs text-[#71717A]">
                    <span className="truncate font-mono">{activeArtifact.relativePath}</span>
                    {activeArtifact.truncated ? <span>已截断预览</span> : null}
                  </div>
                  {activeArtifact.isBinary ? (
                    <p className="py-4 text-center text-xs text-[#71717A]">
                      二进制产物文件（{formatBytes(activeArtifact.sizeBytes)}），不支持文本预览
                    </p>
                  ) : (
                    <pre className="scrollbar-sleek max-h-72 overflow-auto whitespace-pre-wrap font-mono text-2xs text-[#D4D4D8]">
                      {activeArtifact.previewText ?? '（无内容）'}
                    </pre>
                  )}
                </div>
              ) : null}
            </>
          ) : (
            <p className="rounded-xl border border-dashed border-white/[0.1] px-3 py-6 text-center text-xs text-[#71717A]">
              当前节点尚未产出独立产物文件
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {hiddenLogCount > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 w-full text-2xs text-[#71717A]"
              onClick={() => setShowAllLogs(true)}
            >
              展开较早的 {hiddenLogCount} 条已载入日志
            </Button>
          ) : null}
          {visibleLogs.length > 0 ? (
            <div className="scrollbar-sleek max-h-80 space-y-1 overflow-auto rounded-xl border border-white/[0.08] bg-[#0A0A0B] p-2.5 font-mono text-2xs">
              {visibleLogs.map((entry) => (
                <div
                  key={entry.id}
                  className={cn(
                    'whitespace-pre-wrap break-all',
                    entry.stream === 'stderr' ? 'text-[#FCA5A5]' : 'text-[#D4D4D8]'
                  )}
                >
                  {entry.chunk}
                </div>
              ))}
            </div>
          ) : (
            <p className="rounded-xl border border-dashed border-white/[0.1] px-3 py-6 text-center text-xs text-[#71717A]">
              暂无运行日志
            </p>
          )}
          {detail?.logs.hasMore ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 w-full text-xs"
              disabled={loading}
              onClick={() =>
                void loadNodeDetail(runId, nodeId, {
                  logOffset: detail.logs.offset + detail.logs.entries.length,
                  appendLogs: true
                })
              }
            >
              加载更多历史日志（剩余 {detail.logs.total - detail.logs.entries.length} 条）
            </Button>
          ) : null}
        </div>
      )}
    </section>
  )
}
