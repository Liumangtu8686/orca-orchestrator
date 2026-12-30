import { describe, expect, it } from 'vitest'
import { parseUnifiedDiff } from './diff-parser'
import {
  foldUnchangedContext,
  handoffFileLines,
  hiddenDiffFileCount,
  imageOverflowCount,
  joinContainedPath,
  planArtifactMediaSource,
  previewScrollTarget,
  resolveMediaDirectory,
  resolvePreviewDirectory,
  resolvePreviewPlacement,
  sortDiffFiles,
  visibleDiffFileCount
} from './artifact-preview-policy'
import { pinUnpersistedArtifact } from './artifact-preview-staging'
import {
  projectNodeArtifacts,
  type TypedArtifact
} from '../../../../../shared/workflow/typed-artifacts'

function line(kind: 'add' | 'del' | 'context', content: string) {
  return { kind, oldLine: null, newLine: null, content }
}

describe('artifact preview policy', () => {
  it('points an unpersisted sandbox preview at the real staging directory', () => {
    const running = resolvePreviewPlacement({
      status: 'Running',
      targetDir: 'D:\\promoted',
      sandboxDir: 'C:\\sandbox\\media',
      repoPath: 'D:\\repo',
      promoted: false
    })
    expect(running).toEqual({ directory: 'C:\\sandbox\\media', unpersisted: true })
    const failed = resolvePreviewPlacement({
      status: 'Error',
      targetDir: 'D:\\promoted',
      sandboxDir: 'C:\\sandbox\\media',
      repoPath: 'D:\\repo',
      promoted: false
    })
    expect(failed.directory).toBe('C:\\sandbox\\media')
    expect(failed.unpersisted).toBe(true)
    const promoted = resolvePreviewPlacement({
      status: 'Done',
      targetDir: 'D:\\promoted',
      sandboxDir: 'C:\\sandbox\\media',
      repoPath: 'D:\\repo',
      promoted: true
    })
    expect(promoted).toEqual({ directory: 'D:\\promoted', unpersisted: false })
    const staging = 'D:\\.orca-wf-stage\\run_gate\\draw-a1'
    const beforeRelease = {
      status: 'Done' as const,
      targetDir: 'D:\\test-media',
      sandboxDir: staging,
      repoPath: 'D:\\test-media',
      promoted: false
    }
    expect(resolvePreviewPlacement({ ...beforeRelease, phase: 'RUNNING' })).toEqual({
      directory: staging,
      unpersisted: true
    })
    expect(resolvePreviewPlacement({ ...beforeRelease, phase: 'WAITING_GATE' })).toEqual({
      directory: staging,
      unpersisted: true
    })
    expect(
      resolvePreviewPlacement({ ...beforeRelease, phase: 'COMPLETED', promoted: true })
    ).toEqual({ directory: 'D:\\test-media', unpersisted: false })
    const staged = pinUnpersistedArtifact(
      {
        id: 'pose',
        kind: 'image' as const,
        name: 'window_pose.jpg',
        path: 'D:\\test-media\\window_pose.jpg',
        relativePath: 'window_pose.jpg',
        mime: 'image/jpeg',
        summary: '',
        metadata: {},
        sourceNodeId: 'draw',
        sourceNodeTitle: '出图'
      },
      staging
    )
    expect(planArtifactMediaSource(staged, staging)).toEqual({
      kind: 'grant',
      filePath: `${staging}\\window_pose.jpg`
    })
    expect(
      planArtifactMediaSource(
        {
          path: 'window_pose.jpg',
          relativePath: 'window_pose.jpg',
          name: 'window_pose.jpg',
          mime: 'image/jpeg'
        },
        'D:\\test-media'
      )
    ).toEqual({ kind: 'grant', filePath: 'D:\\test-media\\window_pose.jpg' })
    expect(
      resolvePreviewDirectory({
        live: false,
        targetDir: 'D:\\promoted',
        sandboxDir: 'C:\\sandbox\\media',
        repoPath: 'D:\\repo'
      })
    ).toBe('D:\\promoted')
  })

  it('resets preview scroll for completed nodes and history replay', () => {
    expect(previewScrollTarget({ live: true, historyReplay: false, stickToBottom: true })).toBe(
      'bottom'
    )
    expect(previewScrollTarget({ live: true, historyReplay: false, stickToBottom: false })).toBe(
      'keep'
    )
    expect(previewScrollTarget({ live: false, historyReplay: false, stickToBottom: true })).toBe(
      'top'
    )
    expect(previewScrollTarget({ live: true, historyReplay: true, stickToBottom: true })).toBe(
      'top'
    )
  })

  it('shows the target directory and reads the sandbox only while that run is live', () => {
    expect(
      resolvePreviewDirectory({
        live: true,
        targetDir: 'D:\\promoted',
        sandboxDir: 'C:\\sandbox\\node',
        repoPath: 'D:\\repo'
      })
    ).toBe('D:\\promoted')
    expect(
      resolvePreviewDirectory({
        live: false,
        targetDir: 'D:\\promoted',
        sandboxDir: 'C:\\sandbox\\node',
        repoPath: 'D:\\repo'
      })
    ).toBe('D:\\promoted')
    expect(
      resolvePreviewDirectory({
        live: true,
        sandboxDir: 'C:\\sandbox\\node',
        repoPath: 'D:\\repo'
      })
    ).toBe('D:\\repo')
    expect(
      resolveMediaDirectory({
        live: true,
        displayDir: 'D:\\promoted',
        sandboxDir: 'C:\\sandbox\\node'
      })
    ).toBe('C:\\sandbox\\node')
    expect(
      resolveMediaDirectory({
        live: false,
        displayDir: 'D:\\promoted',
        sandboxDir: 'C:\\sandbox\\node'
      })
    ).toBe('D:\\promoted')
  })

  it('grants Windows media paths through the app protocol and rejects file URLs', () => {
    const png = planArtifactMediaSource(
      {
        path: 'D:\\test-media\\demo_cover.png',
        relativePath: 'demo_cover.png',
        name: 'demo_cover.png',
        mime: 'image/png'
      },
      'D:\\elsewhere'
    )
    const wav = planArtifactMediaSource(
      {
        path: 'D:\\test-media\\demo_audio.wav',
        name: 'demo_audio.wav',
        mime: 'audio/wav',
        relativePath: null
      },
      ''
    )
    const mp4 = planArtifactMediaSource(
      {
        path: 'D:\\test-media\\demo_clip.mp4',
        name: 'demo_clip.mp4',
        mime: 'video/mp4',
        relativePath: null
      },
      ''
    )
    expect(png).toEqual({ kind: 'grant', filePath: 'D:\\test-media\\demo_cover.png' })
    expect(wav).toEqual({ kind: 'grant', filePath: 'D:\\test-media\\demo_audio.wav' })
    expect(mp4).toEqual({ kind: 'grant', filePath: 'D:\\test-media\\demo_clip.mp4' })
    expect(
      planArtifactMediaSource(
        { path: 'file:///D:/test-media/demo_cover.png', name: 'demo_cover.png', mime: 'image/png' },
        'D:\\test-media'
      ).kind
    ).toBe('unavailable')
    expect(joinContainedPath('D:\\test-media', '..\\secret.png')).toBeNull()
    expect(joinContainedPath('D:\\test-media', 'shots\\demo_cover.png')).toBe(
      'D:\\test-media\\shots\\demo_cover.png'
    )
    expect(
      planArtifactMediaSource(
        {
          path: 'C:\\sandbox\\snapshots\\snap_abc',
          relativePath: 'demo_cover.png',
          name: 'demo_cover.png',
          mime: 'image/png'
        },
        'D:\\test-media'
      )
    ).toEqual({ kind: 'grant', filePath: 'D:\\test-media\\demo_cover.png' })
  })

  it('folds narrow diff lists at 1, 4, and 20 files and collapses long unchanged runs', () => {
    expect(visibleDiffFileCount(1, false)).toBe(1)
    expect(hiddenDiffFileCount(1, false)).toBe(0)
    expect(visibleDiffFileCount(4, false)).toBe(4)
    expect(hiddenDiffFileCount(4, false)).toBe(0)
    expect(visibleDiffFileCount(20, false)).toBe(5)
    expect(hiddenDiffFileCount(20, false)).toBe(15)
    expect(visibleDiffFileCount(20, true)).toBe(20)
    expect(imageOverflowCount(7)).toBe(1)
    const folded = foldUnchangedContext([
      ...Array.from({ length: 10 }, (_, index) => line('context', `c${index}`)),
      line('add', 'next')
    ])
    expect(
      folded.map((row) => (row.kind === 'context-fold' ? row.count : row.line.content))
    ).toEqual([10, 'next'])
  })

  it('sorts core files ahead of docs and lists handoff media before code paths', () => {
    const files = sortDiffFiles(
      parseUnifiedDiff(
        [
          'diff --git a/README.md b/README.md',
          '--- a/README.md',
          '+++ b/README.md',
          '@@ -1,1 +1,2 @@',
          '-old',
          '+a',
          '+b',
          'diff --git a/src/app.ts b/src/app.ts',
          '--- a/src/app.ts',
          '+++ b/src/app.ts',
          '@@ -1 +1 @@',
          '-x',
          '+y'
        ].join('\n')
      )
    )
    expect(files.map((file) => file.displayPath)).toEqual(['src/app.ts', 'README.md'])
    const projected = projectNodeArtifacts({
      nodeId: 'draw',
      nodeTitle: '出图',
      diffContent: '--- a/src/app.ts\n+++ b/src/app.ts\n+y\n-x',
      changedFiles: [{ path: 'src/app.ts' }],
      artifacts: [
        { name: '封面', relativePath: 'D:\\test-media\\demo_cover.png', mime: 'image/png' },
        { name: '旁白', relativePath: 'D:\\test-media\\demo_audio.wav', mime: 'audio/wav' },
        { name: '成片', relativePath: 'D:\\test-media\\demo_clip.mp4', mime: 'video/mp4' }
      ]
    })
    expect(handoffFileLines(projected).map((item) => item.label)).toEqual([
      'D:\\test-media\\demo_cover.png',
      'D:\\test-media\\demo_clip.mp4',
      'D:\\test-media\\demo_audio.wav',
      'src/app.ts'
    ])
    const onlyText: TypedArtifact[] = projected.filter((item) => item.kind === 'text')
    expect(handoffFileLines(onlyText)).toEqual([])
  })
})
