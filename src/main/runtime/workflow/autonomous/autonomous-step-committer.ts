import type {
  AutonomousAskUserPrompt,
  AutonomousRuntimeState,
  AutonomousStepRecord,
  WorkflowEdgeSpec,
  WorkflowEventRecord,
  WorkflowNodeSpec,
  WorkflowRunRecord
} from '../../../../shared/workflow/workflow-types'
import { generateLowercaseId } from '../../../../shared/workflow/workflow-validation'
import type { WorkflowDb } from '../db/workflow-db'
import { createInitialNodeRecord } from '../engine/workflow-graph-helpers'
import type {
  SanitizedAutonomousTask,
  SanitizedCoordinatorDecision
} from './autonomous-types-and-schema'

export function pauseForUserQuestionInTx(
  db: WorkflowDb,
  run: WorkflowRunRecord,
  state: AutonomousRuntimeState,
  prompt: AutonomousAskUserPrompt,
  kind: 'ask_user' | 'breaker_pause',
  now: string,
  emitted: WorkflowEventRecord[]
): void {
  const nextStepIndex = state.currentStepIndex + 1
  const normalizedPrompt: AutonomousAskUserPrompt = { ...prompt, stepIndex: nextStepIndex }
  state.currentStepIndex = nextStepIndex
  state.status = 'waiting_user_reply'
  state.pendingQuestion = normalizedPrompt
  state.steps.push({
    stepIndex: nextStepIndex,
    kind,
    title: normalizedPrompt.title,
    rationale: normalizedPrompt.question,
    nodeIds: [],
    askPrompt: normalizedPrompt,
    userReply: null,
    createdAt: now,
    completedAt: null
  })
  state.updatedAt = now
  db.transaction(() => {
    db.upsertAutonomousState(state)
    db.updateRunState(run.runId, 'WaitingUserReply', now)
    emitted.push(
      db.appendEvent(run.runId, 'run.lifecycle', { state: 'WaitingUserReply' }, now),
      db.appendEvent(
        run.runId,
        'autonomous.state_changed',
        { status: 'waiting_user_reply', currentStepIndex: state.currentStepIndex },
        now
      )
    )
  })
}

export function commitAutonomousFailureInTx(
  db: WorkflowDb,
  run: WorkflowRunRecord,
  state: AutonomousRuntimeState,
  reason: string,
  rationale: string,
  now: string,
  emitted: WorkflowEventRecord[]
): void {
  const nextStep = state.currentStepIndex + 1
  state.currentStepIndex = nextStep
  state.status = 'failed'
  state.failureReason = reason
  state.pendingQuestion = null
  state.steps.push({
    stepIndex: nextStep,
    kind: 'fail',
    title: '无法继续推进',
    rationale,
    nodeIds: [],
    errorMessage: reason,
    createdAt: now,
    completedAt: now
  })
  state.updatedAt = now
  db.transaction(() => {
    db.upsertAutonomousState(state)
    db.updateRunState(run.runId, 'Failed', now)
    emitted.push(
      db.appendEvent(run.runId, 'run.lifecycle', { state: 'Failed' }, now),
      db.appendEvent(
        run.runId,
        'autonomous.state_changed',
        { status: 'failed', currentStepIndex: nextStep },
        now
      )
    )
  })
}

function materializeDispatchedNodes(
  run: WorkflowRunRecord,
  stepIndex: number,
  tasks: SanitizedAutonomousTask[],
  latestWritableId: string | null
): {
  newNodes: WorkflowNodeSpec[]
  newEdges: WorkflowEdgeSpec[]
  anyInheritPatch: boolean
} {
  const newNodes: WorkflowNodeSpec[] = []
  const newEdges: WorkflowEdgeSpec[] = []
  let anyInheritPatch = false
  const existingEdgeCount = run.spec.edges.length

  tasks.forEach((task, idx) => {
    const cliTag = task.cliId.replace(/[^a-z0-9]/g, '').slice(0, 6) || 'task'
    const nodeId = `as${stepIndex}_${idx + 1}_${cliTag}`
    const isShell = task.cliId === 'shell'
    newNodes.push({
      nodeId,
      title: task.title,
      cliId: task.cliId,
      customCommandRef: null,
      model: isShell ? null : task.model,
      effort: isShell ? null : task.effort,
      prompt: task.prompt,
      cleanPrompt: task.prompt,
      replacesNodeId: task.replacesNodeId,
      routingReceipt: task.routingReceipt,
      role: isShell ? 'executor' : task.role,
      workspacePolicy: task.workspacePolicy,
      approvalPolicy: 'auto',
      ...(isShell ? {} : { mcpPolicy: task.mcpPolicy, pinnedSkills: [] }),
      turnTimeoutMs: 300_000,
      hardTimeoutMs: 1_800_000,
      retryPolicy: { maxAutoRetries: 0, backoffMs: 3000 },
      expectedArtifacts: [],
      contextBudgetBytes: 131_072
    })
    if (latestWritableId && task.workspacePolicy === 'isolated_worktree' && task.inheritPatch) {
      anyInheritPatch = true
      newEdges.push({
        edgeId: `edge_a${existingEdgeCount + newEdges.length + 1}_${stepIndex}_${idx + 1}`,
        from: latestWritableId,
        to: nodeId,
        kind: 'data_and_order',
        transfer: {
          includeGitDiff: true,
          applyPatchToWorkspace: true,
          includeSummary: true,
          artifactNames: [],
          maxDiffBytes: 65_536
        }
      })
    }
  })
  return { newNodes, newEdges, anyInheritPatch }
}

