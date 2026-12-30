import React from 'react'
import { X } from 'lucide-react'
import { CommentMarkdownAsync } from '@/components/comment-markdown/comment-markdown-lazy'
import {
  isDisplayableMediaPath,
  type ArtifactPreviewMode,
  type TypedArtifact
} from '../../../../../shared/workflow/typed-artifacts'

type PreviewProps = {
  mode: ArtifactPreviewMode
  onModeChange: (mode: ArtifactPreviewMode) => void
  showTabs: boolean
  body: string
  diffContent: string
  artifacts: readonly TypedArtifact[]
  testId: string
}

function mediaArtifacts(artifacts: readonly TypedArtifact[]): TypedArtifact[] {
  return artifacts.filter(
    (item) => item.kind === 'image' || item.kind === 'audio' || item.kind === 'video'
  )
}

function diffKind(line: string): 'add' | 'del' | 'hunk' | 'context' {
  if (line.startsWith('+') && !line.startsWith('+++')) {
    return 'add'
  }
  if (line.startsWith('-') && !line.startsWith('---')) {
    return 'del'
  }
  if (line.startsWith('@@')) {
    return 'hunk'
  }
  return 'context'
}

const DIFF_LINE_CLASS = {
  add: 'bg-[#10B981]/15 text-[#34D399]',
  del: 'bg-[#EF4444]/15 text-[#FCA5A5]',
  hunk: 'bg-white/[0.04] text-[#A1A1AA]',
  context: 'text-[#E4E4E7]'
} as const

function DiffBlock({ content, testId }: { content: string; testId: string }): React.JSX.Element {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  return (
    <pre
      data-testid={testId}
      className="scrollbar-sleek overflow-x-auto whitespace-pre rounded-xl border border-white/[0.08] bg-[#141416] p-3 font-mono text-[11px]"
    >
      {lines.map((line, index) => {
        const kind = diffKind(line)
        return (
          <div
            key={`${kind}-${index}`}
            data-diff-kind={kind}
            className={`w-max min-w-full whitespace-pre ${DIFF_LINE_CLASS[kind]}`}
          >
            {line.length > 0 ? line : ' '}
          </div>
        )
      })}
    </pre>
  )
}

function ArtifactTabs({
  mode,
  onModeChange,
  diffContent,
  artifacts
}: {
  mode: ArtifactPreviewMode
  onModeChange: (mode: ArtifactPreviewMode) => void
  diffContent: string
  artifacts: readonly TypedArtifact[]
}): React.JSX.Element | null {
  const tabs: { id: ArtifactPreviewMode; label: string; testId: string }[] = []
  if (diffContent.trim()) {
    tabs.push({ id: 'diff', label: '代码 Diff', testId: 'blueprint-artifact-tab-diff' })
  }
  tabs.push({ id: 'body', label: '产出正文', testId: 'blueprint-artifact-tab-body' })
  const media = mediaArtifacts(artifacts)
  const files = artifacts.filter((item) => item.kind === 'file')
  if (media.length > 0 || files.length > 0) {
    tabs.push({
      id: media.length > 0 ? 'media' : 'files',
      label: '媒体与文件',
      testId: 'blueprint-artifact-tab-files'
    })
  }
  if (tabs.length < 2) {
    return null
  }
  return (
    <div className="mb-2 flex flex-wrap gap-2 text-[11px]">
      {tabs.map((tab) => {
        const active = mode === tab.id
        return (
          <button
            key={tab.testId}
            type="button"
            data-testid={tab.testId}
            onClick={() => onModeChange(tab.id)}
            className={
              active
                ? 'rounded-full bg-white/[0.08] px-2 py-0.5 text-[#F4F4F5]'
                : 'rounded-full px-2 py-0.5 text-[#A1A1AA] hover:bg-white/[0.06]'
            }
          >
            {tab.label}
          </button>
        )
      })}
    </div>
  )
}

