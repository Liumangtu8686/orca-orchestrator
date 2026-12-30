import React from 'react'
import { Check, FastForward, Paperclip, Pause, Play, RotateCcw, X, Zap } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type {
  InjectionDeliveryMode,
  NodeRuntimeRecord
} from '../../../../../shared/workflow/workflow-types'
import type { DraftAttachment } from '../store/orchestrator-types'

type SpotlightFlowControlsProps = {
  readerMode: boolean
  status: NodeRuntimeRecord['status']
  nodeBusy: boolean
  blockedIdle: boolean
  isShell: boolean
  canEditConfig: boolean
  shellCmdValue: string
  shellCmdDirty: boolean
  onShellCmdChange: (value: string) => void
  onSaveShell: () => void
  instruction: string
  onInstructionChange: (value: string) => void
  deliveryMode: InjectionDeliveryMode
  onDeliveryMode: (mode: InjectionDeliveryMode) => void
  attachments: DraftAttachment[]
  onRemoveAttachment: (sourcePath: string) => void
  fileDragActive: boolean
  onDragOver: (event: React.DragEvent<HTMLDivElement>) => void
  onDragLeave: (event: React.DragEvent<HTMLDivElement>) => void
  onDrop: (event: React.DragEvent<HTMLDivElement>) => void
  onPickFiles: () => void
  onInject: () => void
  onApprove: () => void
  onPause: () => void
  onResume: () => void
  onForce: () => void
  onSkip: () => void
  onRetry: () => void
}

