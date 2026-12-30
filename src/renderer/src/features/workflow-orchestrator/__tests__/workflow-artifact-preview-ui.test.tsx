// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { LocalFileContent } from '../../../../../shared/file-content/local-file-content'
import type {
  NodeRuntimeRecord,
  WorkflowNodeDetailResult,
  WorkflowRunSnapshot,
  WorkflowRunState
} from '../../../../../shared/workflow/workflow-types'
import type { TypedArtifact } from '../../../../../shared/workflow/typed-artifacts'
import { BlueprintExecutionLive } from '../components/BlueprintExecutionLive'
import { AudioTrackList } from '../components/artifact-preview/AudioTrackList'
import { DiffFoldList } from '../components/artifact-preview/DiffFoldList'
import { ImageLightbox } from '../components/artifact-preview/ImageAssets'
import { VideoAssetList } from '../components/artifact-preview/VideoAssets'
import { WideDiffReview } from '../components/artifact-preview/WideDiffReview'
import { resetAudioBus, resetVideoBus } from '../components/artifact-preview/media-buses'

vi.mock('@/components/comment-markdown/comment-markdown-lazy', () => ({
  CommentMarkdownAsync: ({ content }: { content: string }) => <div>{content}</div>
}))

type ReadArgs = { filePath: string; rangePreview?: boolean; access?: { kind: string } }

const reads: ReadArgs[] = []

function installMediaReader(): void {
  reads.length = 0
  const api = {
    fs: {
      readFile: async (args: ReadArgs): Promise<LocalFileContent> => {
        reads.push(args)
        return {
          content: '',
          isBinary: true,
          mediaUrl: `orca-media://file/${encodeURIComponent(args.filePath)}`,
          size: 2048
        }
      }
    }
  }
  Object.assign(window, { api })
}

afterEach(() => {
  cleanup()
  resetAudioBus()
  resetVideoBus()
  Reflect.deleteProperty(window, 'api')
})

