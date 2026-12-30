import type {
  AutonomousRuntimeState,
  WorkflowEventRecord,
  WorkflowRunRecord
} from '../../../../shared/workflow/workflow-types'
import { generateLowercaseId } from '../../../../shared/workflow/workflow-validation'
import type { WorkflowDb } from '../db/workflow-db'

export const AUTONOMOUS_RESUME_DIRECTIVE =
  '【高优先级恢复指令】用户已取消此前的暂停要求。请继续执行尚未完成的后续步骤，不要把旧的暂停选项或「已暂停推进」纪要当成任务完结，也不要因此输出 finish。只有剩余目标都做完后才可以结束。'

export const AUTONOMOUS_FOLLOW_UP_DIRECTIVE =
  '【高优先级续聊指令】用户在本轮结束或停止后补充了新要求。请保留已有步骤、纪要和产物，基于这段新要求继续决策，不要把上一次的完成或停止当成拒绝续做。'

const GOAL_LIMIT = 16_000

export function commitAutonomousFollowUpInTx(args: {
  db: WorkflowDb
  run: WorkflowRunRecord
  state: AutonomousRuntimeState
  message: string
  now: string
  emitted: WorkflowEventRecord[]
}): number {
  const { db, run, state, message, now, emitted } = args
  const note = message.trim()
  if (run.spec.autonomousConfig) {
    const goal = run.spec.autonomousConfig.goal.trim()
    const nextGoal = `${goal}\n\n【用户续聊】\n${note}`.slice(0, GOAL_LIMIT)
    run.spec = {
      ...run.spec,
      autonomousConfig: { ...run.spec.autonomousConfig, goal: nextGoal }
    }
    db.updateRunSpec(run.runId, run.spec, now)
  }
  state.status = 'deciding'
  state.pendingQuestion = null
  state.failureReason = null
  state.coordinatorDirective = AUTONOMOUS_FOLLOW_UP_DIRECTIVE
  state.updatedAt = now
  const stepIndex = state.currentStepIndex
  db.transaction(() => {
    db.upsertAutonomousState(state)
    db.updateRunState(run.runId, 'Running', now)
    db.insertBoardEntry({
      id: generateLowercaseId('brd'),
      runId: run.runId,
      kind: 'decision',
      authorNodeId: null,
      authorLabel: '用户续聊',
      content: note.slice(0, 1000),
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
      db.appendEvent(run.runId, 'run.lifecycle', { state: 'Running' }, now),
      db.appendEvent(
        run.runId,
        'autonomous.state_changed',
        { status: 'deciding', currentStepIndex: stepIndex },
        now
      )
    )
  })
  return stepIndex
}
