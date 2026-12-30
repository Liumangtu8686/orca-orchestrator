import React, { useEffect, useState } from 'react'
import type { TypedArtifact } from '../../../../../../shared/workflow/typed-artifacts'
import {
  imageOverflowCount,
  NARROW_IMAGE_CAP,
  planArtifactMediaSource
} from '../../utils/artifact-preview-policy'
import { formatBytes } from '../status-helpers'
import { MediaFallback } from './MediaFallback'
import { useMediaGrant } from './use-media-grant'

function ImageFrame({
  artifact,
  baseDir,
  className,
  onOpen,
  onDims
}: {
  artifact: TypedArtifact
  baseDir: string
  className: string
  onOpen?: () => void
  onDims?: (dims: { w: number; h: number }) => void
}): React.JSX.Element {
  const grant = useMediaGrant(planArtifactMediaSource(artifact, baseDir))
  if (!grant.settled) {
    return (
      <div
        className={`flex items-center justify-center bg-[#141416] text-[10px] text-[#A1A1AA] ${className}`}
      >
        {artifact.name}
      </div>
    )
  }
  if (!grant.src) {
    return (
      <MediaFallback
        name={artifact.name}
        detail={grant.error ?? '未获得预览地址'}
        folder={baseDir}
      />
    )
  }
  const image = (
    <img
      src={grant.src}
      alt={artifact.name}
      data-testid="artifact-image-frame"
      className={className}
      onLoad={(event) => {
        const img = event.currentTarget
        if (img.naturalWidth > 0 && onDims) {
          onDims({ w: img.naturalWidth, h: img.naturalHeight })
        }
      }}
    />
  )
  if (!onOpen) {
    return image
  }
  return (
    <button type="button" className="block w-full" onClick={onOpen}>
      {image}
    </button>
  )
}

