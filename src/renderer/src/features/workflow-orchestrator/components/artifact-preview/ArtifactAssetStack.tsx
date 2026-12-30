import React from 'react'
import type { TypedArtifact } from '../../../../../../shared/workflow/typed-artifacts'
import { countDiffLines } from '../../../../../../shared/workflow/typed-artifacts'
import { groupPreviewAssets } from '../../utils/artifact-preview-policy'
import { AudioTrackList } from './AudioTrackList'
import { DiffFoldList } from './DiffFoldList'
import { ImageAssetGrid } from './ImageAssets'
import { VideoAssetList } from './VideoAssets'
import { WideDiffReview } from './WideDiffReview'

export function ArtifactAssetStack({
  variant,
  artifacts,
  diffContent,
  baseDir,
  testId,
  onOpenWideDiff,
  onOpenImages,
  onOpenVideo
}: {
  variant: 'narrow' | 'wide'
  artifacts: readonly TypedArtifact[]
  diffContent: string
  baseDir: string
  testId?: string
  onOpenWideDiff: () => void
  onOpenImages: (index: number) => void
  onOpenVideo: (index: number) => void
}): React.JSX.Element {
  const groups = groupPreviewAssets(artifacts)
  return (
    <div data-testid={testId} className="flex flex-col gap-3">
      {groups.images.length > 0 ? (
        <ImageAssetGrid artifacts={groups.images} baseDir={baseDir} onOpen={onOpenImages} />
      ) : null}
      {groups.videos.length > 0 ? (
        <VideoAssetList artifacts={groups.videos} baseDir={baseDir} onOpenTheater={onOpenVideo} />
      ) : null}
      {groups.audios.length > 0 ? (
        <AudioTrackList artifacts={groups.audios} baseDir={baseDir} capped={variant === 'narrow'} />
      ) : null}
      {variant === 'narrow' ? (
        <DiffFoldList diffContent={diffContent} onOpenWide={onOpenWideDiff} />
      ) : countDiffLines(diffContent) > 0 ? (
        <WideDiffReview diffContent={diffContent} />
      ) : null}
      {groups.files.length > 0 ? (
        <div className="flex flex-col gap-1">
          {groups.files.map((file) => (
            <div
              key={file.id}
              data-testid="artifact-other-file"
              title={file.relativePath || file.path || file.name}
              className="truncate rounded-lg border border-white/[0.08] bg-[#141416] px-2.5 py-2 font-mono text-[11px] text-[#D4D4D8]"
            >
              {file.relativePath || file.name}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}
