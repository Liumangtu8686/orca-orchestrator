const READ_TOOLS = new Set(['read', 'read_file', 'readfile'])
const LIST_TOOLS = new Set(['glob', 'list', 'ls', 'list_dir', 'listdir'])
const SEARCH_TOOLS = new Set(['grep', 'search', 'rg'])

/** Channel name stored on a tool event. Never the generic word 「工具」. */
export function normalizeToolChannelName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed || trimmed === '工具' || trimmed === 'function' || trimmed === 'tool') {
    return '调用中'
  }
  return trimmed
}

/** User-facing tool label. `shell` stays `shell` so the pulse line remains `工具 · shell`. */
export function displayToolName(name: string | null | undefined): string {
  const raw = normalizeToolChannelName(name ?? '')
  const key = raw.toLowerCase()
  if (READ_TOOLS.has(key)) {
    return '读文件'
  }
  if (LIST_TOOLS.has(key)) {
    return '列目录'
  }
  if (SEARCH_TOOLS.has(key)) {
    return '搜索'
  }
  return raw
}
