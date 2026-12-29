const CLI_MISSING_PATTERN =
  /\bspawn\b[^\r\n]*\bENOENT\b|No (?:CLI )?adapter registered|\bCLI_UNAVAILABLE\b/i
const READONLY_UNSUPPORTED_PATTERN = /\bREADONLY_UNSUPPORTED\b/i

export function friendlyCliToolName(cliId: string | null | undefined): string {
  switch (cliId) {
    case 'codex':
      return 'Codex'
    case 'agy':
      return 'Antigravity (agy)'
    case 'kiro':
      return 'Kiro'
    case 'gemini':
      return 'Gemini'
    case 'claude':
      return 'Claude'
    case 'opencode':
      return 'OpenCode'
    case 'cursor':
      return 'Cursor'
    case 'shell':
      return '本地脚本'
    default:
      return cliId || '所选执行器'
  }
}

export function resolveFriendlyErrorCode<T extends string>(
  fallbackCode: T,
  friendly: { isCliMissing: boolean; isReadonlyUnsupported: boolean }
): T | 'CLI_UNAVAILABLE' | 'READONLY_UNSUPPORTED' {
  if (friendly.isCliMissing) {
    return 'CLI_UNAVAILABLE'
  }
  if (friendly.isReadonlyUnsupported) {
    return 'READONLY_UNSUPPORTED'
  }
  return fallbackCode
}

export function formatExecutionFailureError(
  exit: {
    exitCode: number | null
    timedOut: boolean
    silentTimedOut?: boolean
    rawStderrTail: string
    rawStdoutTail: string
  },
  cliId: string
): {
  code: 'PROCESS_TEARDOWN_TIMEOUT' | 'CLI_UNAVAILABLE' | 'READONLY_UNSUPPORTED' | 'INTERNAL_ERROR'
  message: string
} {
  const detail = exit.rawStderrTail.trim().slice(-600) || exit.rawStdoutTail.trim().slice(-600)
  const rawMessage = exit.silentTimedOut
    ? '任务长时间无任何输出（疑似假死），已自动中止'
    : exit.timedOut
      ? '节点执行超时，已自动中止'
      : cliId === 'shell'
        ? `命令退出码 ${exit.exitCode}${detail ? `:\n${detail}` : ''}`
        : `CLI exited with code ${exit.exitCode}: ${exit.rawStderrTail.slice(-300)}`
  const friendly =
    cliId === 'shell'
      ? { message: rawMessage, isCliMissing: false, isReadonlyUnsupported: false }
      : formatFriendlyWorkflowError(rawMessage, cliId)
  return {
    code: exit.timedOut
      ? 'PROCESS_TEARDOWN_TIMEOUT'
      : resolveFriendlyErrorCode('INTERNAL_ERROR', friendly),
    message: friendly.message
  }
}

export function formatFriendlyWorkflowError(
  rawMessage: string,
  cliId?: string | null
): { message: string; isCliMissing: boolean; isReadonlyUnsupported: boolean } {
  if (cliId === 'shell') {
    return { isCliMissing: false, isReadonlyUnsupported: false, message: rawMessage }
  }
  const trimmed = rawMessage.trim()
  const toolName = friendlyCliToolName(cliId)
  if (CLI_MISSING_PATTERN.test(trimmed)) {
    return {
      isCliMissing: true,
      isReadonlyUnsupported: false,
      message: `本机未安装 ${toolName} 工具，请点击该节点切换为已安装的执行器后重试。`
    }
  }
  if (READONLY_UNSUPPORTED_PATTERN.test(trimmed)) {
    return {
      isCliMissing: false,
      isReadonlyUnsupported: true,
      message: `${toolName} 暂不支持只读审阅模式，请点击该节点关闭「只读审阅模式」或切换为支持只读的执行器后重试。`
    }
  }
  return {
    isCliMissing: false,
    isReadonlyUnsupported: false,
    message: rawMessage
  }
}
