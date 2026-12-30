export type WorkspaceTrack = 'isolated' | 'direct'

export type TrackStage = {
  nodes: readonly { nodeKind: string; readonly?: boolean }[]
}

function isWritable(node: { nodeKind: string; readonly?: boolean }): boolean {
  return node.nodeKind !== 'human_gate' && node.readonly !== true
}

/** Isolated when the target is git, a human gate exists, or one stage has parallel writers. */
export function selectWorkspaceTrack(args: {
  git: boolean
  stages: readonly TrackStage[]
}): WorkspaceTrack {
  if (args.git) {
    return 'isolated'
  }
  if (args.stages.some((stage) => stage.nodes.some((node) => node.nodeKind === 'human_gate'))) {
    return 'isolated'
  }
  const parallelWriters = args.stages.some(
    (stage) => stage.nodes.filter((node) => isWritable(node)).length > 1
  )
  return parallelWriters ? 'isolated' : 'direct'
}
