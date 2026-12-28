import React from 'react'
import { FolderOpen, Play, Square } from 'lucide-react'
import type { WorkflowBlueprint } from '../../../../../shared/workflow/workflow-types'

type BlueprintRunInputBarProps = {
  blueprint: WorkflowBlueprint
  values: Record<string, string>
  onChangeValue: (key: string, value: string) => void
  onRun: () => void
  onCancel?: () => void
  running: boolean
  submitting: boolean
}

export function BlueprintRunInputBar({
  blueprint,
  values,
  onChangeValue,
  onRun,
  onCancel,
  running,
  submitting
}: BlueprintRunInputBarProps): React.JSX.Element {
  const missingRequired = blueprint.inputs.some(
    (field) => field.required && !(values[field.key] ?? '').trim()
  )

  const handleSubmit = (e: React.FormEvent): void => {
    e.preventDefault()
    if (running || submitting || missingRequired) {
      return
    }
    onRun()
  }

  return (
    <div className="pointer-events-none sticky bottom-4 z-20 mx-auto mt-auto flex w-full max-w-[820px] justify-center px-6">
      <form
        data-testid="blueprint-run-input-bar"
        onSubmit={handleSubmit}
        className="pointer-events-auto flex w-full flex-wrap items-end gap-3 rounded-2xl border border-white/[0.1] bg-[#141416]/95 p-3 shadow-[0_18px_48px_rgba(0,0,0,0.65)] backdrop-blur-md"
      >
        {blueprint.inputs.map((field) => {
          const isDir = field.kind === 'directory'
          return (
            <label
              key={field.key}
              className={
                isDir
                  ? 'flex min-w-[190px] flex-1 flex-col gap-1'
                  : 'flex min-w-[240px] flex-[1.5] flex-col gap-1'
              }
            >
              <span className="flex items-center gap-1 text-[11px] font-medium text-[#A1A1AA]">
                {isDir ? <FolderOpen size={11} className="text-[#71717A]" aria-hidden /> : null}
                <span>{field.label}</span>
              </span>
              <input
                type="text"
                data-testid={`blueprint-input-${field.key}`}
                value={values[field.key] ?? ''}
                onChange={(e) => onChangeValue(field.key, e.target.value)}
                placeholder={
                  field.placeholder ??
                  (isDir ? '可选，留空则在隔离临时目录运行' : `请输入${field.label}…`)
                }
                className="h-9 w-full rounded-lg border border-white/[0.08] bg-[#0B0B0D] px-3 text-xs text-[#F4F4F5] placeholder:text-[#52525B] focus:border-[#10B981]/60 focus:outline-none"
              />
            </label>
          )
        })}

        {running && onCancel ? (
          <button
            type="button"
            data-testid="blueprint-cancel-run-btn"
            onClick={onCancel}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/15 px-4 text-xs font-medium text-[#FCA5A5] transition-colors hover:bg-[#EF4444]/25"
          >
            <Square size={11} fill="currentColor" aria-hidden />
            <span>停止运行</span>
          </button>
        ) : (
          <button
            type="submit"
            disabled={missingRequired || submitting}
            data-testid="blueprint-run-submit-btn"
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-[#10B981] px-4 text-xs font-semibold text-[#052E20] transition-colors hover:bg-[#34D399] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Play size={12} fill="currentColor" aria-hidden />
            <span>{submitting ? '启动中…' : '运行工作流'}</span>
          </button>
        )}
      </form>
    </div>
  )
}
