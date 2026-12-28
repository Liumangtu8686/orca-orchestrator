import React, { useEffect, useState } from 'react'
import { AlertTriangle, RotateCcw, ShieldAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useWorkflowOrchestratorStore } from '../store/orchestrator-store'

export function SafetyConfirmDialogs(): React.JSX.Element | null {
  const prompt = useWorkflowOrchestratorStore((s) => s.safetyPrompt)
  const dismissSafetyPrompt = useWorkflowOrchestratorStore((s) => s.dismissSafetyPrompt)
  const retryNode = useWorkflowOrchestratorStore((s) => s.retryNode)
  const forceExecuteNode = useWorkflowOrchestratorStore((s) => s.forceExecuteNode)
  const resumeNode = useWorkflowOrchestratorStore((s) => s.resumeNode)
  const injectNodePrompt = useWorkflowOrchestratorStore((s) => s.injectNodePrompt)

  const [resetChecked, setResetChecked] = useState(false)

  useEffect(() => {
    setResetChecked(false)
  }, [prompt])

  if (!prompt) {
    return null
  }

  if (prompt.kind === 'downstream_already_started') {
    const handleConfirmReset = async (): Promise<void> => {
      if (!resetChecked) {
        return
      }
      await (prompt.action === 'retry'
        ? retryNode(prompt.runId, prompt.nodeId, {
            ...prompt.retryParams,
            resetDownstream: true
          })
        : forceExecuteNode(prompt.runId, prompt.nodeId, {
            ...prompt.forceParams,
            resetDownstream: true
          }))
    }

    return (
      <Dialog open onOpenChange={(open) => !open && dismissSafetyPrompt()}>
        <DialogContent surface="security" className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm">
              <AlertTriangle className="size-4 text-status-warning-text" />
              下游阶段已经启动，需要确认重置范围
            </DialogTitle>
            <DialogDescription className="text-xs leading-relaxed">
              重新执行或强制运行当前节点后，以下已启动或已完成的下游阶段产物将失效并被重置：
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-1">
            {prompt.affectedDownstreamTitles.length > 0 && (
              <ul className="space-y-1 rounded-lg border border-border bg-background/60 px-3 py-2 text-xs text-foreground">
                {prompt.affectedDownstreamTitles.map((title, idx) => (
                  <li
                    key={`${prompt.affectedDownstreamIds[idx]}_${idx}`}
                    className="flex items-center gap-2"
                  >
                    <span className="size-1.5 rounded-full bg-status-warning" />
                    <span>{title}</span>
                  </li>
                ))}
              </ul>
            )}

            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-status-warning-border bg-status-warning-background/30 p-2.5 text-xs text-foreground">
              <input
                type="checkbox"
                checked={resetChecked}
                onChange={(e) => setResetChecked(e.target.checked)}
                className="mt-0.5"
              />
              <span>我了解风险，勾选同步重置受影响的下游节点并继续执行</span>
            </label>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={dismissSafetyPrompt}>
              取消
            </Button>
            <Button
              type="button"
              variant="warning"
              size="sm"
              disabled={!resetChecked}
              onClick={() => void handleConfirmReset()}
            >
              确认重置下游并执行
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

  const handleConfirmContinue = async (): Promise<void> => {
    if (prompt.action === 'resume') {
      await resumeNode(prompt.runId, prompt.nodeId, { acknowledgeUnverifiedWorkspace: true })
    } else if (prompt.injectParams) {
      await injectNodePrompt(prompt.runId, prompt.nodeId, {
        ...prompt.injectParams,
        acknowledgeUnverifiedWorkspace: true
      })
    }
  }

  const handleDestroyAndRetry = async (): Promise<void> => {
    dismissSafetyPrompt()
    await retryNode(prompt.runId, prompt.nodeId, { abortIfRunning: true })
  }

  return (
    <Dialog open onOpenChange={(open) => !open && dismissSafetyPrompt()}>
      <DialogContent surface="security" className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-sm">
            <ShieldAlert className="size-4 text-status-warning-text" />
            当前运行现场未经完整校验
          </DialogTitle>
          <DialogDescription className="text-xs leading-relaxed">
            该节点上次被强制中断，隔离目录内可能存在未写完的半成品文件。请选择保留当前现场继续，或销毁脏现场重新执行。
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-lg border border-border bg-background/60 px-3 py-2 text-2xs text-muted-foreground">
          {prompt.message}
        </div>

        <DialogFooter className="flex-wrap gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={dismissSafetyPrompt}>
            取消
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1"
            onClick={() => void handleDestroyAndRetry()}
          >
            <RotateCcw className="size-3.5" />
            销毁重跑
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={() => void handleConfirmContinue()}
          >
            确认当前现场并继续
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
