import { useEffect, useState } from 'react'
import type { LocalFileContent } from '../../../../../../shared/file-content/local-file-content'
import {
  isBlockedMediaUrl,
  isDirectMediaUrl,
  mediaPlanKey,
  type MediaSourcePlan
} from '../../utils/artifact-preview-policy'

export const NO_MEDIA: MediaSourcePlan = { kind: 'unavailable' }

type GrantState = { key: string; src: string | null; size: number | null; error: string | null }

export type MediaGrant = {
  settled: boolean
  src: string | null
  size: number | null
  error: string | null
}

function safeMediaUrl(url: string): string | null {
  if (!url || isBlockedMediaUrl(url) || !isDirectMediaUrl(url)) {
    return null
  }
  return url
}

function grantError(error: unknown, empty: string): string {
  const message = error instanceof Error ? error.message.trim() : ''
  if (!message || message.length > 80) {
    return empty
  }
  return message
}

export function useMediaGrant(plan: MediaSourcePlan): MediaGrant {
  const key = mediaPlanKey(plan)
  const kind = plan.kind
  const directSrc = plan.kind === 'direct' ? plan.src : ''
  const filePath = plan.kind === 'grant' ? plan.filePath : ''
  const [state, setState] = useState<GrantState>({ key: '', src: null, size: null, error: null })

  useEffect(() => {
    if (kind === 'direct') {
      const src = safeMediaUrl(directSrc)
      setState({ key, src, size: null, error: src ? null : '预览地址不可用' })
      return
    }
    if (kind !== 'grant') {
      setState({ key, src: null, size: null, error: null })
      return
    }
    let cancelled = false
    const read = window.api?.fs?.readFile
    if (!read) {
      setState({ key, src: null, size: null, error: '预览通道不可用' })
      return
    }
    void read({
      filePath,
      rangePreview: true,
      access: { kind: 'user-file' }
    })
      .then((result: LocalFileContent) => {
        if (cancelled) {
          return
        }
        const src = safeMediaUrl(result.mediaUrl ?? '')
        setState({
          key,
          src,
          size: typeof result.size === 'number' ? result.size : null,
          error: src ? null : '未获得预览地址'
        })
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({ key, src: null, size: null, error: grantError(error, '读取预览失败') })
        }
      })
    return () => {
      cancelled = true
    }
  }, [key, kind, directSrc, filePath])

  if (state.key !== key) {
    return { settled: false, src: null, size: null, error: null }
  }
  return { settled: true, src: state.src, size: state.size, error: state.error }
}
