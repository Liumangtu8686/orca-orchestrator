import type { WorkflowMutationResult } from '#shared/workflow/workflow-types'
import { hashMutationPayload, type WorkflowDb } from '../db/workflow-db'
import { failMutation } from './workflow-interventions'

export async function executeIdempotentMutation<T>(
  db: WorkflowDb,
  caller: string,
  method: string,
  key: string,
  payload: unknown,
  exec: () => Promise<WorkflowMutationResult<T>>
): Promise<WorkflowMutationResult<T>> {
  const receiptKey = `${caller}:${method}:${key}`
  const check = db.beginMutationReceipt(receiptKey, hashMutationPayload(payload))
  if (check.kind === 'conflict') {
    return failMutation('IDEMPOTENCY_CONFLICT', 'Idempotency key reused with a different payload')
  }
  if (check.kind === 'completed') {
    return JSON.parse(check.responseJson) as WorkflowMutationResult<T>
  }
  if (check.kind === 'pending') {
    return failMutation(
      'REVISION_CONFLICT',
      'Mutation with this idempotencyKey is currently in flight',
      true
    )
  }
  try {
    const result = await exec()
    db.completeMutationReceipt(receiptKey, JSON.stringify(result))
    return result
  } catch (error) {
    db.deletePendingReceipt(receiptKey)
    throw error
  }
}
