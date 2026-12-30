import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { classifyArtifactKind } from '../../../../shared/workflow/typed-artifacts'
import { collectEphemeralDirOutputs } from './ephemeral-output-collector'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('discovered media artifacts', () => {
  it('records png, wav, and mp4 produced in the sandbox', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-media-collect-'))
    roots.push(root)
    const sandbox = join(root, 'sandbox')
    await mkdir(sandbox, { recursive: true })
    await writeFile(join(sandbox, 'demo_cover.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]))
    await writeFile(join(sandbox, 'demo_audio.wav'), Buffer.from([0x52, 0x49, 0x46, 0x46, 0]))
    await writeFile(join(sandbox, 'clip.mp4'), Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]))
    await writeFile(join(sandbox, 'payload.bin'), Buffer.from([0, 1, 2]))
    const { manifest } = await collectEphemeralDirOutputs({
      runId: 'run_media',
      nodeId: 'create_script',
      attemptSeq: 1,
      ephemeralDir: sandbox,
      metaDir: join(root, 'meta'),
      summaryText: '生成封面和音频',
      expectedArtifacts: []
    })
    const media = [...manifest.artifacts].sort((a, b) =>
      a.relativePath.localeCompare(b.relativePath)
    )
    expect(media.map((item) => item.relativePath)).toEqual([
      'clip.mp4',
      'demo_audio.wav',
      'demo_cover.png'
    ])
    expect(
      media.map((item) =>
        classifyArtifactKind({
          name: item.relativePath,
          path: item.relativePath,
          isBinary: item.isBinary
        })
      )
    ).toEqual(['video', 'audio', 'image'])
    expect(manifest.changedFiles.some((file) => file.path === 'payload.bin' && file.isBinary)).toBe(
      true
    )
  })
})
