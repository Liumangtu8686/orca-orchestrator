const CLI_MISSING_PATTERN =
  /\bspawn\b[^\r\n]*\bENOENT\b|No (?:CLI )?adapter registered|\bCLI_UNAVAILABLE\b/i
const READONLY_UNSUPPORTED_PATTERN = /\bREADONLY_UNSUPPORTED\b/i
const ACTION_REQUIRED_BILLING_PATTERN =
  /\bActionRequiredError\b|billing|payment|credit|subscription|quota.*exceed|account.*init|account.*setup|未开通|计费|配额耗尽/i
const AUTH_REQUIRED_PATTERN =
  /\bAcpAuthRequiredError\b|\bAcpSignInPromptError\b|not logged in|unauthenticated|sign in|login required|authentication required|invalid api key|unauthorized|\b401\b/i
const TIMEOUT_PATTERN = /\bPROCESS_TEARDOWN_TIMEOUT\b|timed?\s*out|执行超时|长时间无任何输出/i
const INJECT_STATE_PATTERN = /injectPrompt not allowed in state\s+([A-Za-z_]+)/i
const RESTART_INTERRUPTED_PATTERN =
  /\bRUNTIME_RESTART_INTERRUPTED\b|Runtime restarted while node was running/i
const TURN_BUSY_PATTERN = /\bTURN_ALREADY_RUNNING\b/i
const WORKSPACE_TRUST_PATTERN = /workspace trust required|\bis not trusted\b/i
const ACCOUNT_SETUP_PATTERN = /still being set up/i
const INVALID_MODEL_PATTERN = /invalid model value|unknown model/i
const BARE_INTERNAL_PATTERN =
  /^(?:internal|internal error)$|\bjson-?rpc\b[^\n]{0,80}-32603\b|\binternal error\b/i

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
    case 'grok':
      return 'Grok'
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
  if (ACTION_REQUIRED_BILLING_PATTERN.test(trimmed)) {
    return {
      isCliMissing: false,
      isReadonlyUnsupported: false,
      message: `${toolName} 账号需要完成初始化、计费或配额确认，请先在对应工具中完成账号设置，或切换为其他可用执行器后重试。`
    }
  }
  if (AUTH_REQUIRED_PATTERN.test(trimmed)) {
    return {
      isCliMissing: false,
      isReadonlyUnsupported: false,
      message: `${toolName} 当前尚未登录或登录态已过期，请先完成登录，或切换为其他已登录的执行器后重试。`
    }
  }
  if (INJECT_STATE_PATTERN.test(trimmed)) {
    return {
      isCliMissing: false,
      isReadonlyUnsupported: false,
      message: '当前对话上一轮执行异常已中断，请点击「重试」或切换其他模型后重新发送。'
    }
  }
  if (RESTART_INTERRUPTED_PATTERN.test(trimmed)) {
    return {
      isCliMissing: false,
      isReadonlyUnsupported: false,
      message: '上次执行因应用重启而中断，可点击重试继续。'
    }
  }
  if (TIMEOUT_PATTERN.test(trimmed)) {
    return {
      isCliMissing: false,
      isReadonlyUnsupported: false,
      message: `${toolName} 响应超时已自动中止，请稍后重试或切换其他模型。`
    }
  }
  if (TURN_BUSY_PATTERN.test(trimmed)) {
    return {
      isCliMissing: false,
      isReadonlyUnsupported: false,
      message: '当前对话正在回复中，请等待本轮结束或先点击停止后再发送。'
    }
  }
  if (WORKSPACE_TRUST_PATTERN.test(trimmed)) {
    return {
      isCliMissing: false,
      isReadonlyUnsupported: false,
      message: `${toolName} 还没有信任当前工作目录，这次对话没有开始。请重试；若仍失败，请先在该工具里打开同一文件夹并确认信任。`
    }
  }
  if (ACCOUNT_SETUP_PATTERN.test(trimmed)) {
    return {
      isCliMissing: false,
      isReadonlyUnsupported: false,
      message: `${toolName} 账号还在初始化，暂时不能对话。请先在该工具里完成账号设置，或切换为其他可用执行器后重试。`
    }
  }
  if (INVALID_MODEL_PATTERN.test(trimmed)) {
    return {
      isCliMissing: false,
      isReadonlyUnsupported: false,
      message: `${toolName} 不接受当前模型，请换一个模型后再发送。`
    }
  }
  if (BARE_INTERNAL_PATTERN.test(trimmed)) {
    return {
      isCliMissing: false,
      isReadonlyUnsupported: false,
      message: `${toolName} 内部出错，这次回复没有完成。请点击重试，或换一个模型后再发。`
    }
  }
  return {
    isCliMissing: false,
    isReadonlyUnsupported: false,
    message: rawMessage
  }
}

/** User-facing technical detail: keep the cause, drop session ids and raw protocol JSON. */
export function publicSoloErrorDetail(raw: string | null | undefined): string | null {
  if (!raw?.trim()) {
    return null
  }
  const trimmed = raw.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return '原始协议数据已省略'
  }
  const scrubbed = trimmed
    .replace(/"?session_?id"?\s*[:=]\s*"?[\w:-]+"?/gi, 'session_id=已省略')
    .replace(/\s+/g, ' ')
    .trim()
  return scrubbed ? scrubbed.slice(0, 600) : null
}