export function commitDecisionInTx(args: {
  db: WorkflowDb
  run: WorkflowRunRecord
  state: AutonomousRuntimeState
  decision: SanitizedCoordinatorDecision
  latestWritableId: string | null
  now: string
  emitted: WorkflowEventRecord[]
}): { shouldPump: boolean; syncBoard: boolean } {
  const { db, run, state, decision, latestWritableId, now, emitted } = args

  if (decision.action === 'ask_user') {
    pauseForUserQuestionInTx(
      db,
      run,
      state,
      {
        stepIndex: state.currentStepIndex + 1,
        title: decision.title,
        question: decision.question,
        options: decision.options,
        recommendedIndex: decision.recommendedIndex,
        breakerReason: null,
        createdAt: now
      },
      'ask_user',
      now,
      emitted
    )
    return { shouldPump: false, syncBoard: false }
  }

  if (decision.action === 'finish') {
    const nextStep = state.currentStepIndex + 1
    state.currentStepIndex = nextStep
    state.status = 'finished'
    state.finalSummary = decision.summary
    state.pendingQuestion = null
    state.steps.push({
      stepIndex: nextStep,
      kind: 'finish',
      title: '任务完成总结',
      rationale: decision.rationale,
      nodeIds: [],
      summary: decision.summary,
      createdAt: now,
      completedAt: now
    })
    state.updatedAt = now
    db.transaction(() => {
      db.upsertAutonomousState(state)
      db.updateRunState(run.runId, 'Completed', now)
      db.insertBoardEntry({
        id: generateLowercaseId('brd'),
        runId: run.runId,
        kind: 'decision',
        authorNodeId: null,
        authorLabel: '最终交付总结',
        content: decision.summary.slice(0, 1200),
        artifactPath: null,
        artifactMime: null,
        pinned: true,
        createdAt: now
      })
      emitted.push(
        db.appendEvent(
          run.runId,
          'run.board_updated',
          { count: db.listBoardEntries(run.runId).length },
          now
        ),
        db.appendEvent(run.runId, 'run.lifecycle', { state: 'Completed' }, now),
        db.appendEvent(
          run.runId,
          'autonomous.state_changed',
          { status: 'finished', currentStepIndex: nextStep },
          now
        )
      )
    })
    return { shouldPump: false, syncBoard: true }
  }

  if (decision.action === 'fail') {
    commitAutonomousFailureInTx(db, run, state, decision.reason, decision.rationale, now, emitted)
    return { shouldPump: false, syncBoard: false }
  }

  const nextStep = state.currentStepIndex + 1
  const { newNodes, newEdges, anyInheritPatch } = materializeDispatchedNodes(
    run,
    nextStep,
    decision.tasks,
    latestWritableId
  )
  const updatedSpec = {
    ...run.spec,
    nodes: [...run.spec.nodes, ...newNodes],
    edges: [...run.spec.edges, ...newEdges]
  }
  const stepRecord: AutonomousStepRecord = {
    stepIndex: nextStep,
    kind: 'dispatch',
    title: decision.stepTitle,
    rationale: decision.rationale,
    nodeIds: newNodes.map((n) => n.nodeId),
    edgeTransferMode: anyInheritPatch ? 'inherit_patch' : 'summary_diff',
    createdAt: now,
    completedAt: null
  }
  state.currentStepIndex = nextStep
  state.status = 'executing_step'
  state.steps.push(stepRecord)
  state.updatedAt = now

  db.transaction(() => {
    db.updateRunSpec(run.runId, updatedSpec, now)
    for (const spec of newNodes) {
      db.upsertNode(createInitialNodeRecord(run.runId, spec.nodeId), now)
    }
    db.upsertAutonomousState(state)
    emitted.push(
      db.appendEvent(
        run.runId,
        'autonomous.state_changed',
        {
          status: 'executing_step',
          currentStepIndex: nextStep,
          dispatchedNodeIds: stepRecord.nodeIds
        },
        now
      )
    )
  })
  return { shouldPump: true, syncBoard: false }
}
