import React, { useEffect, useState } from 'react'
import { Check, HelpCircle } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { CommentMarkdownAsync } from '@/components/comment-markdown/comment-markdown-lazy'
import type { AutonomousAskUserPrompt } from '../../../../../shared/workflow/workflow-types'

type AutonomousQuestionCardProps = {
  prompt: AutonomousAskUserPrompt
  submitting: boolean
  onSubmit: (selectedOption: string | null, freeText: string | null) => Promise<boolean>
}

export function AutonomousQuestionCard({
  prompt,
  submitting,
  onSubmit
}: AutonomousQuestionCardProps): React.JSX.Element {
  const defaultIdx =
    prompt.recommendedIndex >= 0 && prompt.recommendedIndex < prompt.options.length
      ? prompt.recommendedIndex
      : 0
  const [selectedIdx, setSelectedIdx] = useState<number | null>(
    prompt.options.length > 0 ? defaultIdx : null
  )
  const [freeText, setFreeText] = useState('')

  useEffect(() => {
    setSelectedIdx(prompt.options.length > 0 ? defaultIdx : null)
    setFreeText('')
  }, [prompt.stepIndex, prompt.createdAt, defaultIdx, prompt.options.length])

  const selectedOption = selectedIdx !== null ? (prompt.options[selectedIdx] ?? null) : null
  const canSubmit = !submitting && Boolean(selectedOption || freeText.trim())

  const handleConfirm = async (): Promise<void> => {
    if (!canSubmit) {
      return
    }
    const ok = await onSubmit(selectedOption, freeText.trim() || null)
    if (ok) {
      setFreeText('')
    }
  }

  return (
    <div
      data-testid="autonomous-question-card"
      className="orca-orch-elevated flex flex-col gap-3.5 rounded-2xl border border-[#F59E0B]/30 bg-[#141416] p-4"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#F59E0B]/15 text-[#F59E0B]">
          <HelpCircle size={13} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div
            data-testid="autonomous-question-title"
            className="text-[13.5px] font-medium text-[#F4F4F5]"
          >
            {prompt.title || '需要你确认一个细节'}
          </div>
          <div className="orca-orch-markdown mt-1.5 text-[13px] text-[#D4D4D8]">
            <CommentMarkdownAsync content={prompt.question} />
          </div>
        </div>
      </div>

      {prompt.options.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {prompt.options.map((opt, idx) => {
            const active = selectedIdx === idx
            const isRecommended = idx === defaultIdx
            return (
              <button
                key={`${idx}_${opt}`}
                type="button"
                data-testid={`autonomous-option-${idx}`}
                disabled={submitting}
                onClick={() => setSelectedIdx(idx)}
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors',
                  active
                    ? 'border-white/30 bg-[#232327] text-[#F4F4F5]'
                    : 'border-white/[0.08] bg-[#1C1C1F]/70 text-[#D4D4D8] hover:border-white/[0.16] hover:bg-[#1C1C1F]'
                )}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={cn(
                      'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                      active
                        ? 'border-[#FFFFFF] bg-[#FFFFFF] text-[#09090B]'
                        : 'border-white/20 bg-transparent text-transparent'
                    )}
                  >
                    <Check size={10} strokeWidth={3} aria-hidden />
                  </span>
                  <span className="break-words">{opt}</span>
                </div>
                {isRecommended ? (
                  <span className="shrink-0 rounded bg-[#F59E0B]/15 px-1.5 py-0.5 text-[10px] font-medium text-[#FCD34D]">
                    推荐
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      ) : null}

      <div className="flex items-center gap-2 pt-0.5">
        <input
          type="text"
          data-testid="autonomous-reply-input"
          disabled={submitting}
          value={freeText}
          onChange={(e) => setFreeText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void handleConfirm()
            }
          }}
          placeholder="或者输入其他要求…"
          className="min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-[#0A0A0B] px-3 py-2 text-xs text-[#F4F4F5] placeholder:text-[#71717A] focus:border-white/25 focus:outline-none"
        />
        <button
          type="button"
          data-testid="autonomous-confirm-btn"
          disabled={!canSubmit}
          onClick={() => void handleConfirm()}
          className="orca-orch-cta inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3.5 text-xs disabled:opacity-40"
        >
          <span>确认并继续</span>
        </button>
      </div>
    </div>
  )
}
