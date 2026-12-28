import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  GitMerge,
  Info,
  Loader2,
  ShieldCheck
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { createIdempotencyKey, workflowRpcClient } from '../rpc/workflow-rpc-client'
import {
  groupRunNodesIntoStages,
  pickDefaultApplyNodeId
} from '../store/orchestrator-draft-helpers'
import { nodeDetailKey, useWorkflowOrchestratorStore } from '../store/orchestrator-store'
import { computeApplyModalUiState, type ApplyPreviewData } from './apply-result-helpers'
import { StructuredDiffViewer } from './StructuredDiffViewer'
import { formatBytes } from './status-helpers'

export function ApplyResultModal(): React.JSX.Element | null {
  const target = useWorkflowOrchestratorStore((s) => s.applyModalTarget)
  const closeApplyModal = useWorkflowOrchestratorStore((s) => s.closeApplyModal)
  const openInspector = useWorkflowOrchestratorStore((s) => s.openInspector)
  const setNotice = useWorkflowOrchestratorStore((s) => s.setNotice)
  const loadNodeDetail = useWorkflowOrchestratorStore((s) => s.loadNodeDetail)
  const nodeDetailsByKey = useWorkflowOrchestratorStore((s) => s.nodeDetailsByKey)
  const snapshot = useWorkflowOrchestratorStore((s) =>
    target ? (s.snapshotsByRunId[target.runId]?.snapshot ?? null) : null
  )

  const [selectedNodeId, setSelectedNodeId] = useState<string>('')
  const [userPickedNode, setUserPickedNode] = useState(false)
  const [previewState, setPreviewState] = useState<{
    nodeId: string
    data: ApplyPreviewData
  } | null>(null)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [submitting, setSubmitting] = useState<'working_tree' | 'branch' | null>(null)
  const [branchName, setBranchName] = useState('')
  const [errorBanner, setErrorBanner] = useState<string | null>(null)
  const [successBanner, setSuccessBanner] = useState<string | null>(null)
  const requestSeqRef = useRef(0)

  const candidateNodes = useMemo(() => {
    if (!snapshot) {
      return []
    }
    const specById = new Map(snapshot.run.spec.nodes.map((n) => [n.nodeId, n]))
    const runtimeById = new Map(snapshot.nodes.map((n) => [n.nodeId, n]))
    const topoIds = groupRunNodesIntoStages(snapshot).flat()
    return topoIds
      .filter((nodeId) => {
        const spec = specById.get(nodeId)
        const runtime = runtimeById.get(nodeId)
        return (
          spec?.workspacePolicy === 'isolated_worktree' &&
          runtime?.status === 'Done' &&
          runtime.currentManifestId !== null
        )
      })
      .map((nodeId) => {
        const detail = nodeDetailsByKey[nodeDetailKey(snapshot.run.runId, nodeId)]
        const fileCount = detail?.manifest ? detail.manifest.changedFiles.length : null
        return {
          nodeId,
          title: specById.get(nodeId)?.title ?? nodeId,
          manifestId: runtimeById.get(nodeId)!.currentManifestId!,
          fileCount
        }
      })
  }, [snapshot, nodeDetailsByKey])

  // Eagerly hydrate missing details for writable candidates so dropdown counts and smart default are accurate.
  useEffect(() => {
    if (!target || !snapshot) {
      return
    }
    for (const c of candidateNodes) {
      if (c.fileCount === null) {
        void loadNodeDetail(target.runId, c.nodeId)
      }
    }
  }, [target, snapshot, candidateNodes, loadNodeDetail])

  useEffect(() => {
    requestSeqRef.current += 1
    setPreviewState(null)
    setErrorBanner(null)
    setSuccessBanner(null)
    setSubmitting(null)
    setUserPickedNode(false)
    if (!target || !snapshot) {
      setSelectedNodeId('')
      return
    }
    const smartDefault = pickDefaultApplyNodeId(snapshot, nodeDetailsByKey) ?? target.nodeId
    setSelectedNodeId(smartDefault)
    setBranchName(`feat/orchestrator-${target.runId.slice(-6)}`)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target])

  // Converge automatically to the final topological-last writable node with changes until user manually selects.
  useEffect(() => {
    if (!target || !snapshot || userPickedNode || candidateNodes.length <= 1) {
      return
    }
    const smart = pickDefaultApplyNodeId(snapshot, nodeDetailsByKey)
    if (smart && smart !== selectedNodeId) {
      setSelectedNodeId(smart)
    }
  }, [target, snapshot, userPickedNode, candidateNodes, nodeDetailsByKey, selectedNodeId])

  useEffect(() => {
    if (!target || !selectedNodeId) {
      return
    }
    requestSeqRef.current += 1
    const seq = requestSeqRef.current
    setLoadingPreview(true)
    setPreviewState(null)
    setErrorBanner(null)
    setSuccessBanner(null)
    setSubmitting(null)
    void workflowRpcClient
      .applyResult({
        runId: target.runId,
        nodeId: selectedNodeId,
        mode: 'preview'
      })
      .then((res) => {
        if (requestSeqRef.current !== seq) {
          return
        }
        setLoadingPreview(false)
        if (!res.ok) {
          setPreviewState(null)
          setErrorBanner(`${res.message} (${res.code})`)
          return
        }
        if (res.data.mode === 'preview') {
          setPreviewState({ nodeId: selectedNodeId, data: res.data })
        }
      })
      .catch((err) => {
        if (requestSeqRef.current === seq) {
          setLoadingPreview(false)
          setPreviewState(null)
          setErrorBanner(`加载补丁预览失败：${String(err)}`)
        }
      })
  }, [target, selectedNodeId])

  if (!target || !snapshot) {
    return null
  }

  const uiState = computeApplyModalUiState({
    selectedNodeId,
    previewNodeId: previewState?.nodeId ?? null,
    preview: previewState?.data ?? null,
    loadingPreview,
    submitting,
    branchName
  })
  const preview = uiState.previewReady ? previewState!.data : null

  const handleApplyWorkingTree = async (): Promise<void> => {
    if (!uiState.canApplyWorkingTree || !preview) {
      return
    }
    const seq = requestSeqRef.current
    setSubmitting('working_tree')
    setErrorBanner(null)
    try {
      const res = await workflowRpcClient.applyResult({
        runId: target.runId,
        nodeId: selectedNodeId,
        idempotencyKey: createIdempotencyKey('apply_wt'),
        mode: 'apply_to_working_tree',
        expectedManifestId: preview.manifestId
      })
      if (requestSeqRef.current !== seq) {
        return
      }
      if (!res.ok) {
        setErrorBanner(
          res.code === 'PATCH_APPLY_CONFLICT'
            ? `合回主工作区存在冲突，已安全中止且未改动主工作区：${res.message}`
            : res.message
        )
        return
      }
      const msg = `已成功将 ${preview.changedFiles.length} 个文件改动合回当前工作区。`
      setSuccessBanner(msg)
      setNotice({ tone: 'success', text: msg })
    } finally {
      if (requestSeqRef.current === seq) {
        setSubmitting(null)
      }
    }
  }

  const handleCreateBranch = async (): Promise<void> => {
    const cleanBranch = branchName.trim()
    if (!uiState.canCreateBranch || !preview || !cleanBranch) {
      return
    }
    const seq = requestSeqRef.current
    setSubmitting('branch')
    setErrorBanner(null)
    try {
      const res = await workflowRpcClient.applyResult({
        runId: target.runId,
        nodeId: selectedNodeId,
        idempotencyKey: createIdempotencyKey('apply_br'),
        mode: 'create_branch',
        branchName: cleanBranch,
        expectedManifestId: preview.manifestId
      })
      if (requestSeqRef.current !== seq) {
        return
      }
      if (!res.ok) {
        setErrorBanner(res.message)
        return
      }
      if (res.data.mode === 'create_branch') {
        const msg = `已保存为新特性分支 ${res.data.branchName}（提交 ${res.data.commitSha.slice(0, 7)}）。`
        setSuccessBanner(msg)
        setNotice({ tone: 'success', text: msg })
      }
    } finally {
      if (requestSeqRef.current === seq) {
        setSubmitting(null)
      }
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && closeApplyModal()}>
      <DialogContent
        surface="security"
        className="w-[92vw] max-w-[800px] border-white/[0.1] bg-[#141416] text-[#D4D4D8] sm:max-w-[800px]"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-sm text-[#F4F4F5]">
            <GitMerge className="size-4 text-[#10B981]" />
            验收并合回代码
          </DialogTitle>
          <DialogDescription className="text-xs text-[#71717A]">
            审阅隔离沙箱产生的变更与冲突预检结果，再决定合回当前工作区或另存为独立分支。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-1">
          {candidateNodes.length > 1 ? (
            <div className="flex items-center gap-2 text-xs">
              <span className="text-[#71717A]">验收阶段：</span>
              <select
                data-testid="apply-stage-select"
                value={selectedNodeId}
                onChange={(e) => {
                  setUserPickedNode(true)
                  setSelectedNodeId(e.target.value)
                }}
                className="h-8 rounded-lg border border-white/[0.1] bg-[#0F0F11] px-2.5 text-xs text-[#F4F4F5] focus:border-white/25 focus:outline-none"
              >
                {candidateNodes.map((n) => {
                  const suffix =
                    n.fileCount === null
                      ? ''
                      : n.fileCount > 0
                        ? ` · ${n.fileCount} 文件`
                        : ' · (无改动)'
                  return (
                    <option key={n.nodeId} value={n.nodeId}>
                      {n.title}
                      {suffix}
                    </option>
                  )
                })}
              </select>
            </div>
          ) : null}

          {loadingPreview ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-[#71717A]">
              <Loader2 className="size-4 animate-spin" />
              <span>正在执行补丁预检与冲突扫描…</span>
            </div>
          ) : preview ? (
            <>
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/[0.08] bg-[#0F0F11] px-3.5 py-2.5 text-xs">
                {!uiState.hasChanges ? (
                  <span
                    data-testid="apply-zero-change-banner"
                    className="inline-flex items-center gap-1.5 text-[#A1A1AA]"
                  >
                    <Info className="size-4 text-[#71717A]" />
                    该阶段未产生代码变更
                  </span>
                ) : preview.canApplyCleanly ? (
                  <span className="inline-flex items-center gap-1.5 font-medium text-[#10B981]">
                    <ShieldCheck className="size-4" />
                    预检通过：无冲突，可安全合回
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 font-medium text-[#EF4444]">
                    <AlertTriangle className="size-4" />
                    预检发现补丁冲突，建议另存为新分支后手动处理
                  </span>
                )}
                {uiState.hasChanges && preview.workingTreeDirty ? (
                  <Badge variant="compactWarning">主工作区有未提交修改</Badge>
                ) : null}
                <span className="ml-auto font-mono text-[11px] text-[#71717A]">
                  {preview.changedFiles.length} 个文件 · {formatBytes(preview.patchBytes)}
                </span>
              </div>

              {preview.conflictDetails ? (
                <div className="rounded-xl border border-[#EF4444]/35 bg-[#EF4444]/10 p-3 font-mono text-[11px] whitespace-pre-wrap text-[#FCA5A5]">
                  {preview.conflictDetails}
                </div>
              ) : null}

              {preview.diffPreviewTruncated ? (
                <div
                  data-testid="apply-diff-truncated-banner"
                  className="flex items-center justify-between gap-2 rounded-xl border border-[#F59E0B]/35 bg-[#F59E0B]/10 px-3.5 py-2 text-xs text-[#FCD34D]"
                >
                  <span>
                    补丁较大（{formatBytes(preview.patchBytes)}），当前仅预览前 64
                    KB；合回操作将应用完整补丁。
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      closeApplyModal()
                      openInspector({ runId: target.runId, nodeId: selectedNodeId })
                    }}
                    className="shrink-0 underline underline-offset-2 hover:text-[#FEF3C7]"
                  >
                    分页查看完整 Diff →
                  </button>
                </div>
              ) : null}

              <StructuredDiffViewer
                diffText={preview.diffPreview}
                emptyText="该阶段未产生文本代码差异"
                maxContainerHeightClass="max-h-[340px]"
              />

              <div className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#0F0F11] p-2.5">
                <GitBranch className="size-4 shrink-0 text-[#71717A]" />
                <Input
                  value={branchName}
                  onChange={(e) => setBranchName(e.target.value)}
                  disabled={!uiState.hasChanges}
                  placeholder="新分支名称，例如 feat/auth-refactor"
                  className="h-7 flex-1 border-white/[0.08] bg-[#141416] font-mono text-xs text-[#F4F4F5]"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  data-testid="apply-create-branch-btn"
                  className="h-7 border border-white/[0.08] bg-[#1C1C1F] text-xs text-[#F4F4F5] hover:bg-[#232327]"
                  disabled={!uiState.canCreateBranch}
                  onClick={() => void handleCreateBranch()}
                >
                  {submitting === 'branch' && <Loader2 className="mr-1 size-3.5 animate-spin" />}
                  另存为新特性分支
                </Button>
              </div>
            </>
          ) : null}

          {errorBanner ? (
            <div className="rounded-xl border border-[#EF4444]/35 bg-[#EF4444]/10 px-3.5 py-2 text-xs text-[#FCA5A5]">
              {errorBanner}
            </div>
          ) : null}

          {successBanner ? (
            <div className="flex items-center gap-2 rounded-xl border border-[#10B981]/35 bg-[#10B981]/10 px-3.5 py-2 text-xs text-[#6EE7B7]">
              <CheckCircle2 className="size-4 shrink-0" />
              <span>{successBanner}</span>
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" onClick={closeApplyModal}>
            关闭
          </Button>
          <Button
            type="button"
            size="sm"
            data-testid="apply-working-tree-btn"
            className="orca-orch-cta gap-1.5 border-0"
            disabled={!uiState.canApplyWorkingTree}
            onClick={() => void handleApplyWorkingTree()}
          >
            {submitting === 'working_tree' ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <GitMerge className="size-3.5" />
            )}
            一键应用到当前工作区
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
