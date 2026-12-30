import { parseBinaryDifferLine } from '../../../../../shared/workflow/binary-diff-paths'

export type DiffFileStatus = 'added' | 'modified' | 'deleted' | 'renamed'

export type ParsedDiffLine = {
  kind: 'add' | 'del' | 'context' | 'meta'
  oldLine: number | null
  newLine: number | null
  content: string
}

export type ParsedDiffHunk = {
  header: string
  oldStart: number
  newStart: number
  lines: ParsedDiffLine[]
}

export type ParsedDiffFile = {
  oldPath: string
  newPath: string
  displayPath: string
  status: DiffFileStatus
  addedCount: number
  deletedCount: number
  isBinary: boolean
  hunks: ParsedDiffHunk[]
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/

function decodeGitEscapedPath(raw: string): string {
  const bytes: number[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (ch !== '\\' || i + 1 >= raw.length) {
      for (const b of new TextEncoder().encode(ch)) {
        bytes.push(b)
      }
      continue
    }
    const next = raw[i + 1]
    if (next >= '0' && next <= '7') {
      const oct = raw.slice(i + 1, i + 4)
      if (/^[0-7]{3}$/.test(oct)) {
        bytes.push(Number.parseInt(oct, 8))
        i += 3
        continue
      }
    }
    const escapes: Record<string, number> = {
      n: 0x0a,
      r: 0x0d,
      t: 0x09,
      '\\': 0x5c,
      '"': 0x22
    }
    if (next in escapes) {
      bytes.push(escapes[next])
      i += 1
      continue
    }
    for (const b of new TextEncoder().encode(next)) {
      bytes.push(b)
    }
    i += 1
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(bytes))
}

function unquoteGitPath(raw: string, stripABPrefix: boolean): string {
  const trimmed = raw.trim()
  const unwrapped =
    trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2
      ? decodeGitEscapedPath(trimmed.slice(1, -1))
      : trimmed
  if (unwrapped === '/dev/null') {
    return unwrapped
  }
  return stripABPrefix ? unwrapped.replace(/^[ab]\//, '') : unwrapped
}

function parseDiffGitHeader(line: string): [string, string] {
  const body = line.slice('diff --git '.length).trim()
  const tokens: string[] = []
  let i = 0
  while (i < body.length && tokens.length < 2) {
    while (i < body.length && body[i] === ' ') {
      i += 1
    }
    if (i >= body.length) {
      break
    }
    if (body[i] === '"') {
      const start = i
      i += 1
      while (i < body.length) {
        if (body[i] === '\\' && i + 1 < body.length) {
          i += 2
          continue
        }
        if (body[i] === '"') {
          i += 1
          break
        }
        i += 1
      }
      tokens.push(body.slice(start, i))
    } else {
      const bSplit = tokens.length === 0 ? body.indexOf(' b/', i) : -1
      if (bSplit !== -1) {
        tokens.push(body.slice(i, bSplit))
        tokens.push(body.slice(bSplit + 1))
        break
      }
      const nextSpace = body.indexOf(' ', i)
      if (nextSpace === -1) {
        tokens.push(body.slice(i))
        break
      }
      tokens.push(body.slice(i, nextSpace))
      i = nextSpace + 1
    }
  }
  return [unquoteGitPath(tokens[0] ?? '', true), unquoteGitPath(tokens[1] ?? '', true)]
}

function createEmptyFile(oldPath: string, newPath: string): ParsedDiffFile {
  return {
    oldPath,
    newPath,
    displayPath: newPath !== '/dev/null' && newPath ? newPath : oldPath,
    status: 'modified',
    addedCount: 0,
    deletedCount: 0,
    isBinary: false,
    hunks: []
  }
}

function finalizeFileMetadata(file: ParsedDiffFile): ParsedDiffFile {
  if (file.oldPath === '/dev/null' && file.newPath !== '/dev/null') {
    file.status = 'added'
    file.displayPath = file.newPath
  } else if (file.newPath === '/dev/null' && file.oldPath !== '/dev/null') {
    file.status = 'deleted'
    file.displayPath = file.oldPath
  } else if (file.oldPath && file.newPath && file.oldPath !== file.newPath) {
    file.status = 'renamed'
    file.displayPath = `${file.oldPath} → ${file.newPath}`
  } else {
    file.displayPath = file.newPath || file.oldPath || '未命名文件'
  }
  return file
}

/** Parses standard unified Git diffs into per-file hunks while stripping raw Git protocol headers. */
export function parseUnifiedDiff(rawDiff: string | null | undefined): ParsedDiffFile[] {
  if (!rawDiff || !rawDiff.trim()) {
    return []
  }
  const lines = rawDiff.replace(/\r\n/g, '\n').split('\n')
  const files: ParsedDiffFile[] = []
  let currentFile: ParsedDiffFile | null = null
  let currentHunk: ParsedDiffHunk | null = null
  let oldLineNo = 0
  let newLineNo = 0
  let oldRemaining = 0
  let newRemaining = 0

  const ensureFile = (): ParsedDiffFile => {
    if (!currentFile) {
      currentFile = createEmptyFile('', '')
      files.push(currentFile)
    }
    return currentFile
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]

    // Strictly consume hunk body lines while hunk old/new counts remain so lines like `--- comment` never clobber headers.
    if (currentHunk && (oldRemaining > 0 || newRemaining > 0)) {
      if (line.startsWith('+') && newRemaining > 0) {
        const f = ensureFile()
        f.addedCount += 1
        currentHunk.lines.push({
          kind: 'add',
          oldLine: null,
          newLine: newLineNo,
          content: line.slice(1)
        })
        newLineNo += 1
        newRemaining -= 1
        continue
      }
      if (line.startsWith('-') && oldRemaining > 0) {
        const f = ensureFile()
        f.deletedCount += 1
        currentHunk.lines.push({
          kind: 'del',
          oldLine: oldLineNo,
          newLine: null,
          content: line.slice(1)
        })
        oldLineNo += 1
        oldRemaining -= 1
        continue
      }
      if (line.startsWith('\\')) {
        currentHunk.lines.push({ kind: 'meta', oldLine: null, newLine: null, content: line })
        continue
      }
      if (line.startsWith(' ')) {
        currentHunk.lines.push({
          kind: 'context',
          oldLine: oldLineNo,
          newLine: newLineNo,
          content: line.slice(1)
        })
        oldLineNo += 1
        newLineNo += 1
        oldRemaining = Math.max(0, oldRemaining - 1)
        newRemaining = Math.max(0, newRemaining - 1)
        continue
      }
      if (line === '' && i < lines.length - 1) {
        currentHunk.lines.push({
          kind: 'context',
          oldLine: oldLineNo,
          newLine: newLineNo,
          content: ''
        })
        oldLineNo += 1
        newLineNo += 1
        oldRemaining = Math.max(0, oldRemaining - 1)
        newRemaining = Math.max(0, newRemaining - 1)
        continue
      }
    }

    if (currentHunk && line.startsWith('\\')) {
      currentHunk.lines.push({ kind: 'meta', oldLine: null, newLine: null, content: line })
      continue
    }

    if (line.startsWith('diff --git ')) {
      const [oldP, newP] = parseDiffGitHeader(line)
      currentFile = createEmptyFile(oldP, newP)
      files.push(currentFile)
      currentHunk = null
      oldRemaining = 0
      newRemaining = 0
      continue
    }

    if (line.startsWith('new file mode ')) {
      const f = ensureFile()
      f.status = 'added'
      f.oldPath = '/dev/null'
      continue
    }
    if (line.startsWith('deleted file mode ')) {
      const f = ensureFile()
      f.status = 'deleted'
      f.newPath = '/dev/null'
      continue
    }
    if (line.startsWith('rename from ')) {
      const f = ensureFile()
      f.oldPath = unquoteGitPath(line.slice('rename from '.length), false)
      f.status = 'renamed'
      continue
    }
    if (line.startsWith('rename to ')) {
      const f = ensureFile()
      f.newPath = unquoteGitPath(line.slice('rename to '.length), false)
      f.status = 'renamed'
      continue
    }
    if (
      line.startsWith('index ') ||
      line.startsWith('old mode ') ||
      line.startsWith('new mode ') ||
      line.startsWith('similarity index ') ||
      line.startsWith('dissimilarity index ') ||
      line.startsWith('copy from ') ||
      line.startsWith('copy to ')
    ) {
      continue
    }
    const binary = parseBinaryDifferLine(line)
    if (binary || line === 'GIT binary patch' || line.startsWith('Binary files ')) {
      if (binary) {
        const display =
          binary.newPath !== '/dev/null' && binary.newPath ? binary.newPath : binary.oldPath
        const currentDisplay = currentFile
          ? currentFile.newPath && currentFile.newPath !== '/dev/null'
            ? currentFile.newPath
            : currentFile.oldPath
          : ''
        if (!currentFile || (currentDisplay && display && currentDisplay !== display)) {
          currentFile = createEmptyFile(binary.oldPath, binary.newPath)
          files.push(currentFile)
        } else {
          if (!currentFile.oldPath) {
            currentFile.oldPath = binary.oldPath
          }
          if (!currentFile.newPath) {
            currentFile.newPath = binary.newPath
          }
        }
      }
      const marked = currentFile ?? ensureFile()
      marked.isBinary = true
      currentHunk = null
      oldRemaining = 0
      newRemaining = 0
      continue
    }
    if (line.startsWith('--- ')) {
      const f = ensureFile()
      const parsedOld = unquoteGitPath(line.slice(4), true)
      if (parsedOld) {
        f.oldPath = parsedOld
      }
      continue
    }
    if (line.startsWith('+++ ')) {
      const f = ensureFile()
      const parsedNew = unquoteGitPath(line.slice(4), true)
      if (parsedNew) {
        f.newPath = parsedNew
      }
      continue
    }

    const hunkMatch = HUNK_HEADER_RE.exec(line)
    if (hunkMatch) {
      const f = ensureFile()
      oldLineNo = Number(hunkMatch[1])
      oldRemaining = hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2])
      newLineNo = Number(hunkMatch[3])
      newRemaining = hunkMatch[4] === undefined ? 1 : Number(hunkMatch[4])
      currentHunk = {
        header: line,
        oldStart: oldLineNo,
        newStart: newLineNo,
        lines: []
      }
      f.hunks.push(currentHunk)
    }
  }

  return files.map(finalizeFileMetadata)
}
