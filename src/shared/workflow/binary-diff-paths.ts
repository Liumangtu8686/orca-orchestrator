export type BinaryDiffEntry = { path: string; deleted: boolean }

function unquoteDiffPath(raw: string): string {
  const trimmed = raw.trim()
  const unwrapped =
    trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2
      ? trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
      : trimmed
  if (unwrapped === '/dev/null') {
    return unwrapped
  }
  return unwrapped.replace(/^[ab]\//, '')
}

function splitBinaryPair(body: string): [string, string] | null {
  let quoted = false
  for (let index = 0; index < body.length - 5; index += 1) {
    const char = body[index]
    if (char === '"') {
      quoted = !quoted
    }
    if (!quoted && body.startsWith(' and ', index)) {
      const left = body.slice(0, index).trim()
      const right = body.slice(index + 5).trim()
      if (left && right) {
        return [left, right]
      }
    }
  }
  return null
}

/** `Binary files /dev/null and b/demo_cover.png differ` → workspace-relative paths. */
export function parseBinaryDifferLine(line: string): { oldPath: string; newPath: string } | null {
  const prefix = 'Binary files '
  const suffix = ' differ'
  if (!line.startsWith(prefix) || !line.endsWith(suffix)) {
    return null
  }
  const pair = splitBinaryPair(line.slice(prefix.length, -suffix.length))
  if (!pair) {
    return null
  }
  return { oldPath: unquoteDiffPath(pair[0]), newPath: unquoteDiffPath(pair[1]) }
}

export function binaryDiffEntries(diff: string): BinaryDiffEntry[] {
  const out: BinaryDiffEntry[] = []
  for (const line of diff.split(/\r?\n/)) {
    const parsed = parseBinaryDifferLine(line)
    if (!parsed) {
      continue
    }
    const deleted = parsed.newPath === '/dev/null'
    const path = deleted ? parsed.oldPath : parsed.newPath || parsed.oldPath
    if (!path || path === '/dev/null') {
      continue
    }
    out.push({ path, deleted })
  }
  return out
}
