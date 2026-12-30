import React from 'react'
import { Code2, Plug, Terminal, Users, X } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type {
  BlueprintNode,
  CliRadarEntry,
  NodeRuntimeRecord,
  WorkflowBlueprint,
  WorkflowNodeDetailResult,
  WorkflowRunSnapshot
} from '../../../../../shared/workflow/workflow-types'
import type { BlueprintAutoSaveStatus, BlueprintNodeDrawerTab } from '../store/orchestrator-types'
import type { BlueprintCanvasViewMode } from '../utils/blueprint-canvas-layout'
import { BlueprintExecutionLive } from './BlueprintExecutionLive'
import { BlueprintNodeConfigForm } from './BlueprintNodeConfigForm'
import { nodeRoleLabel } from '../../../../../shared/workflow/typed-artifacts'

const EMPTY_CHUNKS: readonly string[] = []

type BlueprintNodeDrawerProps = {
  blueprint: WorkflowBlueprint
  node: BlueprintNode
  stageIndex: number
  viewMode: BlueprintCanvasViewMode
  tab: BlueprintNodeDrawerTab
  onTabChange: (tab: BlueprintNodeDrawerTab) => void
  onClose: () => void
  snapshot: WorkflowRunSnapshot | null
  runtime?: NodeRuntimeRecord
  detail?: WorkflowNodeDetailResult
  clis: CliRadarEntry[]
  autoSaveStatus: BlueprintAutoSaveStatus
  canDelete: boolean
  onSaveNode: (updatedNode: BlueprintNode) => Promise<boolean>
  onDeleteNode: () => void
  liveChunks?: readonly string[]
}

export function BlueprintNodeDrawer({
  blueprint,
  node,
  stageIndex,
  viewMode,
  tab,
  onTabChange,
  onClose,
  snapshot,
  runtime,
  detail,
  clis,
  autoSaveStatus,
  canDelete,
  onSaveNode,
  onDeleteNode,
  liveChunks = EMPTY_CHUNKS
}: BlueprintNodeDrawerProps): React.JSX.Element {
  const isEditMode = viewMode === 'edit'
  const effectiveTab = isEditMode ? 'config' : tab

  return (
    <aside
      data-testid="blueprint-node-drawer"
      className="flex h-full w-[360px] shrink-0 flex-col border-l border-white/[0.1] bg-[#111114]"
    >
      <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          {nodeRoleLabel(node) === '本地脚本' ? (
            <Terminal size={14} className="shrink-0 text-[#A1A1AA]" aria-hidden />
          ) : nodeRoleLabel(node) === '人工门禁' ? (
            <Users size={14} className="shrink-0 text-[#F59E0B]" aria-hidden />
          ) : nodeRoleLabel(node) === 'MCP' ? (
            <Plug size={14} className="shrink-0 text-[#A78BFA]" aria-hidden />
          ) : (
            <Code2 size={14} className="shrink-0 text-[#38BDF8]" aria-hidden />
          )}
          <span className="truncate text-[13px] font-semibold text-[#F4F4F5]">{node.title}</span>
        </div>
        <button
          type="button"
          data-testid="blueprint-drawer-close-btn"
          onClick={onClose}
          aria-label="关闭节点抽屉"
          className="rounded p-1 text-[#71717A] hover:bg-white/[0.08] hover:text-[#F4F4F5]"
        >
          <X size={14} />
        </button>
      </div>

      {!isEditMode ? (
        <div
          className="grid shrink-0 grid-cols-2 border-b border-white/[0.08] px-3"
          role="tablist"
          aria-label="节点面板切换"
        >
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'live'}
            data-testid="blueprint-drawer-tab-live"
            onClick={() => onTabChange('live')}
            className={cn(
              'border-b-2 py-2.5 text-xs font-medium transition-colors',
              effectiveTab === 'live'
                ? 'border-[#38BDF8] text-[#F4F4F5]'
                : 'border-transparent text-[#71717A] hover:text-[#D4D4D8]'
            )}
          >
            执行实况
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'config'}
            data-testid="blueprint-drawer-tab-config"
            onClick={() => onTabChange('config')}
            className={cn(
              'border-b-2 py-2.5 text-xs font-medium transition-colors',
              effectiveTab === 'config'
                ? 'border-[#38BDF8] text-[#F4F4F5]'
                : 'border-transparent text-[#71717A] hover:text-[#D4D4D8]'
            )}
          >
            节点编排
          </button>
        </div>
      ) : null}

      <div
        className={
          effectiveTab === 'live'
            ? 'flex min-h-0 flex-1 flex-col overflow-hidden p-4'
            : 'flex min-h-0 flex-1 flex-col overflow-y-auto p-4 scrollbar-sleek'
        }
      >
        {effectiveTab === 'live' ? (
          <BlueprintExecutionLive
            node={node}
            snapshot={snapshot}
            runtime={runtime}
            detail={detail}
            liveChunks={liveChunks}
            historyReplay={viewMode === 'run_history'}
          />
        ) : (
          <>
            {!isEditMode ? (
              <div className="mb-3 rounded-lg border border-white/[0.08] bg-[#141416] px-2.5 py-2 text-[11px] text-[#A1A1AA]">
                此处修改将自动保存至工作模式，仅对下次新发起的运行生效。
              </div>
            ) : null}
            <BlueprintNodeConfigForm
              key={`${blueprint.blueprintId}_${node.nodeId}`}
              blueprint={blueprint}
              node={node}
              stageIndex={stageIndex}
              clis={clis}
              autoSaveStatus={autoSaveStatus}
              canDelete={canDelete}
              onAutoSave={onSaveNode}
              onDeleteNode={onDeleteNode}
            />
          </>
        )}
      </div>
    </aside>
  )
}