export function ImageAssetGrid({
  artifacts,
  baseDir,
  onOpen
}: {
  artifacts: readonly TypedArtifact[]
  baseDir: string
  onOpen: (index: number) => void
}): React.JSX.Element | null {
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null)
  if (artifacts.length === 0) {
    return null
  }
  if (artifacts.length === 1) {
    const artifact = artifacts[0]
    const size = formatBytes(artifact.sizeBytes)
    return (
      <figure
        data-testid="artifact-image-grid"
        className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#141416]"
      >
        <ImageFrame
          artifact={artifact}
          baseDir={baseDir}
          onOpen={() => onOpen(0)}
          onDims={setDims}
          className="max-h-56 w-full object-contain"
        />
        <figcaption className="flex items-center gap-2 px-2.5 py-1.5 text-[11px] text-[#A1A1AA]">
          <span className="min-w-0 flex-1 truncate text-[#E4E4E7]">{artifact.name}</span>
          {dims ? (
            <span>
              {dims.w}×{dims.h}
            </span>
          ) : null}
          {artifact.sizeBytes != null ? <span>{size}</span> : null}
        </figcaption>
      </figure>
    )
  }
  const overflow = imageOverflowCount(artifacts.length)
  const shown = artifacts.slice(0, NARROW_IMAGE_CAP)
  return (
    <div data-testid="artifact-image-grid" className="grid grid-cols-2 gap-1.5">
      {shown.map((artifact, index) => {
        const covered = overflow > 0 && index === shown.length - 1
        return (
          <div key={artifact.id} className="relative overflow-hidden rounded-md">
            <ImageFrame
              artifact={artifact}
              baseDir={baseDir}
              onOpen={() => onOpen(index)}
              className="aspect-square w-full object-cover"
            />
            {covered ? (
              <span
                data-testid="artifact-image-overflow"
                className="absolute inset-0 flex items-center justify-center bg-black/55 text-sm font-medium text-white"
              >
                +{overflow} 张
              </span>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

export function ImageLightbox({
  artifacts,
  baseDir,
  startIndex,
  onBack
}: {
  artifacts: readonly TypedArtifact[]
  baseDir: string
  startIndex: number
  onBack: () => void
}): React.JSX.Element {
  const [index, setIndex] = useState(() =>
    Math.min(Math.max(startIndex, 0), Math.max(artifacts.length - 1, 0))
  )
  const [zoom, setZoom] = useState<'fit' | 'original'>('fit')
  const artifact = artifacts[index]
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'ArrowLeft') {
        setIndex((current) =>
          artifacts.length === 0 ? 0 : (current - 1 + artifacts.length) % artifacts.length
        )
      } else if (event.key === 'ArrowRight') {
        setIndex((current) => (artifacts.length === 0 ? 0 : (current + 1) % artifacts.length))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [artifacts.length])
  if (!artifact) {
    return <div className="text-xs text-[#71717A]">没有图片</div>
  }
  return (
    <div data-testid="artifact-image-lightbox" className="flex min-h-[360px] flex-col gap-3">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <button type="button" onClick={onBack} className="text-[#A1A1AA] hover:text-[#F4F4F5]">
          返回
        </button>
        <span className="min-w-0 truncate text-[#E4E4E7]">{artifact.name}</span>
        <button
          type="button"
          data-testid="artifact-image-zoom"
          onClick={() => setZoom((mode) => (mode === 'fit' ? 'original' : 'fit'))}
          className="text-[#7DD3FC]"
        >
          {zoom === 'fit' ? '原图' : '适应'}
        </button>
      </div>
      <div className="scrollbar-sleek flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-xl bg-[#0A0A0B]">
        <GrantedImage
          artifact={artifact}
          baseDir={baseDir}
          folder={baseDir}
          className={zoom === 'fit' ? 'max-h-[48vh] max-w-full object-contain' : 'max-w-none'}
        />
      </div>
      <div className="flex items-center justify-center gap-2">
        <button
          type="button"
          aria-label="上一张"
          onClick={() => setIndex((current) => (current - 1 + artifacts.length) % artifacts.length)}
          className="rounded px-2 py-1 text-xs text-[#A1A1AA] hover:bg-white/[0.06]"
        >
          ←
        </button>
        <span className="text-[11px] text-[#71717A]">
          {index + 1} / {artifacts.length}
        </span>
        <button
          type="button"
          aria-label="下一张"
          onClick={() => setIndex((current) => (current + 1) % artifacts.length)}
          className="rounded px-2 py-1 text-xs text-[#A1A1AA] hover:bg-white/[0.06]"
        >
          →
        </button>
      </div>
      <div className="scrollbar-sleek flex gap-1.5 overflow-x-auto">
        {artifacts.map((item, itemIndex) => (
          <button
            key={item.id}
            type="button"
            data-testid="artifact-image-thumb"
            aria-current={itemIndex === index ? 'true' : undefined}
            onClick={() => setIndex(itemIndex)}
            className={
              itemIndex === index
                ? 'h-12 w-12 shrink-0 overflow-hidden rounded border border-[#7DD3FC]'
                : 'h-12 w-12 shrink-0 overflow-hidden rounded border border-white/[0.08]'
            }
          >
            <GrantedImage
              artifact={item}
              baseDir={baseDir}
              className="h-full w-full object-cover"
            />
          </button>
        ))}
      </div>
    </div>
  )
}

function GrantedImage({
  artifact,
  baseDir,
  className,
  folder = ''
}: {
  artifact: TypedArtifact
  baseDir: string
  className: string
  folder?: string
}): React.JSX.Element {
  const grant = useMediaGrant(planArtifactMediaSource(artifact, baseDir))
  if (!grant.settled) {
    return <div className={`bg-[#141416] ${className}`} />
  }
  if (!grant.src) {
    return (
      <MediaFallback
        name={artifact.name}
        detail={grant.error ?? '未获得预览地址'}
        folder={folder}
      />
    )
  }
  return (
    <img
      src={grant.src}
      alt={artifact.name}
      data-testid="artifact-image-frame"
      className={className}
    />
  )
}
