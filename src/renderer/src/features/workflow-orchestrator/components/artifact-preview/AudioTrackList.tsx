import React, { useEffect, useRef, useState } from 'react'
import type { TypedArtifact } from '../../../../../../shared/workflow/typed-artifacts'
import {
  formatClock,
  hiddenMediaCount,
  NARROW_AUDIO_CAP,
  planArtifactMediaSource
} from '../../utils/artifact-preview-policy'
import { claimAudio, releaseAudio, useActiveAudioId } from './media-buses'
import { MediaFallback } from './MediaFallback'
import { NO_MEDIA, useMediaGrant } from './use-media-grant'

function AudioTrack({
  artifact,
  baseDir
}: {
  artifact: TypedArtifact
  baseDir: string
}): React.JSX.Element {
  const activeId = useActiveAudioId()
  const active = activeId === artifact.id
  const grant = useMediaGrant(active ? planArtifactMediaSource(artifact, baseDir) : NO_MEDIA)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState<number | null>(null)

  useEffect(() => {
    const node = audioRef.current
    if (!active || !node || !grant.src) {
      return
    }
    void node.play().catch(() => undefined)
  }, [active, grant.src])

  return (
    <div
      data-testid="artifact-audio-track"
      data-playing={active ? 'true' : 'false'}
      className="flex items-center gap-2 rounded-lg border border-white/[0.08] bg-[#141416] px-2 py-1.5"
    >
      <button
        type="button"
        aria-label={active ? `暂停 ${artifact.name}` : `播放 ${artifact.name}`}
        onClick={() => (active ? releaseAudio(artifact.id) : claimAudio(artifact.id))}
        className="shrink-0 rounded bg-white/[0.06] px-2 py-1 text-[11px] text-[#F4F4F5]"
      >
        {active ? '暂停' : '播放'}
      </button>
      <span className="w-24 shrink-0 truncate text-[11px] text-[#E4E4E7]">{artifact.name}</span>
      {active && grant.src ? (
        <audio
          ref={audioRef}
          data-testid="artifact-audio-el"
          src={grant.src}
          onTimeUpdate={(event) => setCurrent(event.currentTarget.currentTime)}
          onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
        />
      ) : null}
      <input
        aria-label={`${artifact.name} 进度`}
        type="range"
        min={0}
        max={duration && duration > 0 ? duration : 0}
        step={0.1}
        value={active ? current : 0}
        onChange={(event) => {
          const next = Number(event.target.value)
          setCurrent(next)
          if (audioRef.current) {
            audioRef.current.currentTime = next
          }
        }}
        className="min-w-0 flex-1"
      />
      <span className="w-16 shrink-0 text-right font-mono text-[10px] text-[#A1A1AA]">
        {formatClock(active ? current : null)} / {formatClock(duration)}
      </span>
      {active && grant.settled && !grant.src ? (
        <MediaFallback
          name={artifact.name}
          detail={grant.error ?? '未获得预览地址'}
          folder={baseDir}
        />
      ) : null}
    </div>
  )
}

export function AudioTrackList({
  artifacts,
  baseDir,
  capped
}: {
  artifacts: readonly TypedArtifact[]
  baseDir: string
  capped: boolean
}): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(false)
  if (artifacts.length === 0) {
    return null
  }
  const hidden = capped ? hiddenMediaCount(artifacts.length, NARROW_AUDIO_CAP, expanded) : 0
  const shown = hidden > 0 ? artifacts.slice(0, NARROW_AUDIO_CAP) : artifacts
  return (
    <div className="flex flex-col gap-1.5">
      {shown.map((artifact) => (
        <AudioTrack key={artifact.id} artifact={artifact} baseDir={baseDir} />
      ))}
      {hidden > 0 ? (
        <button
          type="button"
          data-testid="artifact-audio-rest"
          onClick={() => setExpanded(true)}
          className="text-left text-[11px] text-[#A1A1AA] hover:text-[#F4F4F5]"
        >
          展开其余 {hidden} 条
        </button>
      ) : null}
    </div>
  )
}
