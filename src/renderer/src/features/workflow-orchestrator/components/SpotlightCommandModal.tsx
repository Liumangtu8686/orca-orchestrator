import React, { useEffect, useRef, useState } from 'react'
import { Settings, X } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type {
  InjectionDeliveryMode,
  NodeMcpPolicy,
  WorkflowCliId,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import { nodeDetailKey, useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import type { DraftAttachment, LiveLogLine } from '../store/orchestrator-types'
import {
  extractDroppedAttachments,
  mergeAttachments,
  pickLocalAttachments
} from '../utils/attachment-picker'
import { ContextWatermarkBadge } from './ContextWatermarkBadge'
import { HandoffNoticeStrip } from './HandoffNoticeStrip'
import { ModelEffortPopover } from './ModelEffortPopover'
import { NodeSandboxTabs } from './NodeSandboxTabs'
import { SpotlightFlowControls } from './SpotlightFlowControls'
import {
  cliDisplayName,
  effortShortLabelZh,
  formatDurationMs,
  nodeStatusDotClass,
  nodeStatusLabel
} from './status-helpers'

const EMPTY_LIVE_LOGS: LiveLogLine[] = []
const INTERNAL_ORCH_MIME = 'application/x-orca-orch-drag'

function hasUnsettledPredecessors(snapshot: WorkflowRunSnapshot, nodeId: string): boolean {
  const incoming = snapshot.run.spec.edges.filter((e) => e.to === nodeId)
  if (incoming.length === 0) {
    return false
  }
  const statusById = new Map(snapshot.nodes.map((n) => [n.nodeId, n.status]))
  return incoming.some((edge) => {
    const st = statusById.get(edge.from)
    return st !== 'Done' && st !== 'Skipped'
  })
}

/** Step 3: Spotlight centered frosted-glass command modal with status-scoped actions. */
export function SpotlightCommandModal(): React.JSX.Element | null {
  const target = useWorkflowOrchestratorStore((s) => s.inspectorTarget)
  const safetyPrompt = useWorkflowOrchestratorStore((s) => s.safetyPrompt)
  const applyModalTarget = useWorkflowOrchestratorStore((s) => s.applyModalTarget)
  const closeInspector = useWorkflowOrchestratorStore((s) => s.closeInspector)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const snapshot = useWorkflowOrchestratorStore((s) =>
    target ? (s.snapshotsByRunId[target.runId]?.snapshot ?? null) : null
  )
  const liveLogs = useWorkflowOrchestratorStore((s) =>
    target
      ? (s.snapshotsByRunId[target.runId]?.liveLogsByNode[target.nodeId] ?? EMPTY_LIVE_LOGS)
      : EMPTY_LIVE_LOGS
  )
  const detailKey = target ? nodeDetailKey(target.runId, target.nodeId) : null
  const detail = useWorkflowOrchestratorStore((s) =>
    detailKey ? (s.nodeDetailsByKey[detailKey] ?? null) : null
  )
  const loadingDetail = useWorkflowOrchestratorStore(
    (s) => Boolean(detailKey) && s.nodeDetailLoadingKey === detailKey
  )
  const inFlightActions = useWorkflowOrchestratorStore((s) => s.inFlightActions)
  const clis = useWorkflowOrchestratorStore((s) => s.clis)
  const clisLoading = useWorkflowOrchestratorStore((s) => s.clisLoading)
  const refreshClis = useWorkflowOrchestratorStore((s) => s.refreshClis)
  const approveNode = useWorkflowOrchestratorStore((s) => s.approveNode)
  const pauseNode = useWorkflowOrchestratorStore((s) => s.pauseNode)
  const resumeNode = useWorkflowOrchestratorStore((s) => s.resumeNode)
  const forceExecuteNode = useWorkflowOrchestratorStore((s) => s.forceExecuteNode)
  const skipNode = useWorkflowOrchestratorStore((s) => s.skipNode)
  const retryNode = useWorkflowOrchestratorStore((s) => s.retryNode)
  const updateNodeConfig = useWorkflowOrchestratorStore((s) => s.updateNodeConfig)
  const injectNodePrompt = useWorkflowOrchestratorStore((s) => s.injectNodePrompt)

  const [draftsByKey, setDraftsByKey] = useState<Record<string, string>>({})
  const [shellCmdByKey, setShellCmdByKey] = useState<Record<string, string>>({})
  const [deliveryMode, setDeliveryMode] = useState<InjectionDeliveryMode>('graceful_turn_boundary')
  const [attachments, setAttachments] = useState<DraftAttachment[]>([])
  const [fileDragActive, setFileDragActive] = useState(false)

  useEffect(() => {
    setAttachments([])
    setFileDragActive(false)
  }, [detailKey])

  useEffect(() => {
    if (!target) {
      return
    }
    dialogRef.current?.focus()
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') {
        return
      }
      if (e.defaultPrevented || safetyPrompt || applyModalTarget) {
        return
      }
      e.preventDefault()
      closeInspector()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [target, safetyPrompt, applyModalTarget, closeInspector])

  if (!target || !snapshot || !detailKey) {
    return null
  }

  const spec = snapshot.run.spec.nodes.find((n) => n.nodeId === target.nodeId)
  const snapshotNode = snapshot.nodes.find((n) => n.nodeId === target.nodeId)
  const detailNode = detail?.node ?? null
  const runtime =
    snapshotNode && detailNode
      ? snapshotNode.revision >= detailNode.revision
        ? snapshotNode
        : detailNode
      : (snapshotNode ?? detailNode)

  if (!spec || !runtime) {
    return null
  }

  const instruction = draftsByKey[detailKey] ?? ''
  const setInstruction = (val: string): void => {
    setDraftsByKey((prev) => ({ ...prev, [detailKey]: val }))
  }

  const nodeBusy =
    Boolean(inFlightActions[`approve:${target.runId}:${target.nodeId}`]) ||
    Boolean(inFlightActions[`pause:${target.runId}:${target.nodeId}`]) ||
    Boolean(inFlightActions[`resume:${target.runId}:${target.nodeId}`]) ||
    Boolean(inFlightActions[`force:${target.runId}:${target.nodeId}`]) ||
    Boolean(inFlightActions[`skip:${target.runId}:${target.nodeId}`]) ||
    Boolean(inFlightActions[`retry:${target.runId}:${target.nodeId}`]) ||
    Boolean(inFlightActions[`config:${target.runId}:${target.nodeId}`]) ||
    Boolean(inFlightActions[`inject:${target.runId}:${target.nodeId}`])

  const handleInject = async (): Promise<void> => {
    const trimmed = instruction.trim()
    if (!trimmed) {
      return
    }
    const ok = await injectNodePrompt(target.runId, target.nodeId, {
      instruction: trimmed,
      attachments: attachments.length > 0 ? attachments : undefined,
      deliveryMode,
      autoResume: true,
      autoResumeOnInterrupted: true
    })
    if (ok) {
      setDraftsByKey((prev) => ({ ...prev, [detailKey]: '' }))
      setAttachments([])
    }
  }

  const handlePickFiles = async (): Promise<void> => {
    const picked = await pickLocalAttachments()
    if (picked.length > 0) {
      setAttachments((prev) => mergeAttachments(prev, picked))
    }
  }

  const isExternalFileDrag = (e: React.DragEvent): boolean => {
    const types = Array.from(e.dataTransfer?.types ?? [])
    return types.includes('Files') && !types.includes(INTERNAL_ORCH_MIME)
  }

  const blockedIdle = runtime.status === 'Idle' && hasUnsettledPredecessors(snapshot, target.nodeId)
  const isShell = spec.cliId === 'shell'
  const isAutonomous = snapshot.run.spec.orchestrationMode === 'autonomous'
  const effectiveMcpPolicy: NodeMcpPolicy =
    spec.mcpPolicy ?? (spec.workspacePolicy === 'readonly_base' ? 'disabled' : 'inherit')
  const effortZh = effortShortLabelZh(spec.effort)
  const canEditConfig =
    snapshot.run.state !== 'Cancelled' &&
    (runtime.status === 'Idle' || runtime.status === 'Error' || runtime.status === 'Paused')
  const lockedCliId: WorkflowCliId | null =
    runtime.status === 'Paused' && Boolean(runtime.nativeSessionId?.trim()) ? spec.cliId : null
  const shellCmdValue = shellCmdByKey[detailKey] ?? spec.prompt
  const shellCmdDirty = shellCmdValue.trim() !== spec.prompt.trim()

  const handleSaveShellCommand = async (): Promise<void> => {
    const trimmed = shellCmdValue.trim()
    if (!trimmed) {
      return
    }
    const ok = await updateNodeConfig(target.runId, target.nodeId, {
      cliId: 'shell',
      model: null,
      effort: null,
      prompt: trimmed
    })
    if (ok) {
      setShellCmdByKey((prev) => {
        const next = { ...prev }
        delete next[detailKey]
        return next
      })
    }
  }

  return (
    <div
      data-testid="spotlight-command-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/68 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          closeInspector()
        }
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        data-testid="spotlight-command-modal"
        className="orca-orch-spotlight flex max-h-[86vh] w-full max-w-[700px] flex-col overflow-visible rounded-2xl focus:outline-none"
      >
        {isAutonomous ? (
          <div className="flex items-center justify-between gap-3 rounded-t-2xl border-b border-white/[0.08] px-5 py-3">
            <div
              data-testid="spotlight-reader-meta"
              className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#A1A1AA]"
            >
              <span
                className={cn('h-2 w-2 shrink-0 rounded-full', nodeStatusDotClass(runtime.status))}
              />
              <span className="truncate text-[14px] font-semibold text-[#F4F4F5]">
                {spec.title}
              </span>
              <span>{nodeStatusLabel(runtime.status)}</span>
              <span>·</span>
              <span>
                {cliDisplayName(spec.cliId)}
                {spec.model ? ` · ${spec.model}` : ''}
              </span>
              <span>·</span>
              <span>{formatDurationMs(runtime.usage.durationMs)}</span>
              <ContextWatermarkBadge
                usage={runtime.usage}
                model={spec.model}
                testId="spotlight-context-watermark"
              />
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                data-testid="spotlight-close-btn"
                onClick={closeInspector}
                className="rounded-md p-1 text-[#A1A1AA] hover:bg-[#232327] hover:text-[#F4F4F5]"
                aria-label="关闭"
              >
                <X size={15} />
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-start justify-between gap-3 rounded-t-2xl border-b border-white/[0.08] px-5 py-3.5">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span
                  className={cn(
                    'h-2 w-2 shrink-0 rounded-full',
                    nodeStatusDotClass(runtime.status)
                  )}
                />
                <h2 className="truncate text-[14.5px] font-semibold text-[#F4F4F5]">
                  {spec.title}
                </h2>
                <span className="rounded-md border border-white/[0.08] bg-[#1C1C1F] px-1.5 py-0.5 text-[10.5px] text-[#A1A1AA]">
                  {nodeStatusLabel(runtime.status)}
                </span>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-[#71717A]">
                {isShell ? (
                  <span
                    data-testid="spotlight-shell-meta"
                    className="inline-flex items-center gap-1 text-[#A1A1AA]"
                  >
                    <Settings size={11} aria-hidden />
                    <span>命令 · 0 Token</span>
                  </span>
                ) : canEditConfig ? (
                  <ModelEffortPopover
                    placement="down"
                    triggerTestId="spotlight-model-effort-trigger"
                    clis={clis}
                    clisLoading={clisLoading}
                    onRefreshClis={() => void refreshClis(true)}
                    cliId={spec.cliId}
                    model={spec.model}
                    effort={spec.effort}
                    disabled={nodeBusy}
                    lockedCliId={lockedCliId}
                    lockedCliHint={
                      lockedCliId
                        ? '暂停会话中仅支持调整当前 CLI 模型/档位，换引擎请点「销毁重跑」'
                        : undefined
                    }
                    onChange={(next) => {
                      void updateNodeConfig(target.runId, target.nodeId, {
                        ...next,
                        mcpPolicy: effectiveMcpPolicy
                      })
                    }}
                  />
                ) : (
                  <span
                    data-testid="spotlight-readonly-model-meta"
                    className="inline-flex flex-wrap items-center gap-1.5"
                  >
                    <span>{cliDisplayName(spec.cliId)}</span>
                    {spec.model ? (
                      <>
                        <span>·</span>
                        <span className="font-mono text-[#A1A1AA]">{spec.model}</span>
                      </>
                    ) : null}
                    {effortZh ? (
                      <>
                        <span>·</span>
                        <span>{effortZh}</span>
                      </>
                    ) : null}
                  </span>
                )}
                {!isShell && canEditConfig ? (
                  <button
                    type="button"
                    data-testid="spotlight-mcp-toggle"
                    disabled={nodeBusy}
                    onClick={() => {
                      const nextMcp: NodeMcpPolicy =
                        effectiveMcpPolicy === 'disabled' ? 'inherit' : 'disabled'
                      void updateNodeConfig(target.runId, target.nodeId, {
                        cliId: spec.cliId,
                        customCommandRef: spec.customCommandRef,
                        model: spec.model,
                        effort: spec.effort,
                        mcpPolicy: nextMcp
                      })
                    }}
                    className="inline-flex h-7 items-center rounded-lg border border-white/[0.08] bg-[#1C1C1F] px-2 text-[11px] text-[#A1A1AA] transition-colors hover:border-white/[0.15] hover:bg-[#232327] hover:text-[#F4F4F5] disabled:opacity-40"
                  >
                    MCP：{effectiveMcpPolicy === 'disabled' ? '禁用外部' : '跟随仓库'}
                  </button>
                ) : !isShell && effectiveMcpPolicy === 'disabled' ? (
                  <>
                    <span>·</span>
                    <span>MCP 已禁用</span>
                  </>
                ) : null}
                <span>·</span>
                <span>{formatDurationMs(runtime.usage.durationMs)}</span>
                <span>·</span>
                <span>重试 {runtime.usage.retryCount}</span>
                {!isShell ? (
                  <ContextWatermarkBadge
                    usage={runtime.usage}
                    model={spec.model}
                    testId="spotlight-context-watermark"
                  />
                ) : null}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <span className="rounded border border-white/[0.08] bg-[#1C1C1F] px-1.5 py-0.5 font-mono text-[10px] text-[#71717A]">
                Esc
              </span>
              <button
                type="button"
                data-testid="spotlight-close-btn"
                onClick={closeInspector}
                className="rounded-md p-1 text-[#A1A1AA] hover:bg-[#232327] hover:text-[#F4F4F5]"
                aria-label="关闭"
              >
                <X size={15} />
              </button>
            </div>
          </div>
        )}

        {/* Scrollable Body */}
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto rounded-b-2xl px-5 py-4 scrollbar-sleek">
          <SpotlightFlowControls
            readerMode={isAutonomous}
            status={runtime.status}
            nodeBusy={nodeBusy}
            blockedIdle={blockedIdle}
            isShell={isShell}
            canEditConfig={canEditConfig}
            shellCmdValue={shellCmdValue}
            shellCmdDirty={shellCmdDirty}
            onShellCmdChange={(value) =>
              setShellCmdByKey((prev) => ({ ...prev, [detailKey]: value }))
            }
            onSaveShell={() => void handleSaveShellCommand()}
            instruction={instruction}
            onInstructionChange={setInstruction}
            deliveryMode={deliveryMode}
            onDeliveryMode={setDeliveryMode}
            attachments={attachments}
            onRemoveAttachment={(sourcePath) =>
              setAttachments((prev) => prev.filter((item) => item.sourcePath !== sourcePath))
            }
            fileDragActive={fileDragActive}
            onDragOver={(e) => {
              if (isExternalFileDrag(e)) {
                e.preventDefault()
                e.dataTransfer.dropEffect = 'copy'
                setFileDragActive(true)
              }
            }}
            onDragLeave={(e) => {
              if (fileDragActive && !e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setFileDragActive(false)
              }
            }}
            onDrop={(e) => {
              if (!isExternalFileDrag(e)) {
                return
              }
              e.preventDefault()
              setFileDragActive(false)
              const dropped = extractDroppedAttachments(e.dataTransfer)
              if (dropped.length > 0) {
                setAttachments((prev) => mergeAttachments(prev, dropped))
              }
            }}
            onPickFiles={() => void handlePickFiles()}
            onInject={() => void handleInject()}
            onApprove={() => void approveNode(target.runId, target.nodeId)}
            onPause={() => void pauseNode(target.runId, target.nodeId)}
            onResume={() => void resumeNode(target.runId, target.nodeId)}
            onForce={() => void forceExecuteNode(target.runId, target.nodeId)}
            onSkip={() => void skipNode(target.runId, target.nodeId)}
            onRetry={() => void retryNode(target.runId, target.nodeId, { abortIfRunning: false })}
          />

          <HandoffNoticeStrip handoff={runtime.handoff} />

          {spec.routingReceipt?.overridden ? (
            <div
              data-testid="spotlight-routing-receipt"
              className="rounded-xl border border-white/[0.08] bg-[#141416] px-3 py-2 text-[11.5px] leading-relaxed text-[#A1A1AA]"
            >
              <span className="font-medium text-[#D4D4D8]">模型执行说明：</span>
              <span>{spec.routingReceipt.note}</span>
              <span className="ml-1.5 text-[#71717A]">
                （原计划 {spec.routingReceipt.requestedCliId}
                {spec.routingReceipt.requestedModel
                  ? ` · ${spec.routingReceipt.requestedModel}`
                  : ''}{' '}
                → 实际执行 {cliDisplayName(spec.routingReceipt.effectiveCliId)}
                {spec.routingReceipt.effectiveModel
                  ? ` · ${spec.routingReceipt.effectiveModel}`
                  : ''}
                ）
              </span>
            </div>
          ) : null}

          <NodeSandboxTabs
            runId={target.runId}
            nodeId={target.nodeId}
            detail={detail}
            loading={loadingDetail}
            liveLogs={liveLogs}
          />
        </div>
      </div>
    </div>
  )
}
