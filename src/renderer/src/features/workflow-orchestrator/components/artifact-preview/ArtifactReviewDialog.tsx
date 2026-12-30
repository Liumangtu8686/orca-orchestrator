import React, { useState } from 'react'
import { X } from 'lucide-react'
import { CommentMarkdownAsync } from '@/components/comment-markdown/comment-markdown-lazy'
import type { TypedArtifact } from '../../../../../../shared/workflow/typed-artifacts'
import { groupPreviewAssets, hasVisibleAssetPreview } from '../../utils/artifact-preview-policy'
import { ArtifactAssetStack } from './ArtifactAssetStack'
import { ImageLightbox } from './ImageAssets'
import { VideoTheater } from './VideoAssets'
import { WideDiffReview } from './WideDiffReview'

export type ReviewFocus = 'stack' | 'diff' | 'images' | 'video'
export type PreviewPanel = 'assets' | 'body'

export function ArtifactReviewDialog({
  title,
  body,
  diffContent,
  artifacts,
  baseDir,
  panel,
  onPanel,
  focus,
  imageIndex,
  videoIndex,
  onClose
}: {
  title: string
  body: string
  diffContent: string
  artifacts: readonly TypedArtifact[]
  baseDir: string
  panel: PreviewPanel
  onPanel: (panel: PreviewPanel) => void
  focus: ReviewFocus
  imageIndex: number
  videoIndex: number
  onClose: () => void
}): React.JSX.Element {
  const tangible = hasVisibleAssetPreview(artifacts, diffContent)
  const groups = groupPreviewAssets(artifacts)
  const [focusState, setFocusState] = useState(focus)
  const [imageAt, setImageAt] = useState(imageIndex)
  const [videoAt, setVideoAt] = useState(videoIndex)
  const view = panel === 'body' ? 'body' : focusState
  return (
    <div
      role="dialog"
      aria-label="放大阅读"
      data-testid="blueprint-output-reader"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6"
      onClick={onClose}
    >
      <div
        className="flex max-h-[82vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-white/[0.1] bg-[#0F0F11] p-5"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between gap-3">
          <span className="truncate text-sm font-medium text-[#F4F4F5]">{title}</span>
          <button
            type="button"
            aria-label="关闭阅读"
            onClick={onClose}
            className="rounded p-1 text-[#A1A1AA] hover:bg-white/[0.08]"
          >
            <X size={14} />
          </button>
        </div>
        {tangible ? <PreviewTabs panel={panel} onPanel={onPanel} /> : null}
        <div className="scrollbar-sleek min-h-0 flex-1 overflow-auto">
          {view === 'body' ? (
            <div className="orca-orch-markdown rounded-xl border border-white/[0.08] bg-[#141416] p-3 text-xs">
              {body ? <CommentMarkdownAsync content={body} /> : null}
            </div>
          ) : view === 'diff' ? (
            <WideDiffReview diffContent={diffContent} />
          ) : view === 'images' ? (
            <ImageLightbox
              artifacts={groups.images}
              baseDir={baseDir}
              startIndex={imageAt}
              onBack={() => setFocusState('stack')}
            />
          ) : view === 'video' ? (
            <VideoTheater artifacts={groups.videos} baseDir={baseDir} startIndex={videoAt} />
          ) : (
            <ArtifactAssetStack
              variant="wide"
              artifacts={artifacts}
              diffContent={diffContent}
              baseDir={baseDir}
              onOpenWideDiff={() => setFocusState('diff')}
              onOpenImages={(index) => {
                setImageAt(index)
                setFocusState('images')
              }}
              onOpenVideo={(index) => {
                setVideoAt(index)
                setFocusState('video')
              }}
            />
          )}
        </div>
      </div>
    </div>
  )
}

function PreviewTabs({
  panel,
  onPanel
}: {
  panel: PreviewPanel
  onPanel: (panel: PreviewPanel) => void
}): React.JSX.Element {
  return (
    <div className="mb-3 flex gap-2 text-[11px]">
      <TabButton id="assets" active={panel === 'assets'} onClick={() => onPanel('assets')}>
        产出物
      </TabButton>
      <TabButton id="body" active={panel === 'body'} onClick={() => onPanel('body')}>
        执行正文
      </TabButton>
    </div>
  )
}

function TabButton({
  id,
  active,
  onClick,
  children
}: {
  id: 'assets' | 'body'
  active: boolean
  onClick: () => void
  children: string
}): React.JSX.Element {
  return (
    <button
      type="button"
      data-testid={`blueprint-artifact-tab-${id}`}
      aria-selected={active}
      onClick={onClick}
      className={
        active
          ? 'rounded-full bg-white/[0.08] px-2.5 py-0.5 text-[#F4F4F5]'
          : 'rounded-full px-2.5 py-0.5 text-[#A1A1AA] hover:bg-white/[0.06]'
      }
    >
      {children}
    </button>
  )
}

export { PreviewTabs }
