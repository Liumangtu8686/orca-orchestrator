import { mkdtemp, mkdir, readdir, readFile, rm, writeFile, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { beginDirectWorkspace, collectDirectTargetOutputs } from './direct-target-workspace'
import { readTargetBaseIndex, writeTargetBaseIndex } from './directory-snapshot'
import { retargetNamedPath } from './promotion-plan'
import { writeSandboxLedger, reclaimWorkflowSandboxes } from './sandbox-gc'
import { finishEphemeralPromotion } from './sandbox-output-promoter'
import { stagingDirForTarget } from './sandbox-placement'
import { selectWorkspaceTrack } from './workspace-track'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-lifecycle-'))
  roots.push(root)
  return root
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false
  )
}

describe('workspace lifecycle', () => {
  it('chooses an isolated track for git, gates, and parallel writers', () => {
    expect(
      selectWorkspaceTrack({
        git: true,
        stages: [{ nodes: [{ nodeKind: 'shell' }] }]
      })
    ).toBe('isolated')
    expect(
      selectWorkspaceTrack({
        git: false,
        stages: [
          { nodes: [{ nodeKind: 'ai' }] },
          { nodes: [{ nodeKind: 'shell' }, { nodeKind: 'ai', readonly: true }] },
          { nodes: [{ nodeKind: 'human_gate' }] }
        ]
      })
    ).toBe('isolated')
    expect(
      selectWorkspaceTrack({
        git: false,
        stages: [{ nodes: [{ nodeKind: 'shell' }, { nodeKind: 'ai' }] }]
      })
    ).toBe('isolated')
    expect(
      selectWorkspaceTrack({
        git: false,
        stages: [
          { nodes: [{ nodeKind: 'shell' }] },
          { nodes: [{ nodeKind: 'ai', readonly: true }] }
        ]
      })
    ).toBe('direct')
  })

  it('stages non-git sandboxes on the target drive unless a sandbox root is configured', () => {
    expect(
      stagingDirForTarget({
        targetDir: 'D:\\test-media',
        fallbackRoot: 'C:\\wt',
        runId: 'run_a0a1d8bcb594',
        nodeId: 'create_script',
        attemptSeq: 1,
        platform: 'win32'
      })
    ).toBe(join('D:\\', '.orca-wf-stage', 'run_a0a1d8bcb594', 'create_script-a1'))
    expect(
      stagingDirForTarget({
        targetDir: 'D:\\test-media',
        fallbackRoot: 'C:\\wt',
        configuredRoot: 'E:\\sandboxes',
        runId: 'run_a0a1d8bcb594',
        nodeId: 'create_script',
        attemptSeq: 1,
        platform: 'win32'
      })
    ).toBe(join('E:\\sandboxes', 'run_a0a1d8bcb594', 'create_script-a1'))
  })

  it('burns the staging dir after a clean write-back and skips runtime cache files', async () => {
    const root = await makeRoot()
    const sandbox = join(root, 'sandbox')
    const target = join(root, 'target')
    await mkdir(sandbox, { recursive: true })
    await mkdir(target, { recursive: true })
    await mkdir(join(sandbox, '__pycache__'), { recursive: true })
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1])
    await writeFile(join(sandbox, 'demo_cover.png'), png)
    await writeFile(join(sandbox, 'app.py'), 'print(1)\n')
    await writeFile(join(sandbox, '__pycache__', 'app.pyc'), Buffer.from('cache'))
    await writeFile(join(sandbox, 'app.pyc'), Buffer.from('cache'))
    await writeFile(join(sandbox, '.DS_Store'), Buffer.from('ds'))
    await writeFile(join(sandbox, 'Thumbs.db'), Buffer.from('thumbs'))
    const result = await finishEphemeralPromotion({
      ephemeralDir: sandbox,
      baseline: {},
      targetDir: target
    })
    expect(result.conflicts).toEqual([])
    expect(result.retainSandbox).toBe(false)
    expect(await readFile(join(target, 'demo_cover.png'))).toEqual(png)
    expect(await readFile(join(target, 'app.py'), 'utf8')).toBe('print(1)\n')
    expect(await exists(join(target, '__pycache__'))).toBe(false)
    expect(await exists(join(target, 'app.pyc'))).toBe(false)
    expect(await exists(join(target, '.DS_Store'))).toBe(false)
    expect(await exists(join(target, 'Thumbs.db'))).toBe(false)
    expect(await exists(sandbox)).toBe(false)
  })

  it('collects a direct target snapshot without creating a staging directory', async () => {
    const root = await makeRoot()
    const target = join(root, 'target')
    const meta = join(root, 'meta')
    await mkdir(target, { recursive: true })
    await writeFile(join(target, 'app.py'), 'version-one\n')
    const begun = await beginDirectWorkspace({ targetDir: target, metaDir: meta })
    expect(begun.execCwd).toBe(target)
    expect(begun.worktreePath).toBe(target)
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 2])
    const wav = Buffer.from([0x52, 0x49, 0x46, 0x46, 2])
    await writeFile(join(target, 'app.py'), 'version-two-edited\n')
    await writeFile(join(target, 'demo_cover.png'), png)
    await writeFile(join(target, 'demo_audio.wav'), wav)
    const collected = await collectDirectTargetOutputs({
      runId: 'run_direct',
      nodeId: 'write',
      attemptSeq: 1,
      targetDir: target,
      metaDir: meta,
      summaryText: 'done'
    })
    expect(collected).not.toBeNull()
    const delta = new Map(
      collected?.manifest.changedFiles.map((file) => [file.path, file.status]) ?? []
    )
    expect(delta.get('app.py')).toBe('M')
    expect(delta.get('demo_cover.png')).toBe('A')
    expect(delta.get('demo_audio.wav')).toBe('A')
    expect(collected?.manifest.artifacts.map((item) => item.relativePath).sort()).toEqual([
      'demo_audio.wav',
      'demo_cover.png'
    ])
    expect(await readdir(root)).not.toContain('.orca-wf-stage')
    expect(await readFile(join(target, 'demo_cover.png'))).toEqual(png)
  })

  it('overwrites a rerun when the target file still matches the recorded base hash', async () => {
    const root = await makeRoot()
    const sandbox = join(root, 'sandbox')
    const target = join(root, 'target')
    const meta = join(root, 'meta')
    await mkdir(sandbox, { recursive: true })
    await mkdir(target, { recursive: true })
    const previous = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1])
    const next = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9])
    await writeFile(join(target, 'demo_cover.png'), previous)
    await writeTargetBaseIndex(target, meta)
    await writeFile(join(sandbox, 'demo_cover.png'), next)
    const result = await finishEphemeralPromotion({
      ephemeralDir: sandbox,
      baseline: {},
      targetDir: target,
      targetBase: await readTargetBaseIndex(meta)
    })
    expect(result.conflicts).toEqual([])
    expect(result.copied).toContain('demo_cover.png')
    expect(result.renames).toEqual([])
    expect(await readFile(join(target, 'demo_cover.png'))).toEqual(next)
    expect(await exists(join(target, 'demo_cover_2.png'))).toBe(false)
    expect(await exists(sandbox)).toBe(false)
  })

  it('renames media that changed externally and keeps the sandbox when code conflicts', async () => {
    const root = await makeRoot()
    const sandbox = join(root, 'sandbox')
    const target = join(root, 'target')
    const meta = join(root, 'meta')
    await mkdir(sandbox, { recursive: true })
    await mkdir(target, { recursive: true })
    await writeFile(join(target, 'demo_cover.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]))
    await writeFile(join(target, 'app.py'), 'print(1)\n')
    await writeTargetBaseIndex(target, meta)
    const externalPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 2])
    const generatedPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 3])
    await writeFile(join(target, 'demo_cover.png'), externalPng)
    await writeFile(join(target, 'app.py'), 'print(2)\n')
    await writeFile(join(sandbox, 'demo_cover.png'), generatedPng)
    await writeFile(join(sandbox, 'app.py'), 'print(3)\n')
    const result = await finishEphemeralPromotion({
      ephemeralDir: sandbox,
      baseline: {},
      targetDir: target,
      targetBase: await readTargetBaseIndex(meta)
    })
    expect(await readFile(join(target, 'demo_cover.png'))).toEqual(externalPng)
    expect(await readFile(join(target, 'demo_cover_2.png'))).toEqual(generatedPng)
    expect(await readFile(join(target, 'app.py'), 'utf8')).toBe('print(2)\n')
    expect(result.copied).toContain('demo_cover_2.png')
    expect(result.copied).not.toContain('app.py')
    expect(result.retainSandbox).toBe(true)
    expect(result.conflicts.some((line) => line.includes('app.py') && line.includes(sandbox))).toBe(
      true
    )
    expect(await exists(sandbox)).toBe(true)
    expect(await readFile(join(sandbox, 'app.py'), 'utf8')).toBe('print(3)\n')
    const artifact = {
      name: 'demo_cover.png',
      relativePath: 'demo_cover.png',
      path: 'demo_cover.png'
    }
    expect(retargetNamedPath(artifact, result.renames)).toBe(true)
    expect(artifact).toMatchObject({
      name: 'demo_cover_2.png',
      relativePath: 'demo_cover_2.png',
      path: 'demo_cover_2.png'
    })
  })

  it('reclaims finished, over-quota, over-TTL, and stale gate sandboxes only', async () => {
    const root = await makeRoot()
    const now = Date.parse('2026-12-30T00:00:00.000Z')
    const minute = 60 * 1000
    const day = 24 * 60 * 60 * 1000
    const stamp = (ageMs: number): string => new Date(now - ageMs).toISOString()
    const dirs = {
      active: join(root, 'active'),
      gate: join(root, 'gate'),
      gateOld: join(root, 'gate-old'),
      held: join(root, 'held'),
      finished: join(root, 'finished'),
      pending: join(root, 'pending'),
      failedOld: join(root, 'failed-old'),
      quota: join(root, 'quota')
    }
    const recent = [0, 1, 2, 3, 4].map((index) => join(root, `recent-${index}`))
    for (const dir of [...Object.values(dirs), ...recent]) {
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'keep.txt'), 'scene')
    }
    await writeSandboxLedger(root, [
      { path: dirs.active, runId: 'active', createdAt: stamp(minute) },
      { path: dirs.gate, runId: 'gate', createdAt: stamp(day) },
      { path: dirs.gateOld, runId: 'gate-old', createdAt: stamp(8 * day) },
      { path: dirs.held, runId: 'held', createdAt: stamp(30 * day), retained: true },
      { path: dirs.finished, runId: 'done', createdAt: stamp(minute) },
      { path: dirs.pending, runId: 'pending', createdAt: stamp(minute) },
      { path: dirs.failedOld, runId: 'failed', createdAt: stamp(8 * day) },
      { path: dirs.quota, runId: 'failed', createdAt: stamp(10 * minute) },
      ...recent.map((path, index) => ({
        path,
        runId: 'failed',
        createdAt: stamp((index + 1) * minute)
      }))
    ])
    const doomed = await reclaimWorkflowSandboxes({
      runDataRoot: root,
      nowMs: now,
      runs: [
        { runId: 'active', state: 'Running', blueprintState: null },
        { runId: 'gate', state: 'Blocked', blueprintState: null },
        { runId: 'gate-old', state: 'WaitingApproval', blueprintState: null },
        { runId: 'held', state: 'Failed', blueprintState: null },
        {
          runId: 'done',
          state: 'Completed',
          blueprintState: { outputPromotion: { targetDir: 'D:\\out' } }
        },
        { runId: 'pending', state: 'Completed', blueprintState: null },
        { runId: 'failed', state: 'Failed', blueprintState: null }
      ]
    })
    expect(doomed).toEqual(
      expect.arrayContaining([dirs.finished, dirs.gateOld, dirs.failedOld, dirs.quota])
    )
    expect(await exists(dirs.active)).toBe(true)
    expect(await exists(dirs.gate)).toBe(true)
    expect(await exists(dirs.held)).toBe(true)
    expect(await exists(dirs.pending)).toBe(true)
    for (const dir of recent) {
      expect(await exists(dir)).toBe(true)
    }
    expect(await exists(dirs.finished)).toBe(false)
    expect(await exists(dirs.gateOld)).toBe(false)
    expect(await exists(dirs.failedOld)).toBe(false)
    expect(await exists(dirs.quota)).toBe(false)
  })
})
