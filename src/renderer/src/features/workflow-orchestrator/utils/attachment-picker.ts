import type { DraftAttachment } from '../store/orchestrator-types'

function basenameOfPath(filePath: string): string {
  const cleaned = filePath.replace(/[\\/]+$/, '')
  const parts = cleaned.split(/[\\/]/)
  return parts.at(-1) || cleaned
}

export function mergeAttachments(
  existing: DraftAttachment[],
  incoming: DraftAttachment[]
): DraftAttachment[] {
  if (incoming.length === 0) {
    return existing
  }
  const seen = new Set(existing.map((a) => a.sourcePath))
  const next = [...existing]
  for (const item of incoming) {
    const trimmed = item.sourcePath.trim()
    if (!trimmed || seen.has(trimmed)) {
      continue
    }
    seen.add(trimmed)
    next.push({
      sourcePath: trimmed,
      displayName: item.displayName.trim() || basenameOfPath(trimmed)
    })
  }
  return next
}

/** Reuses Orca's native multi-file OS dialog (`shell:pickAttachments`). */
export async function pickLocalAttachments(): Promise<DraftAttachment[]> {
  const pickMany = window.api?.shell?.pickAttachments
  if (typeof pickMany === 'function') {
    const paths = await pickMany()
    return paths
      .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      .map((p) => ({ sourcePath: p, displayName: basenameOfPath(p) }))
  }
  const pickOne = window.api?.shell?.pickAttachment
  if (typeof pickOne === 'function') {
    const single = await pickOne()
    return single ? [{ sourcePath: single, displayName: basenameOfPath(single) }] : []
  }
  return []
}

/** Extracts local file paths from native OS drag-and-drop via Orca's `fs.getPathForFile`. */
export function extractDroppedAttachments(dataTransfer: DataTransfer): DraftAttachment[] {
  const files = Array.from(dataTransfer.files ?? [])
  if (files.length === 0) {
    return []
  }
  const getPath = window.api?.fs?.getPathForFile
  const out: DraftAttachment[] = []
  for (const file of files) {
    let resolved = ''
    if (typeof getPath === 'function') {
      try {
        resolved = getPath(file)
      } catch {
        resolved = ''
      }
    }
    if (!resolved) {
      const legacyPath = (file as File & { path?: unknown }).path
      if (typeof legacyPath === 'string') {
        resolved = legacyPath
      }
    }
    if (resolved.trim()) {
      out.push({
        sourcePath: resolved.trim(),
        displayName: file.name || basenameOfPath(resolved)
      })
    }
  }
  return out
}
