import { copyFile, mkdir, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { probeFileStream } from './sandbox-context-collector'

export function stagingDirForTarget(args: {
  targetDir: string | null
  fallbackRoot: string
  configuredRoot?: string | null
  runId: string
  nodeId: string
  attemptSeq: number
  platform?: NodeJS.Platform
}): string {
  const platform = args.platform ?? process.platform
  const runTag = args.runId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'run'
  const leaf = `${args.nodeId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'node'}-a${args.attemptSeq}`
  const configured = args.configuredRoot?.trim()
  if (configured) {
    return join(configured, runTag, leaf)
  }
  const target = args.targetDir?.trim() ?? ''
  if (target && platform === 'win32') {
    const drive = /^[A-Za-z]:/.exec(target)
    if (drive) {
      return join(`${drive[0]}\\`, '.orca-wf-stage', runTag, leaf)
    }
  }
  if (target && platform !== 'win32') {
    return join(dirname(target), '.orca-wf-stage', runTag, leaf)
  }
  return join(args.fallbackRoot, 'ephem', runTag, leaf)
}

/** Same-volume rename when the destination is free; otherwise copy and leave the source for sandbox cleanup. */
export async function moveFilePreferRename(
  source: string,
  target: string
): Promise<'rename' | 'copy'> {
  await mkdir(dirname(target), { recursive: true })
  try {
    await rename(source, target)
    return 'rename'
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (
      code === 'EXDEV' ||
      code === 'EEXIST' ||
      code === 'EPERM' ||
      code === 'ENOTEMPTY' ||
      code === 'EACCES'
    ) {
      const before = await probeFileStream(source)
      await copyFile(source, target)
      const after = await probeFileStream(target)
      if (before.sha256 !== after.sha256 || before.sizeBytes !== after.sizeBytes) {
        throw new Error(`回写校验失败：${target}`)
      }
      return 'copy'
    }
    throw error
  }
}
