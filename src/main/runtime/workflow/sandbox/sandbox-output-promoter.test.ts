import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { EphemeralBaselineMap } from './ephemeral-output-collector'
import { promoteEphemeralWorkspace } from './sandbox-output-promoter'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

function sha(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex')
}

async function makePair(): Promise<{ sandbox: string; target: string }> {
  const root = await mkdtemp(join(tmpdir(), 'orca-promote-'))
  roots.push(root)
  const sandbox = join(root, 'sandbox')
  const target = join(root, 'target')
  await mkdir(sandbox, { recursive: true })
  await mkdir(target, { recursive: true })
  return { sandbox, target }
}

describe('promoteEphemeralWorkspace', () => {
  it('writes code, image, and audio from an empty non-git folder back to the selected directory', async () => {
    const { sandbox, target } = await makePair()
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3])
    const wav = Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 1])
    await mkdir(join(sandbox, 'assets'), { recursive: true })
    await writeFile(join(sandbox, 'bubble_sort.py'), 'def bubble_sort(items):\n    return items\n')
    await writeFile(join(sandbox, 'assets', 'shot.png'), png)
    await writeFile(join(sandbox, 'assets', 'tone.wav'), wav)
    const result = await promoteEphemeralWorkspace({
      ephemeralDir: sandbox,
      baseline: {},
      targetDir: target
    })
    expect(result.conflicts).toEqual([])
    expect(await readFile(join(target, 'bubble_sort.py'), 'utf8')).toContain('def bubble_sort')
    expect(await readFile(join(target, 'assets', 'shot.png'))).toEqual(png)
    expect(await readFile(join(target, 'assets', 'tone.wav'))).toEqual(wav)
  })

  it('does not overwrite a different existing file and reports the conflict', async () => {
    const { sandbox, target } = await makePair()
    const original = Buffer.from('user kept this')
    await writeFile(join(sandbox, 'bubble_sort.py'), 'new from agent')
    await writeFile(join(target, 'bubble_sort.py'), original)
    const result = await promoteEphemeralWorkspace({
      ephemeralDir: sandbox,
      baseline: {},
      targetDir: target
    })
    expect(await readFile(join(target, 'bubble_sort.py'))).toEqual(original)
    expect(result.conflicts.some((line) => line.includes('bubble_sort.py'))).toBe(true)
    expect(result.copied).not.toContain('bubble_sort.py')
  })

  it('overwrites when the selected file still matches the sandbox baseline', async () => {
    const { sandbox, target } = await makePair()
    const oldText = 'old body'
    const nextText = 'new body'
    const baseline: EphemeralBaselineMap = {
      'bubble_sort.py': {
        sizeBytes: Buffer.byteLength(oldText),
        sha256: sha(oldText),
        isBinary: false
      }
    }
    await writeFile(join(sandbox, 'bubble_sort.py'), nextText)
    await writeFile(join(target, 'bubble_sort.py'), oldText)
    const result = await promoteEphemeralWorkspace({
      ephemeralDir: sandbox,
      baseline,
      targetDir: target
    })
    expect(await readFile(join(target, 'bubble_sort.py'), 'utf8')).toBe(nextText)
    expect(result.conflicts).toEqual([])
    expect(result.copied).toContain('bubble_sort.py')
  })
})