function LibraryPanel({ artifacts }: { artifacts: readonly TypedArtifact[] }): React.JSX.Element {
  const media = mediaArtifacts(artifacts)
  const files = artifacts.filter((item) => item.kind === 'file')
  return (
    <div className="flex flex-col gap-2">
      {media.length > 0 ? (
        <div className="grid grid-cols-3 gap-1.5">
          {media.map((artifact) => (
            <MediaTile key={artifact.id} artifact={artifact} />
          ))}
        </div>
      ) : null}
      {files.map((artifact) => (
        <div
          key={artifact.id}
          className="truncate rounded-lg border border-white/[0.08] bg-[#141416] px-2.5 py-2 font-mono text-[11px] text-[#D4D4D8]"
        >
          {artifact.path || artifact.name}
        </div>
      ))}
    </div>
  )
}

export function BlueprintArtifactPreview({
  mode,
  onModeChange,
  showTabs,
  body,
  diffContent,
  artifacts,
  testId
}: PreviewProps): React.JSX.Element {
  const library = mode === 'media' || mode === 'files'
  return (
    <div className="flex flex-col">
      {showTabs ? (
        <ArtifactTabs
          mode={mode}
          onModeChange={onModeChange}
          diffContent={diffContent}
          artifacts={artifacts}
        />
      ) : null}
      {mode === 'diff' ? (
        <DiffBlock content={diffContent.trim() || body} testId={testId} />
      ) : library ? (
        <div data-testid={testId}>
          <LibraryPanel artifacts={artifacts} />
        </div>
      ) : (
        <div
          data-testid={testId}
          className="orca-orch-markdown rounded-xl border border-white/[0.08] bg-[#141416] p-3 text-xs"
        >
          {body ? <CommentMarkdownAsync content={body} /> : null}
        </div>
      )}
    </div>
  )
}

export function BlueprintOutputReader({
  title,
  mode,
  onModeChange,
  onClose,
  body,
  diffContent,
  artifacts
}: {
  title: string
  mode: ArtifactPreviewMode
  onModeChange: (mode: ArtifactPreviewMode) => void
  onClose: () => void
  body: string
  diffContent: string
  artifacts: readonly TypedArtifact[]
}): React.JSX.Element {
  return (
    <div
      role="dialog"
      aria-label="放大阅读"
      data-testid="blueprint-output-reader"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-8"
      onClick={onClose}
    >
      <div
        className="flex max-h-[80vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-white/[0.1] bg-[#0F0F11] p-6"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <span className="text-sm font-medium text-[#F4F4F5]">{title}</span>
          <button
            type="button"
            aria-label="关闭阅读"
            onClick={onClose}
            className="rounded p-1 text-[#A1A1AA] hover:bg-white/[0.08]"
          >
            <X size={14} />
          </button>
        </div>
        <div className="scrollbar-sleek min-h-0 flex-1 overflow-auto">
          <BlueprintArtifactPreview
            mode={mode}
            onModeChange={onModeChange}
            showTabs
            body={body}
            diffContent={diffContent}
            artifacts={artifacts}
            testId="blueprint-reader-output"
          />
        </div>
      </div>
    </div>
  )
}

function MediaTile({ artifact }: { artifact: TypedArtifact }): React.JSX.Element {
  const src = isDisplayableMediaPath(artifact.path) ? artifact.path : null
  if (artifact.kind === 'image' && src) {
    return <img src={src} alt={artifact.name} className="h-16 w-full rounded-md object-cover" />
  }
  if (artifact.kind === 'audio' && src) {
    return <audio controls src={src} className="w-full" />
  }
  if (artifact.kind === 'video' && src) {
    return <video controls src={src} className="h-20 w-full rounded-md" />
  }
  return (
    <div className="flex h-16 items-center justify-center rounded-md border border-white/[0.08] bg-[#141416] px-1 text-center text-[10px] text-[#A1A1AA]">
      {artifact.name}
    </div>
  )
}
