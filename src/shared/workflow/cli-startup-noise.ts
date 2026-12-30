/** Grok/CLI boot banners that must not enter node body, summaries, or downstream context. */

const CLI_STARTUP_NOISE = [/^hooks loaded with\b/i, /\bsee \/hooks or grok inspect\b/i]

export function isCliStartupNoiseLine(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed) {
    return false
  }
  return CLI_STARTUP_NOISE.some((pattern) => pattern.test(trimmed))
}

/** Drop boot-warning lines. Keeps a trailing newline when other stderr remains. */
export function stripCliStartupNoise(text: string): string {
  if (!text) {
    return ''
  }
  const kept = text.split(/\r?\n/).filter((line) => !isCliStartupNoiseLine(line))
  return kept.join('\n').replace(/^\n+/, '')
}

export function stripCliStartupNoiseChunks(chunks: readonly string[]): string[] {
  const visible: string[] = []
  for (const chunk of chunks) {
    const stripped = stripCliStartupNoise(chunk)
    if (stripped.trim()) {
      visible.push(stripped)
    }
  }
  return visible
}