export function SpotlightFlowControls(props: SpotlightFlowControlsProps): React.JSX.Element | null {
  const showRetry = props.readerMode
    ? props.status === 'Error'
    : props.status === 'Done' ||
      props.status === 'Error' ||
      props.status === 'Skipped' ||
      props.status === 'Paused' ||
      props.status === 'WaitingApproval'
  const actions = (
    <div data-testid="spotlight-actions-row" className="flex flex-wrap items-center gap-2">
      {!props.readerMode && props.status === 'WaitingApproval' ? (
        <button
          type="button"
          data-testid="spotlight-approve-btn"
          disabled={props.nodeBusy}
          onClick={props.onApprove}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#F59E0B]/50 bg-[#F59E0B]/15 px-3 text-xs font-medium text-[#FCD34D] transition-colors hover:bg-[#F59E0B]/25 disabled:opacity-35"
        >
          <Check size={13} />
          <span>继续下一步</span>
        </button>
      ) : null}
      {!props.readerMode && props.status === 'Running' ? (
        <button
          type="button"
          data-testid="spotlight-pause-btn"
          disabled={props.nodeBusy}
          onClick={props.onPause}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#1C1C1F] px-3 text-xs font-medium text-[#D4D4D8] transition-colors hover:bg-[#232327] hover:text-[#F4F4F5] disabled:opacity-35"
        >
          <Pause size={12} />
          <span>暂停</span>
        </button>
      ) : null}
      {!props.readerMode && props.status === 'Paused' ? (
        <button
          type="button"
          data-testid="spotlight-resume-btn"
          disabled={props.nodeBusy}
          onClick={props.onResume}
          className="orca-orch-cta inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs disabled:opacity-35"
        >
          <Play size={12} fill="currentColor" />
          <span>恢复执行</span>
        </button>
      ) : null}
      {!props.readerMode && props.blockedIdle ? (
        <button
          type="button"
          data-testid="spotlight-force-btn"
          disabled={props.nodeBusy}
          onClick={props.onForce}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#1C1C1F] px-3 text-xs font-medium text-[#D4D4D8] transition-colors hover:bg-[#232327] hover:text-[#F4F4F5] disabled:opacity-35"
        >
          <Zap size={12} />
          <span>跳过依赖立即执行</span>
        </button>
      ) : null}
      {!props.readerMode && (props.status === 'Idle' || props.status === 'Paused') ? (
        <button
          type="button"
          data-testid="spotlight-skip-btn"
          disabled={props.nodeBusy}
          onClick={props.onSkip}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#1C1C1F] px-3 text-xs font-medium text-[#D4D4D8] transition-colors hover:bg-[#232327] hover:text-[#F4F4F5] disabled:opacity-35"
        >
          <FastForward size={12} />
          <span>跳过</span>
        </button>
      ) : null}
      {showRetry ? (
        <button
          type="button"
          data-testid="spotlight-retry-btn"
          disabled={props.nodeBusy}
          onClick={props.onRetry}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#1C1C1F] px-3 text-xs font-medium text-[#D4D4D8] transition-colors hover:bg-[#232327] hover:text-[#F4F4F5] disabled:opacity-35"
        >
          <RotateCcw size={12} />
          <span>销毁重跑</span>
        </button>
      ) : null}
    </div>
  )
  if (props.readerMode) {
    return showRetry ? actions : null
  }
  return (
    <>
      {actions}
      {props.isShell ? (
        <div className="flex flex-col gap-2 rounded-xl border border-white/[0.08] bg-[#0F0F11] p-3">
          <div className="flex items-center justify-between text-[11px] text-[#71717A]">
            <span>执行命令（0 Token）</span>
            {!props.canEditConfig ? <span>只读</span> : null}
          </div>
          <textarea
            rows={3}
            data-testid="spotlight-shell-command-input"
            readOnly={!props.canEditConfig}
            value={props.shellCmdValue}
            onChange={(e) => props.onShellCmdChange(e.target.value)}
            placeholder="pnpm test && tsc --noEmit"
            className="w-full resize-none bg-transparent font-mono text-[12.5px] leading-relaxed text-[#F4F4F5] placeholder:text-[#52525B] focus:outline-none"
          />
          {props.canEditConfig ? (
            <div className="flex justify-end">
              <button
                type="button"
                data-testid="spotlight-shell-save-btn"
                disabled={props.nodeBusy || !props.shellCmdDirty || !props.shellCmdValue.trim()}
                onClick={props.onSaveShell}
                className="orca-orch-cta inline-flex h-8 items-center rounded-lg px-3.5 text-xs disabled:opacity-35"
              >
                保存命令
              </button>
            </div>
          ) : null}
        </div>
      ) : (
        <div
          onDragOver={props.onDragOver}
          onDragLeave={props.onDragLeave}
          onDrop={props.onDrop}
          className={cn(
            'flex flex-col gap-2.5 rounded-xl border border-white/[0.08] bg-[#0F0F11] p-3 transition-colors',
            props.fileDragActive && 'border-white/30 bg-[#18181C]'
          )}
        >
          {props.attachments.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {props.attachments.map((att) => (
                <span
                  key={att.sourcePath}
                  title={att.sourcePath}
                  className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#1C1C1F] px-2 py-0.5 font-mono text-[11px] text-[#D4D4D8]"
                >
                  <span className="max-w-[180px] truncate">{att.displayName}</span>
                  <button
                    type="button"
                    onClick={() => props.onRemoveAttachment(att.sourcePath)}
                    className="text-[#71717A] hover:text-[#F4F4F5]"
                    aria-label={`移除 ${att.displayName}`}
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          ) : null}
          <textarea
            rows={3}
            data-testid="spotlight-inject-input"
            value={props.instruction}
            onChange={(e) => props.onInstructionChange(e.target.value)}
            placeholder="追加局部指令（仅作用于当前节点）…"
            className="w-full resize-none bg-transparent text-[13px] leading-relaxed text-[#F4F4F5] placeholder:text-[#71717A] focus:outline-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="spotlight-attach-btn"
                onClick={props.onPickFiles}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-white/[0.08] bg-[#1C1C1F] px-2.5 text-xs text-[#D4D4D8] hover:bg-[#232327]"
              >
                <Paperclip size={12} className="text-[#A1A1AA]" />
                <span>附件</span>
              </button>
              <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#141416] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => props.onDeliveryMode('graceful_turn_boundary')}
                  className={cn(
                    'rounded-md px-2 py-0.5 transition-colors',
                    props.deliveryMode === 'graceful_turn_boundary'
                      ? 'bg-[#232327] text-[#F4F4F5]'
                      : 'text-[#71717A] hover:text-[#D4D4D8]'
                  )}
                >
                  回合边界续跑
                </button>
                <button
                  type="button"
                  onClick={() => props.onDeliveryMode('interrupt_and_resume')}
                  className={cn(
                    'rounded-md px-2 py-0.5 transition-colors',
                    props.deliveryMode === 'interrupt_and_resume'
                      ? 'bg-[#232327] text-[#F4F4F5]'
                      : 'text-[#71717A] hover:text-[#D4D4D8]'
                  )}
                >
                  立即中断续跑
                </button>
              </div>
            </div>
            <button
              type="button"
              data-testid="spotlight-inject-submit-btn"
              disabled={props.nodeBusy || !props.instruction.trim()}
              onClick={props.onInject}
              className="orca-orch-cta inline-flex h-8 items-center rounded-lg px-3.5 text-xs"
            >
              注入并继续
            </button>
          </div>
        </div>
      )}
    </>
  )
}