function fileDiff(path: string, added: string, removed = ''): string {
  const oldCount = removed ? 1 : 0
  const newCount = added ? 1 : 0
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1,${oldCount} +1,${newCount} @@`,
    removed ? `-${removed}` : '',
    added ? `+${added}` : ''
  ]
    .filter(Boolean)
    .join('\n')
}

function manyDiffs(count: number): string {
  return Array.from({ length: count }, (_, index) =>
    fileDiff(`src/file-${index}.ts`, `line-${index}`)
  ).join('\n')
}

function media(id: string, kind: TypedArtifact['kind'], path: string): TypedArtifact {
  return {
    id,
    kind,
    name: path.split('\\').pop() ?? path,
    path,
    relativePath: path,
    mime: kind === 'image' ? 'image/png' : kind === 'audio' ? 'audio/wav' : 'video/mp4',
    summary: '',
    metadata: {},
    sourceNodeId: 'media',
    sourceNodeTitle: '素材'
  }
}

const node = {
  nodeId: 'media',
  title: '素材',
  nodeKind: 'ai' as const,
  cliId: 'grok' as const,
  model: 'grok-4.6',
  effort: 'low' as const,
  prompt: '产出',
  readonly: false
}

const snapshot = {
  run: { repoPath: 'D:\\repo' },
  blueprintState: {
    attempts: [],
    rejectHistory: [],
    blueprint: { stages: [] },
    outputPromotion: {
      targetDir: 'D:\\promoted',
      copied: [],
      conflicts: [],
      copiedCount: 0
    }
  }
} as unknown as WorkflowRunSnapshot

function renderLive(args: {
  status: 'Running' | 'Done' | 'WaitingApproval'
  nodeId?: string
  history?: boolean
  chunks?: string[]
  artifacts?: { name: string; relativePath: string; mime: string }[]
  changedFiles?: { path: string; status?: string; isBinary?: boolean; sizeBytes?: number }[]
  diff?: string
  summary?: string
  runState?: WorkflowRunState
  waitingGate?: boolean
  sandboxDir?: string
  repoPath?: string
  copiedCount?: number
}) {
  const repoPath = args.repoPath ?? 'D:\\repo'
  const liveSnapshot = args.runState
    ? ({
        run: { repoPath, state: args.runState },
        nodes: args.waitingGate
          ? [{ nodeId: 'gate', status: 'WaitingApproval', approvalPhase: null }]
          : [],
        blueprintState: {
          attempts: [],
          rejectHistory: [],
          blueprint: { stages: [] },
          pendingInput: null,
          outputPromotion: {
            targetDir: repoPath,
            copied: args.copiedCount ? ['window_pose.jpg'] : [],
            conflicts: [],
            copiedCount: args.copiedCount ?? 0
          }
        }
      } as unknown as WorkflowRunSnapshot)
    : snapshot
  return render(
    <BlueprintExecutionLive
      historyReplay={args.history ?? false}
      node={{ ...node, nodeId: args.nodeId ?? node.nodeId }}
      snapshot={liveSnapshot}
      runtime={
        {
          status: args.status,
          attemptSeq: 1,
          attemptStartedAt: '2026-01-01T00:00:00.000Z',
          worktreePath: args.sandboxDir ?? 'C:\\sandbox\\media',
          usage: { durationMs: 10, inputTokens: 1, outputTokens: 1, retryCount: 0 }
        } as NodeRuntimeRecord
      }
      detail={
        {
          blueprintAttempts: [],
          manifest: {
            summary: args.summary ?? '执行正文',
            changedFiles: args.changedFiles ?? [],
            artifacts: (args.artifacts ?? []).map((item) => ({
              name: item.name,
              relativePath: item.relativePath,
              snapshotPath: '',
              sha256: 'abc',
              sizeBytes: 10,
              isBinary: true
            }))
          },
          diff: { available: Boolean(args.diff), content: args.diff ?? '' },
          rejectHistory: []
        } as unknown as WorkflowNodeDetailResult
      }
      liveChunks={args.chunks ?? []}
    />
  )
}

describe('artifact preview drawer', () => {
  it('previews the staging sandbox until gate release writes the target directory', async () => {
    installMediaReader()
    const staging = 'D:\\.orca-wf-stage\\run_gate\\draw-a1'
    const view = renderLive({
      status: 'Done',
      runState: 'Running',
      waitingGate: true,
      sandboxDir: staging,
      repoPath: 'D:\\test-media',
      artifacts: [
        {
          name: 'window_pose.jpg',
          relativePath: 'D:\\test-media\\window_pose.jpg',
          mime: 'image/jpeg'
        }
      ]
    })
    expect(screen.getByTestId('blueprint-staging-badge').textContent).toBe('暂存预览 · 未落盘')
    expect(screen.getByTestId('blueprint-output-dir').textContent).toBe(staging)
    await waitFor(() => {
      expect(reads.some((item) => item.filePath === `${staging}\\window_pose.jpg`)).toBe(true)
    })
    expect(reads.some((item) => item.filePath === 'D:\\test-media\\window_pose.jpg')).toBe(false)
    view.rerender(
      <BlueprintExecutionLive
        node={node}
        snapshot={
          {
            run: { repoPath: 'D:\\test-media', state: 'Completed' },
            nodes: [],
            blueprintState: {
              attempts: [],
              rejectHistory: [],
              blueprint: { stages: [] },
              outputPromotion: {
                targetDir: 'D:\\test-media',
                copied: ['window_pose.jpg'],
                conflicts: [],
                copiedCount: 1
              }
            }
          } as unknown as WorkflowRunSnapshot
        }
        runtime={
          {
            status: 'Done',
            attemptSeq: 1,
            attemptStartedAt: '2026-01-01T00:00:00.000Z',
            worktreePath: staging,
            usage: { durationMs: 10, inputTokens: 1, outputTokens: 1, retryCount: 0 }
          } as NodeRuntimeRecord
        }
        detail={
          {
            blueprintAttempts: [],
            manifest: {
              summary: '执行正文',
              changedFiles: [],
              artifacts: [
                {
                  name: 'window_pose.jpg',
                  relativePath: 'window_pose.jpg',
                  snapshotPath: '',
                  sha256: 'abc',
                  sizeBytes: 10,
                  isBinary: true
                }
              ]
            },
            diff: { available: false, content: '' },
            rejectHistory: []
          } as unknown as WorkflowNodeDetailResult
        }
      />
    )
    expect(screen.queryByTestId('blueprint-staging-badge')).toBeNull()
    expect(screen.getByTestId('blueprint-output-dir').textContent).toBe('D:\\test-media')
    await waitFor(() => {
      expect(reads.some((item) => item.filePath === 'D:\\test-media\\window_pose.jpg')).toBe(true)
    })
  })

  it('keeps one diff open at a time and collapses bulk lists to five rows', () => {
    const { rerender } = render(
      <DiffFoldList
        diffContent={fileDiff('src/only.ts', 'only-line')}
        onOpenWide={() => undefined}
      />
    )
    fireEvent.click(screen.getByTestId('artifact-diff-file'))
    expect(screen.getByTestId('artifact-diff-body').textContent).toContain('+only-line')
    expect(screen.queryByTestId('artifact-diff-rest')).toBeNull()

    rerender(<DiffFoldList diffContent={manyDiffs(4)} onOpenWide={() => undefined} />)
    const four = screen.getAllByTestId('artifact-diff-file')
    expect(four).toHaveLength(4)
    fireEvent.click(four[0])
    fireEvent.click(screen.getAllByTestId('artifact-diff-file')[1])
    expect(screen.getAllByTestId('artifact-diff-body')).toHaveLength(1)
    expect(screen.getAllByTestId('artifact-diff-file')[0].getAttribute('aria-expanded')).toBe(
      'false'
    )
    expect(screen.getAllByTestId('artifact-diff-file')[1].getAttribute('aria-expanded')).toBe(
      'true'
    )

    rerender(<DiffFoldList diffContent={manyDiffs(20)} onOpenWide={() => undefined} />)
    expect(screen.getAllByTestId('artifact-diff-file')).toHaveLength(5)
    expect(screen.getByTestId('artifact-diff-rest').textContent).toContain('展开其余 15 个文件')
    expect(screen.getByTestId('artifact-diff-wide-more').textContent).toContain('宽屏审查')
    fireEvent.click(screen.getByTestId('artifact-diff-rest'))
    expect(screen.getAllByTestId('artifact-diff-file')).toHaveLength(20)
  })

  it('switches the wide diff and expands an unchanged-line capsule', () => {
    const context = Array.from({ length: 10 }, (_, index) => ` ctx-${index}`).join('\n')
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,10 +1,11 @@',
      context,
      '+added-a',
      'diff --git a/src/b.ts b/src/b.ts',
      '--- a/src/b.ts',
      '+++ b/src/b.ts',
      '@@ -1 +1 @@',
      '+added-b'
    ].join('\n')
    render(<WideDiffReview diffContent={diff} />)
    expect(screen.getByTestId('artifact-context-fold').textContent).toBe('+10 行')
    expect(screen.getByTestId('artifact-wide-diff-pane').textContent).not.toContain('ctx-0')
    fireEvent.click(screen.getByTestId('artifact-context-fold'))
    expect(screen.getByTestId('artifact-wide-diff-pane').textContent).toContain('ctx-0')
    fireEvent.change(screen.getByTestId('artifact-diff-filter'), { target: { value: 'b.ts' } })
    const matches = screen.getAllByTestId('artifact-wide-diff-file')
    expect(matches).toHaveLength(1)
    fireEvent.click(matches[0])
    expect(screen.getByTestId('artifact-wide-diff-pane').textContent).toContain('+added-b')
    expect(screen.getByTestId('artifact-wide-diff-pane').textContent).not.toContain('+added-a')
  })

  it('activates the asset tab and loads Windows png, wav, and mp4 without file URLs', async () => {
    installMediaReader()
    const images = [
      'D:\\test-media\\demo_cover.png',
      ...Array.from({ length: 6 }, (_, index) => `D:\\test-media\\extra-${index}.png`)
    ]
    renderLive({
      status: 'Done',
      artifacts: [
        ...images.map((relativePath) => ({
          name: relativePath.split('\\').pop() ?? relativePath,
          relativePath,
          mime: 'image/png'
        })),
        {
          name: 'demo_audio.wav',
          relativePath: 'D:\\test-media\\demo_audio.wav',
          mime: 'audio/wav'
        },
        {
          name: 'demo_extra.wav',
          relativePath: 'D:\\test-media\\demo_extra.wav',
          mime: 'audio/wav'
        },
        { name: 'demo_clip.mp4', relativePath: 'D:\\test-media\\demo_clip.mp4', mime: 'video/mp4' }
      ]
    })
    expect(screen.getByTestId('blueprint-artifact-tab-assets').getAttribute('aria-selected')).toBe(
      'true'
    )
    expect(screen.getByTestId('blueprint-output-dir').textContent).toBe('D:\\promoted')
    expect(screen.getByTestId('artifact-image-overflow').textContent).toBe('+1 张')
    expect(document.querySelector('video')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /demo_clip\.mp4/ }))
    await waitFor(() => {
      const video = document.querySelector('video')
      expect(video?.getAttribute('src') ?? '').toMatch(/^orca-media:/)
    })
    expect(document.querySelectorAll('video')).toHaveLength(1)
    const play = screen.getAllByRole('button', { name: /播放/ })
    fireEvent.click(play[0])
    await waitFor(() => expect(document.querySelectorAll('audio')).toHaveLength(1))
    fireEvent.click(screen.getAllByRole('button', { name: /^播放 / })[0])
    await waitFor(() => {
      const tracks = screen.getAllByTestId('artifact-audio-track')
      expect(tracks[0].getAttribute('data-playing')).toBe('false')
      expect(tracks[1].getAttribute('data-playing')).toBe('true')
      expect(document.querySelectorAll('audio')).toHaveLength(1)
    })
    expect(reads.some((item) => item.filePath === 'D:\\test-media\\demo_cover.png')).toBe(true)
    expect(reads.some((item) => item.filePath === 'D:\\test-media\\demo_audio.wav')).toBe(true)
    expect(reads.some((item) => item.filePath === 'D:\\test-media\\demo_clip.mp4')).toBe(true)
    expect(
      reads.every((item) => item.rangePreview === true && item.access?.kind === 'user-file')
    ).toBe(true)
    expect(reads.every((item) => !item.filePath.startsWith('file:'))).toBe(true)
    expect(
      [...document.querySelectorAll('img,audio,video')].every(
        (node) => !String(node.getAttribute('src') ?? '').startsWith('file:')
      )
    ).toBe(true)
  })

  it('folds extra video and audio rows', () => {
    const videos = Array.from({ length: 5 }, (_, index) =>
      media(`v${index}`, 'video', `D:\\test-media\\clip-${index}.mp4`)
    )
    const audios = Array.from({ length: 6 }, (_, index) =>
      media(`a${index}`, 'audio', `D:\\test-media\\tone-${index}.wav`)
    )
    render(
      <div>
        <VideoAssetList
          artifacts={videos}
          baseDir="D:\\test-media"
          onOpenTheater={() => undefined}
        />
        <AudioTrackList artifacts={audios} baseDir="D:\\test-media" capped />
      </div>
    )
    expect(screen.getByTestId('artifact-video-rest').textContent).toContain('展开其余 1 段')
    expect(screen.getAllByTestId('artifact-video-card')).toHaveLength(4)
    expect(screen.getByTestId('artifact-audio-rest').textContent).toContain('展开其余 1 条')
    expect(screen.getAllByTestId('artifact-audio-track')).toHaveLength(5)
    expect(document.querySelector('video')).toBeNull()
  })

  it('steps the lightbox with the arrow keys', () => {
    const images = [
      media('one', 'image', 'data:image/png;base64,aaa'),
      media('two', 'image', 'data:image/png;base64,bbb')
    ]
    images[0].name = 'one.png'
    images[1].name = 'two.png'
    render(<ImageLightbox artifacts={images} baseDir="" startIndex={0} onBack={() => undefined} />)
    expect(screen.getByText('one.png')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByText('two.png')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(screen.getByText('one.png')).toBeTruthy()
  })

  it('renders png and wav from binary diff lines and keeps other binaries', async () => {
    installMediaReader()
    renderLive({
      status: 'Done',
      summary: '生成封面和音频',
      diff: [
        'Binary files /dev/null and b/demo_cover.png differ',
        'Binary files /dev/null and b/demo_audio.wav differ',
        'Binary files /dev/null and b/payload.bin differ'
      ].join('\n')
    })
    expect(screen.getByTestId('blueprint-artifact-tab-assets').getAttribute('aria-selected')).toBe(
      'true'
    )
    await waitFor(() => {
      expect(screen.getByTestId('artifact-image-frame').getAttribute('src') ?? '').toMatch(
        /^orca-media:/
      )
    })
    expect(screen.getByRole('button', { name: /播放 demo_audio\.wav/ })).toBeTruthy()
    const rows = screen.getAllByTestId('artifact-diff-file')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.getAttribute('data-path')).toBe('payload.bin')
    expect(rows[0]?.textContent).toContain('二进制')
    expect(reads.some((item) => item.filePath === 'D:\\promoted\\demo_cover.png')).toBe(true)
    expect(
      reads.every((item) => item.rangePreview === true && item.access?.kind === 'user-file')
    ).toBe(true)
  })

  it('renders promoted media when history only stored binary changed files', async () => {
    installMediaReader()
    renderLive({
      status: 'Done',
      summary: '生成封面和音频',
      changedFiles: [
        { path: 'demo_cover.png', status: 'A', isBinary: true, sizeBytes: 50715 },
        { path: 'demo_audio.wav', status: 'A', isBinary: true, sizeBytes: 88244 }
      ]
    })
    expect(screen.getByTestId('blueprint-artifact-tab-assets').getAttribute('aria-selected')).toBe(
      'true'
    )
    await waitFor(() => {
      expect(screen.getByTestId('artifact-image-frame').getAttribute('src') ?? '').toMatch(
        /^orca-media:/
      )
    })
    expect(screen.getByRole('button', { name: /播放 demo_audio\.wav/ })).toBeTruthy()
    expect(screen.queryByTestId('artifact-diff-file')).toBeNull()
    expect(reads.some((item) => item.filePath === 'D:\\promoted\\demo_audio.wav')).toBe(false)
  })

  it('shows a filename and the grant error instead of a blank asset tab', async () => {
    Object.assign(window, {
      api: {
        fs: {
          readFile: async () => {
            throw new Error('授权被拒绝')
          }
        }
      }
    })
    renderLive({
      status: 'Done',
      summary: '生成封面',
      changedFiles: [{ path: 'demo_cover.png', status: 'A', isBinary: true }]
    })
    await waitFor(() => {
      const fallback = screen.getByTestId('artifact-media-fallback')
      expect(fallback.textContent).toContain('demo_cover.png')
      expect(fallback.textContent).toContain('授权被拒绝')
      expect(fallback.textContent).toContain('打开所在文件夹')
    })
    expect(screen.getByTestId('blueprint-artifact-tab-assets').getAttribute('aria-selected')).toBe(
      'true'
    )
  })

  it('hides asset tabs for text-only nodes', () => {
    renderLive({ status: 'Done', summary: '只有正文' })
    expect(screen.queryByTestId('blueprint-artifact-tab-assets')).toBeNull()
    expect(screen.getByText('只有正文')).toBeTruthy()
  })

  it('scrolls a live node to the bottom and resets completed or history replay to the top', () => {
    const view = renderLive({ status: 'Running', chunks: ['第一段输出'] })
    const scroller = screen.getByTestId('blueprint-live-scroller')
    let scrollTop = 0
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value
      }
    })
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => 500 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 120 })
    view.rerender(
      <BlueprintExecutionLive
        node={node}
        snapshot={snapshot}
        runtime={
          {
            status: 'Running',
            attemptSeq: 1,
            attemptStartedAt: '2026-01-01T00:00:00.000Z',
            worktreePath: 'C:\\sandbox\\media',
            usage: { durationMs: 10, inputTokens: 1, outputTokens: 1, retryCount: 0 }
          } as NodeRuntimeRecord
        }
        detail={
          {
            manifest: { summary: '执行正文', artifacts: [] },
            diff: { available: false, content: '' },
            rejectHistory: []
          } as unknown as WorkflowNodeDetailResult
        }
        liveChunks={['第一段输出', '第二段输出']}
      />
    )
    expect(scrollTop).toBe(0)
    expect(screen.getByTestId('blueprint-node-live-output').textContent).toContain('执行正文')
    expect(screen.getByTestId('blueprint-execution-process').textContent).toContain('第二段输出')
    expect(screen.getByTestId('blueprint-output-dir').textContent).toBe('C:\\sandbox\\media')
    expect(screen.getByTestId('blueprint-staging-badge').textContent).toBe('暂存预览 · 未落盘')
    scrollTop = 10
    fireEvent.scroll(scroller)
    view.rerender(
      <BlueprintExecutionLive
        node={node}
        snapshot={snapshot}
        runtime={
          {
            status: 'Running',
            attemptSeq: 1,
            attemptStartedAt: '2026-01-01T00:00:00.000Z',
            worktreePath: 'C:\\sandbox\\media',
            usage: { durationMs: 10, inputTokens: 1, outputTokens: 1, retryCount: 0 }
          } as NodeRuntimeRecord
        }
        detail={
          {
            manifest: { summary: '执行正文', artifacts: [] },
            diff: { available: false, content: '' },
            rejectHistory: []
          } as unknown as WorkflowNodeDetailResult
        }
        liveChunks={['第一段输出', '第二段输出', '第三段输出']}
      />
    )
    expect(scrollTop).toBe(10)
    view.rerender(
      <BlueprintExecutionLive
        node={{ ...node, nodeId: 'done-node' }}
        snapshot={snapshot}
        runtime={
          {
            status: 'Done',
            attemptSeq: 1,
            attemptStartedAt: '2026-01-01T00:00:00.000Z',
            worktreePath: 'C:\\sandbox\\media',
            usage: { durationMs: 10, inputTokens: 1, outputTokens: 1, retryCount: 0 }
          } as NodeRuntimeRecord
        }
        detail={
          {
            manifest: { summary: '已完成正文', artifacts: [] },
            diff: { available: false, content: '' },
            rejectHistory: []
          } as unknown as WorkflowNodeDetailResult
        }
        liveChunks={[]}
      />
    )
    expect(scrollTop).toBe(0)
    scrollTop = 80
    view.rerender(
      <BlueprintExecutionLive
        historyReplay
        node={{ ...node, nodeId: 'history-node' }}
        snapshot={snapshot}
        runtime={
          {
            status: 'Running',
            attemptSeq: 1,
            attemptStartedAt: '2026-01-01T00:00:00.000Z',
            worktreePath: 'C:\\sandbox\\media',
            usage: { durationMs: 10, inputTokens: 1, outputTokens: 1, retryCount: 0 }
          } as NodeRuntimeRecord
        }
        detail={
          {
            manifest: { summary: '回放正文', artifacts: [] },
            diff: { available: false, content: '' },
            rejectHistory: []
          } as unknown as WorkflowNodeDetailResult
        }
        liveChunks={['回放不该贴底']}
      />
    )
    expect(scrollTop).toBe(0)
    expect(scroller.dataset.scrollAnchor).toBe('top')
  })
})
