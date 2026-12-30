import React, { useEffect, useState } from 'react'
import type { TypedArtifact } from '../../../../../../shared/workflow/typed-artifacts'
import {
  formatClock,
  hiddenMediaCount,
  NARROW_VIDEO_CAP,
  planArtifactMediaSource
} from '../../utils/artifact-preview-policy'
import { formatBytes } from '../status-helpers'
import { claimVideo, releaseVideo, useActiveVideoId } from './media-buses'
import { MediaFallback } from './MediaFallback'
import { useMediaGrant } from './use-media-grant'

function VideoPlayer({
  artifact,
  baseDir,
  theater
}: {
  artifact: TypedArtifact
  baseDir: string
  theater: boolean
}): React.JSX.Element {
  const grant = useMediaGrant(planArtifactMediaSource(artifact, baseDir))
  const [rate, setRate] = useState(1)
  const [muted, setMuted] = useState(false)
  const [duration, setDuration] = useState<number | null>(null)
  if (!grant.settled) {
    return <div className="text-[11px] text-[#71717A]">正在准备 {artifact.name}</div>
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
  return (
    <div className="flex flex-col gap-2">
      <video
        data-testid="artifact-video-el"
        src={grant.src}
        controls
        autoPlay
        muted={muted}
        className="max-h-64 w-full rounded-lg bg-black"
        onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
        ref={(node) => {
          if (node) {
            node.playbackRate = rate
          }
        }}
      />
      <div className="flex items-center gap-2 text-[11px] text-[#A1A1AA]">
        <span>{formatClock(duration)}</span>
        <span>{artifact.sizeBytes != null ? formatBytes(artifact.sizeBytes) : ''}</span>
        {theater ? (
          <>
            <label className="ml-auto flex items-center gap-1">
              倍速
              <select
                data-testid="artifact-video-rate"
                value={rate}
                onChange={(event) => setRate(Number(event.target.value))}
                className="rounded border border-white/[0.08] bg-[#141416] px-1 py-0.5"
              >
                <option value={1}>1×</option>
                <option value={1.5}>1.5×</option>
                <option value={2}>2×</option>
              </select>
            </label>
            <button
              type="button"
              data-testid="artifact-video-mute"
              aria-pressed={muted}
              onClick={() => setMuted((value) => !value)}
              className="rounded px-1.5 py-0.5 hover:bg-white/[0.06]"
            >
              {muted ? '取消静音' : '静音'}
            </button>
          </>
        ) : null}
      </div>
    </div>
  )
}

function VideoCard({
  artifact,
  baseDir,
  onOpenTheater
}: {
  artifact: TypedArtifact
  baseDir: string
  onOpenTheater: () => void
}): React.JSX.Element {
  const activeId = useActiveVideoId()
  const active = activeId === artifact.id
  return (
    <div
      data-testid="artifact-video-card"
      className="rounded-xl border border-white/[0.08] bg-[#141416] p-2"
    >
      {active ? (
        <VideoPlayer artifact={artifact} baseDir={baseDir} theater={false} />
      ) : (
        <button
          type="button"
          onClick={() => claimVideo(artifact.id)}
          className="flex w-full items-center gap-2 text-left"
        >
          <span className="flex h-12 w-16 shrink-0 items-center justify-center rounded bg-[#0A0A0B] text-[10px] text-[#A1A1AA]">
            封面
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[11px] text-[#F4F4F5]">{artifact.name}</span>
            <span className="text-[10px] text-[#71717A]">
              {artifact.sizeBytes != null ? formatBytes(artifact.sizeBytes) : '点击播放'}
            </span>
          </span>
        </button>
      )}
      <div className="mt-1 flex justify-end gap-2">
        {active ? (
          <button
            type="button"
            onClick={() => releaseVideo(artifact.id)}
            className="text-[10px] text-[#A1A1AA]"
          >
            收起
          </button>
        ) : null}
        <button type="button" onClick={onOpenTheater} className="text-[10px] text-[#7DD3FC]">
          剧场
        </button>
      </div>
    </div>
  )
}

export function VideoAssetList({
  artifacts,
  baseDir,
  onOpenTheater
}: {
  artifacts: readonly TypedArtifact[]
  baseDir: string
  onOpenTheater: (index: number) => void
}): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(false)
  if (artifacts.length === 0) {
    return null
  }
  const hidden = hiddenMediaCount(artifacts.length, NARROW_VIDEO_CAP, expanded)
  const shown = hidden > 0 ? artifacts.slice(0, NARROW_VIDEO_CAP) : artifacts
  return (
    <div className="flex flex-col gap-1.5">
      {shown.map((artifact, index) => (
        <VideoCard
          key={artifact.id}
          artifact={artifact}
          baseDir={baseDir}
          onOpenTheater={() => onOpenTheater(index)}
        />
      ))}
      {hidden > 0 ? (
        <button
          type="button"
          data-testid="artifact-video-rest"
          onClick={() => setExpanded(true)}
          className="text-left text-[11px] text-[#A1A1AA] hover:text-[#F4F4F5]"
        >
          展开其余 {hidden} 段
        </button>
      ) : null}
    </div>
  )
}

export function VideoTheater({
  artifacts,
  baseDir,
  startIndex
}: {
  artifacts: readonly TypedArtifact[]
  baseDir: string
  startIndex: number
}): React.JSX.Element {
  const [index, setIndex] = useState(
    Math.min(Math.max(startIndex, 0), Math.max(artifacts.length - 1, 0))
  )
  const artifact = artifacts[index]
  useEffect(() => {
    claimVideo('__theater__')
    return () => releaseVideo('__theater__')
  }, [])
  if (!artifact) {
    return <div className="text-xs text-[#71717A]">没有视频</div>
  }
  return (
    <div data-testid="artifact-video-theater" className="flex min-h-[320px] gap-3">
      {artifacts.length > 1 ? (
        <aside className="scrollbar-sleek flex w-44 shrink-0 flex-col gap-1 overflow-auto">
          {artifacts.map((item, itemIndex) => (
            <button
              key={item.id}
              type="button"
              data-testid="artifact-video-episode"
              aria-current={itemIndex === index ? 'true' : undefined}
              onClick={() => setIndex(itemIndex)}
              className={
                itemIndex === index
                  ? 'rounded-lg border border-[#7DD3FC]/50 bg-white/[0.04] px-2 py-2 text-left'
                  : 'rounded-lg border border-white/[0.06] px-2 py-2 text-left hover:bg-white/[0.04]'
              }
            >
              <span className="block truncate text-[11px] text-[#F4F4F5]">{item.name}</span>
              <span className="text-[10px] text-[#71717A]">
                {item.sizeBytes != null ? formatBytes(item.sizeBytes) : '选集'}
              </span>
            </button>
          ))}
        </aside>
      ) : null}
      <div className="min-w-0 flex-1">
        <VideoPlayer key={artifact.id} artifact={artifact} baseDir={baseDir} theater />
      </div>
    </div>
  )
}
