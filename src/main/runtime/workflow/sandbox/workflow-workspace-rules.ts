import { access, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorkflowCliId } from '../../../../shared/workflow/workflow-types'

export type WorkspaceRuleFiles = {
  hasAgentsMd: boolean
  hasClaudeMd: boolean
  hasGeminiMd: boolean
  kiroSteeringFiles: string[]
}

const EMPTY_RULES: WorkspaceRuleFiles = {
  hasAgentsMd: false,
  hasClaudeMd: false,
  hasGeminiMd: false,
  kiroSteeringFiles: []
}

async function fileExists(targetPath: string): Promise<boolean> {
  return await access(targetPath).then(
    () => true,
    () => false
  )
}

/** Read-only probe of project rule files; never creates or modifies any file on disk. */
export async function probeWorkspaceRules(
  repoPath: string | null | undefined
): Promise<WorkspaceRuleFiles> {
  const root = repoPath?.trim()
  if (!root) {
    return { ...EMPTY_RULES, kiroSteeringFiles: [] }
  }
  const [hasAgentsMd, hasClaudeMd, hasGeminiMd, kiroSteeringFiles] = await Promise.all([
    fileExists(join(root, 'AGENTS.md')),
    fileExists(join(root, 'CLAUDE.md')),
    fileExists(join(root, 'GEMINI.md')),
    readdir(join(root, '.kiro', 'steering'))
      .then((entries) =>
        entries
          .filter((name) => name.toLowerCase().endsWith('.md'))
          .sort((a, b) => a.localeCompare(b))
          .slice(0, 8)
          .map((name) => `.kiro/steering/${name}`)
      )
      .catch(() => [] as string[])
  ])
  return { hasAgentsMd, hasClaudeMd, hasGeminiMd, kiroSteeringFiles }
}

/**
 * Produces a single-line pointer ONLY for CLIs that do not natively read the discovered rule files.
 * Codex and agy natively read AGENTS.md, so they are skipped to avoid duplicate instructions.
 */
export function buildWorkspaceRulesBridgeLine(
  cliId: WorkflowCliId,
  rules: WorkspaceRuleFiles
): string | null {
  if (cliId === 'shell' || cliId === 'custom' || cliId === 'codex' || cliId === 'agy') {
    return null
  }
  const targets: string[] = []
  if (cliId === 'kiro') {
    if (rules.hasAgentsMd) {
      targets.push('AGENTS.md')
    }
    if (rules.hasClaudeMd) {
      targets.push('CLAUDE.md')
    }
  } else if (cliId === 'claude') {
    if (rules.hasAgentsMd && !rules.hasClaudeMd) {
      targets.push('AGENTS.md')
    }
  } else if (cliId === 'gemini') {
    if (rules.hasAgentsMd && !rules.hasGeminiMd) {
      targets.push('AGENTS.md')
    }
  }
  if (targets.length === 0) {
    return null
  }
  return `[项目规范] 请在执行前先阅读工作区规则文件并严格遵守其中约定：${targets.join('、')}。`
}
