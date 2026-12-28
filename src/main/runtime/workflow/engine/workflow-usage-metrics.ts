import { resolveModelContextWindow } from '#shared/workflow/cli-context-limits'
import type { NodeRuntimeRecord, WorkflowNodeSpec } from '#shared/workflow/workflow-types'
import type { CliExecutionExitResult } from '../adapters/cli-adapter-types'

function addNullableTokens(prev: number | null, delta: number | null): number | null {
  if (delta === null) {
    return prev
  }
  return (prev ?? 0) + delta
}

export function mergeUsageMetrics(
  node: NodeRuntimeRecord,
  exit: CliExecutionExitResult,
  spec: WorkflowNodeSpec
): void {
  const prev = node.usage ?? {
    inputTokens: null,
    outputTokens: null,
    cachedInputTokens: null,
    contextUsedTokens: null,
    contextWindowTokens: null,
    durationMs: 0,
    retryCount: Math.max(0, node.attemptSeq - 1)
  }
  const latestContextUsed =
    typeof exit.usage.contextUsedTokens === 'number'
      ? exit.usage.contextUsedTokens
      : typeof exit.usage.inputTokens === 'number'
        ? exit.usage.inputTokens
        : (prev.contextUsedTokens ?? null)
  const resolvedWindow =
    spec.cliId === 'shell'
      ? null
      : (exit.usage.contextWindowTokens ??
        prev.contextWindowTokens ??
        resolveModelContextWindow(spec.model))
  node.usage = {
    inputTokens: addNullableTokens(prev.inputTokens, exit.usage.inputTokens),
    outputTokens: addNullableTokens(prev.outputTokens, exit.usage.outputTokens),
    cachedInputTokens: addNullableTokens(
      prev.cachedInputTokens ?? null,
      exit.usage.cachedInputTokens ?? null
    ),
    contextUsedTokens: latestContextUsed,
    contextWindowTokens: resolvedWindow,
    durationMs: prev.durationMs + exit.usage.durationMs,
    retryCount: Math.max(0, node.attemptSeq - 1)
  }
  if (exit.nativeSessionId) {
    node.nativeSessionId = exit.nativeSessionId
  }
}
