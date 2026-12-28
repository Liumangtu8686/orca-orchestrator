import type {
  NodeMcpPolicy,
  WorkflowCliId,
  WorkflowEffort,
  WorkflowNodeSpec
} from '../../../../../shared/workflow/workflow-types'
import { createIdempotencyKey, workflowRpcClient } from '../rpc/workflow-rpc-client'
import type { NodeActionDeps } from './orchestrator-node-actions'
import { syncPanesDraftNodeConfig } from './orchestrator-run-helpers'
import type { OrchestratorStoreData } from './orchestrator-types'

function replaceSnapshotNodeSpec(
  state: OrchestratorStoreData,
  runId: string,
  nodeId: string,
  nextSpec: WorkflowNodeSpec
): Partial<OrchestratorStoreData> {
  const bundle = state.snapshotsByRunId[runId]
  if (!bundle) {
    return {}
  }
  return {
    snapshotsByRunId: {
      ...state.snapshotsByRunId,
      [runId]: {
        ...bundle,
        snapshot: {
          ...bundle.snapshot,
          run: {
            ...bundle.snapshot.run,
            spec: {
              ...bundle.snapshot.run.spec,
              nodes: bundle.snapshot.run.spec.nodes.map((s) => (s.nodeId === nodeId ? nextSpec : s))
            }
          }
        }
      }
    }
  }
}

export function createUpdateNodeConfigAction(deps: NodeActionDeps) {
  const { get, set, withActionGuard, makeNotice } = deps

  return async (
    runId: string,
    nodeId: string,
    patch: {
      cliId: WorkflowCliId
      customCommandRef?: string | null
      model: string | null
      effort: WorkflowEffort
      prompt?: string
      mcpPolicy?: NodeMcpPolicy
      pinnedSkills?: string[]
    }
  ): Promise<boolean> =>
    await withActionGuard(`config:${runId}:${nodeId}`, async () => {
      const snap = get().snapshotsByRunId[runId]?.snapshot
      const node = snap?.nodes.find((n) => n.nodeId === nodeId)
      const prevSpec = snap?.run.spec.nodes.find((s) => s.nodeId === nodeId)
      if (prevSpec) {
        const optimisticSpec: WorkflowNodeSpec = {
          ...prevSpec,
          cliId: patch.cliId,
          customCommandRef: patch.customCommandRef ?? null,
          model: patch.cliId === 'shell' ? null : patch.model,
          effort: patch.cliId === 'shell' ? null : patch.effort,
          ...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
          ...(patch.cliId !== 'shell' && patch.mcpPolicy !== undefined
            ? { mcpPolicy: patch.mcpPolicy }
            : {}),
          ...(patch.cliId !== 'shell' && patch.pinnedSkills !== undefined
            ? { pinnedSkills: patch.pinnedSkills }
            : {})
        }
        set((state) => replaceSnapshotNodeSpec(state, runId, nodeId, optimisticSpec))
      }

      const rollback = (): void => {
        if (prevSpec) {
          set((state) => replaceSnapshotNodeSpec(state, runId, nodeId, prevSpec))
        }
      }

      const res = await workflowRpcClient
        .updateNodeConfig({
          runId,
          nodeId,
          idempotencyKey: createIdempotencyKey('cfg'),
          expectedAttemptSeq: node?.attemptSeq,
          expectedRevision: node?.revision,
          cliId: patch.cliId,
          customCommandRef: patch.customCommandRef ?? null,
          model: patch.cliId === 'shell' ? null : patch.model,
          effort: patch.cliId === 'shell' ? null : patch.effort,
          ...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
          ...(patch.cliId !== 'shell' && patch.mcpPolicy !== undefined
            ? { mcpPolicy: patch.mcpPolicy }
            : {}),
          ...(patch.cliId !== 'shell' && patch.pinnedSkills !== undefined
            ? { pinnedSkills: patch.pinnedSkills }
            : {})
        })
        .catch((err) => {
          rollback()
          set({ notice: makeNotice('error', `保存节点配置失败：${String(err)}`) })
          return null
        })
      if (!res) {
        return false
      }
      if (!res.ok) {
        rollback()
        const fresh = await get().loadRunSnapshot(runId)
        const latestBundle = get().snapshotsByRunId[runId]?.snapshot
        const freshStatus = (latestBundle ?? fresh)?.nodes.find((n) => n.nodeId === nodeId)?.status
        const isRunningRace =
          freshStatus === 'Running' || res.message.toLowerCase().includes('already running')
        const isPausedCrossCli = res.message.toLowerCase().includes('active session')
        const msg = isRunningRace
          ? '节点已开始执行，无法修改配置'
          : isPausedCrossCli
            ? '暂停会话中无法跨 CLI 切换，如需更换引擎请先「销毁重跑」'
            : res.code === 'INVALID_STATE_TRANSITION' ||
                res.code === 'REVISION_CONFLICT' ||
                res.code === 'ATTEMPT_MISMATCH'
              ? '节点状态已变更，无法修改配置'
              : res.message
        set({
          notice: makeNotice(
            isRunningRace || isPausedCrossCli || res.code === 'INVALID_STATE_TRANSITION'
              ? 'warning'
              : 'error',
            msg,
            res.code
          )
        })
        return false
      }
      set((state) => {
        const bundle = state.snapshotsByRunId[runId]
        const notice = makeNotice(
          res.data.effortAdjusted ? 'info' : 'success',
          patch.cliId === 'shell'
            ? '已保存命令脚本。'
            : res.data.effortAdjusted
              ? '已更新节点配置（该模型不支持原推理档位，已自动收敛）'
              : '已更新节点模型与推理配置。'
        )
        if (!bundle) {
          return { notice }
        }
        const existingNode = bundle.snapshot.nodes.find((n) => n.nodeId === nodeId)
        if (existingNode && res.node && res.node.revision < existingNode.revision) {
          return { notice }
        }
        const baselineSpec =
          prevSpec ?? bundle.snapshot.run.spec.nodes.find((spec) => spec.nodeId === nodeId)
        const nextSpecNodes = bundle.snapshot.run.spec.nodes.map((spec) =>
          spec.nodeId === nodeId ? res.data.nodeSpec : spec
        )
        const nextNodes = res.node
          ? bundle.snapshot.nodes.map((n) => (n.nodeId === nodeId ? res.node! : n))
          : bundle.snapshot.nodes
        return {
          notice,
          panes: syncPanesDraftNodeConfig(
            state.panes,
            runId,
            nodeId,
            baselineSpec,
            res.data.nodeSpec
          ),
          snapshotsByRunId: {
            ...state.snapshotsByRunId,
            [runId]: {
              ...bundle,
              snapshot: {
                ...bundle.snapshot,
                run: {
                  ...bundle.snapshot.run,
                  spec: { ...bundle.snapshot.run.spec, nodes: nextSpecNodes }
                },
                nodes: nextNodes
              }
            }
          }
        }
      })
      return true
    })
}
