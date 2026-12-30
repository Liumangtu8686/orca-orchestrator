/** Same-drive isolated staging sits beside the target, in a hidden `.orca-wf-stage` directory. */
export function isWorkflowStagingMediaPath(filePath: string): boolean {
  return filePath.split(/[\\/]+/).some((part) => part === '.orca-wf-stage')
}
