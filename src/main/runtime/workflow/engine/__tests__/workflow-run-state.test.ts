import { describe, expect, it } from 'vitest'
import { applySessionHold } from '../../../../../shared/workflow/session-model'
import type { NodeRuntimeRecord } from '../../../../../shared/workflow/workflow-types'
import { computeRunLifecycleState } from '../workflow-graph-helpers'

function node(status: NodeRuntimeRecord['status']): NodeRuntimeRecord {
  return { nodeId: 'n1', status, pendingRunIntent: 'none' } as NodeRuntimeRecord
}

describe('run lifecycle state', () => {
  it('marks a node error as failed and reserves blocked for review exhaustion', () => {
    expect(computeRunLifecycleState('Running', [node('Error')], [], false)).toBe('Failed')
    expect(applySessionHold({ sessionHold: 'blocked' }, 'Failed')).toBe('Blocked')
    expect(applySessionHold({ sessionHold: null }, 'Failed')).toBe('Failed')
  })
})
