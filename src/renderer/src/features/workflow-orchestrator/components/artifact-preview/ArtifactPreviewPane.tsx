import React, { useEffect, useRef, useState } from 'react'
import { Copy, Maximize2 } from 'lucide-react'
import { CommentMarkdownAsync } from '@/components/comment-markdown/comment-markdown-lazy'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { TypedArtifact } from '../../../../../../shared/workflow/typed-artifacts'
import { shouldResumeAutoScroll } from '../../utils/blueprint-canvas-viewport'
import {
  augmentDiffWithChangedFiles,
  hasVisibleAssetPreview,
  previewScrollTarget
} from '../../utils/artifact-preview-policy'
import { pinUnpersistedArtifact } from '../../utils/artifact-preview-staging'
import { ArtifactAssetStack } from './ArtifactAssetStack'
import {
  ArtifactReviewDialog,
  PreviewTabs,
  type PreviewPanel,
  type ReviewFocus
} from './ArtifactReviewDialog'

type ReaderState = { focus: ReviewFocus; imageIndex: number; videoIndex: number }

export function ArtifactPreviewPane({
  nodeId,
  title,
  body,
  diffContent,
  changedFiles,
  artifacts,
  outputDir,
  mediaDir,
  conflicts,
  live,
  historyReplay,
  testId,
  pulse,
  unpersisted = false
}: {
  nodeId: string
  title: string
  body: string
  diffContent: string
  changedFiles?: readonly { path: string; status?: string; isBinary?: boolean }[]
  artifacts: readonly TypedArtifact[]
  outputDir: string
  mediaDir?: string
  conflicts: readonly string[]
  live: boolean
  historyReplay: boolean
  testId: string
  pulse: string | null
  unpersisted?: boolean
}): React.JSX.Element {
  const readDir = mediaDir || outputDir
  const shownArtifacts =
    unpersisted && readDir
      ? artifacts.map((item) => pinUnpersistedArtifact(item, readDir))
      : artifacts
  const reviewDiff = augmentDiffWithChangedFiles(diffContent, changedFiles)
  const tangible = hasVisibleAssetPreview(shownArtifacts, reviewDiff)
  const [panel, setPanel] = useState<PreviewPanel>('assets')
  const [reader, setReader] = useState<ReaderState | null>(null)
  const [copied, setCopied] = useState(false)
  const stickRef = useRef(true)
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const showAssets = tangible && panel === 'assets'

  useEffect(() => {
    setPanel('assets')
    setReader(null)
    if (live && !historyReplay) {
      stickRef.current = true
    }
  }, [nodeId, live, historyReplay])

  useEffect(() => {
    const el = scrollerRef.current
    if (!el) {
      return
    }
    const target = previewScrollTarget({
      live,
      historyReplay,
      stickToBottom: stickRef.current
    })
    el.dataset.scrollAnchor = target
    if (target === 'top') {
      el.scrollTop = 0
      stickRef.current = false
      return
    }
    if (target === 'bottom') {
      el.scrollTop = el.scrollHeight
    }
  }, [live, historyReplay, nodeId, body, showAssets])

  const copyBody = (): void => {
    const write = navigator.clipboard?.writeText(body)
    if (!write) {
      return
    }
    void write.then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1200)
    })
  }

  const openReader = (focus: ReviewFocus, imageIndex = 0, videoIndex = 0): void => {
    if (focus !== 'stack') {
      setPanel('assets')
    }
    setReader({ focus, imageIndex, videoIndex })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="text-xs font-medium text-[#D4D4D8]">产物预览</div>
      <div className="flex items-center gap-2 text-[11px]">
        {outputDir ? (
          <>
            {unpersisted ? (
              <span
                data-testid="blueprint-staging-badge"
                className="shrink-0 rounded-full bg-[#F59E0B]/15 px-2 py-0.5 text-[10px] font-medium text-[#FCD34D]"
              >
                暂存预览 · 未落盘
              </span>
            ) : null}
            <span
              data-testid="blueprint-output-dir"
              title={outputDir}
              className="min-w-0 flex-1 truncate text-[#A1A1AA]"
            >
              {outputDir}
            </span>
            <button
              type="button"
              data-testid="blueprint-open-output-dir"
              className="shrink-0 rounded px-1.5 py-0.5 text-[#7DD3FC] hover:bg-white/[0.08]"
              onClick={() => {
                void window.api?.shell.openFilePath(outputDir, LOCAL_EXECUTION_HOST_ID)
              }}
            >
              打开所在文件夹
            </button>
          </>
        ) : (
          <span className="flex-1" />
        )}
        <button
          type="button"
          data-testid="blueprint-copy-output"
          aria-label="复制正文"
          title={copied ? '已复制' : '复制正文'}
          onClick={copyBody}
          className="rounded p-1 text-[#A1A1AA] hover:bg-white/[0.08] hover:text-[#F4F4F5]"
        >
          <Copy size={13} aria-hidden />
        </button>
        <button
          type="button"
          data-testid="blueprint-enlarge-output"
          aria-label="放大阅读"
          title="放大阅读"
          onClick={() => openReader('stack')}
          className="rounded p-1 text-[#A1A1AA] hover:bg-white/[0.08] hover:text-[#F4F4F5]"
        >
          <Maximize2 size={13} aria-hidden />
        </button>
      </div>
      {conflicts.map((line) => (
        <div
          key={line}
          data-testid="blueprint-output-conflict"
          className="text-[11px] text-[#FCA5A5]"
        >
          {line}
        </div>
      ))}
      {tangible ? <PreviewTabs panel={panel} onPanel={setPanel} /> : null}
      <div
        ref={scrollerRef}
        data-testid="blueprint-live-scroller"
        onScroll={(event) => {
          if (!live || historyReplay) {
            stickRef.current = false
            return
          }
          const el = event.currentTarget
          stickRef.current = shouldResumeAutoScroll(el.scrollTop, el.clientHeight, el.scrollHeight)
        }}
        className="scrollbar-sleek min-h-0 flex-1 overflow-auto"
      >
        {pulse ? (
          <div data-testid="blueprint-execution-pulse" className="mb-2 text-[11px] text-[#7DD3FC]">
            {pulse}
          </div>
        ) : null}
        <div data-testid={testId}>
          {showAssets ? (
            <ArtifactAssetStack
              variant="narrow"
              artifacts={shownArtifacts}
              diffContent={reviewDiff}
              baseDir={readDir}
              onOpenWideDiff={() => openReader('diff')}
              onOpenImages={(index) => openReader('images', index)}
              onOpenVideo={(index) => openReader('video', 0, index)}
            />
          ) : body ? (
            <div className="orca-orch-markdown rounded-xl border border-white/[0.08] bg-[#141416] p-3 text-xs">
              <CommentMarkdownAsync content={body} />
            </div>
          ) : (
            <div className="rounded-xl border border-white/[0.06] bg-[#141416]/60 p-3 text-xs text-[#71717A]">
              {live ? '等待执行器返回' : '暂无输出内容'}
            </div>
          )}
        </div>
      </div>
      {reader ? (
        <ArtifactReviewDialog
          title={title}
          body={body}
          diffContent={reviewDiff}
          artifacts={shownArtifacts}
          baseDir={readDir}
          panel={panel}
          onPanel={setPanel}
          focus={reader.focus}
          imageIndex={reader.imageIndex}
          videoIndex={reader.videoIndex}
          onClose={() => setReader(null)}
        />
      ) : null}
    </div>
  )
}
