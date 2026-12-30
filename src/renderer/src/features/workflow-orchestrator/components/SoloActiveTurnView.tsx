import React from 'react'
import { ShieldAlert, Square, Wrench } from 'lucide-react'
import { CommentMarkdownAsync } from '@/components/comment-markdown/comment-markdown-lazy'
import type { SoloActiveTurnSnapshot } from '../../../../../shared/workflow/workflow-phase6d-types'
import { SoloThinkingBlock } from './SoloThinkingBlock'
import { cliDisplayName } from './status-helpers'

type SoloActiveTurnViewProps = {
  threadId: string
  activeTurn: SoloActiveTurnSnapshot
  onCancel: (threadId: string) => void
  onResolveApproval: (
    threadId: string,
    approvalId: string,
    decision: 'allow_once' | 'reject_once' | 'cancel' | 'select_option',
    optionId?: string
  ) => void
}

export function SoloActiveTurnView({
  threadId,
  activeTurn,
  onCancel,
  onResolveApproval
}: SoloActiveTurnViewProps): React.JSX.Element {
  return (
    <div data-testid="solo-active-turn" className="flex flex-col gap-4">
      <div className="ml-auto max-w-[82%] rounded-xl border border-white/[0.08] bg-[#1C1C1F] px-4 py-2.5 text-[13.5px] leading-relaxed text-[#F4F4F5] whitespace-pre-wrap">
        {activeTurn.userMessage}
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2 text-xs text-[#A1A1AA]">
          <div className="flex items-center gap-2">
            <span className="orca-orch-vital-running h-1.5 w-1.5 rounded-full" />
            <span className="font-medium text-[#F4F4F5]">{cliDisplayName(activeTurn.cliId)}</span>
            {activeTurn.model ? <span>· {activeTurn.model}</span> : null}
            {activeTurn.status === 'waiting_approval' ? (
              <span className="text-[#F59E0B]">· 等待你确认操作</span>
            ) : null}
          </div>
          <button
            type="button"
            data-testid="solo-stop-btn"
            onClick={() => onCancel(threadId)}
            className="inline-flex h-6 items-center gap-1 rounded border border-white/[0.1] bg-[#141416] px-2 text-[11px] text-[#D4D4D8] hover:border-[#EF4444]/40 hover:text-[#FCA5A5]"
          >
            <Square size={9} fill="currentColor" aria-hidden />
            <span>停止</span>
          </button>
        </div>

        {activeTurn.activityText ? (
          <div data-testid="solo-live-activity" className="text-[12px] text-[#A1A1AA]">
            {activeTurn.activityText}
          </div>
        ) : null}

        <SoloThinkingBlock
          text={activeTurn.thinkingText ?? ''}
          startedAt={activeTurn.thinkingStartedAt}
          assistantStarted={Boolean(activeTurn.assistantText.trim())}
          frozenMs={activeTurn.thinkingMs}
        />

        {activeTurn.toolActions.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[#A1A1AA]">
            {activeTurn.toolActions.map((act) => (
              <span
                key={act.toolCallId}
                className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#141416] px-2 py-0.5"
              >
                <Wrench size={10} className="text-[#71717A]" aria-hidden />
                <span>{act.label}</span>
              </span>
            ))}
          </div>
        ) : null}

        {activeTurn.assistantText ? (
          <div data-testid="solo-live-markdown" className="orca-orch-markdown">
            <CommentMarkdownAsync content={activeTurn.assistantText} />
          </div>
        ) : null}

        {activeTurn.pendingApproval ? (
          <div
            data-testid="solo-approval-bar"
            className="mt-1 flex flex-col gap-2.5 rounded-xl border border-[#F59E0B]/35 bg-[#141416] p-3.5 text-xs"
          >
            <div className="flex items-start gap-2 text-[#FCD34D]">
              <ShieldAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="font-medium text-[#F4F4F5]">{activeTurn.pendingApproval.title}</div>
                {activeTurn.pendingApproval.detail ? (
                  <div className="mt-0.5 text-[11px] text-[#A1A1AA]">
                    {activeTurn.pendingApproval.detail}
                  </div>
                ) : null}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {activeTurn.pendingApproval.kind === 'question' ? (
                activeTurn.pendingApproval.options.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      onResolveApproval(
                        threadId,
                        activeTurn.pendingApproval!.approvalId,
                        'select_option',
                        opt.id
                      )
                    }
                    className="rounded-lg border border-white/[0.12] bg-[#1C1C1F] px-3 py-1 text-xs text-[#F4F4F5] hover:bg-[#27272B]"
                  >
                    {opt.label}
                  </button>
                ))
              ) : (
                <>
                  <button
                    type="button"
                    data-testid="solo-approval-allow-btn"
                    onClick={() =>
                      onResolveApproval(
                        threadId,
                        activeTurn.pendingApproval!.approvalId,
                        'allow_once'
                      )
                    }
                    className="rounded-lg border border-[#10B981]/40 bg-[#10B981]/15 px-3 py-1 text-xs font-medium text-[#34D399] hover:bg-[#10B981]/25"
                  >
                    允许一次
                  </button>
                  <button
                    type="button"
                    data-testid="solo-approval-reject-btn"
                    onClick={() =>
                      onResolveApproval(
                        threadId,
                        activeTurn.pendingApproval!.approvalId,
                        'reject_once'
                      )
                    }
                    className="rounded-lg border border-white/[0.12] bg-[#1C1C1F] px-3 py-1 text-xs text-[#D4D4D8] hover:bg-[#27272B]"
                  >
                    拒绝
                  </button>
                </>
              )}
              <button
                type="button"
                data-testid="solo-approval-cancel-btn"
                onClick={() =>
                  onResolveApproval(threadId, activeTurn.pendingApproval!.approvalId, 'cancel')
                }
                className="rounded-lg border border-[#EF4444]/30 bg-[#EF4444]/10 px-3 py-1 text-xs text-[#FCA5A5] hover:bg-[#EF4444]/20"
              >
                取消
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
