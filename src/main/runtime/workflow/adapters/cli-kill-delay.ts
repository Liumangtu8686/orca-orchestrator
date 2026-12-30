/** How long the CLI supervisor waits before it kills the child. */
export function resolveCliKillDelayMs(args: {
  nowMs: number
  turnTimeoutMs: number
  hardDeadlineMs: number
  armTurnTimeout: boolean
}): number {
  const remainingHardMs = Math.max(1000, args.hardDeadlineMs - args.nowMs)
  if (!args.armTurnTimeout) {
    return remainingHardMs
  }
  return Math.min(args.turnTimeoutMs, remainingHardMs)
}
