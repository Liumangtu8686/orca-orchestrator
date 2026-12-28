import type {
  WorkflowCliId,
  WorkflowSkillSummary
} from '../../../../shared/workflow/workflow-types'
import {
  discoverSkillsOnTarget,
  resolveSkillDiscoveryTarget
} from '../../../skills/discovery/skill-discovery-target'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import {
  buildWorkspaceRulesBridgeLine,
  probeWorkspaceRules
} from '../sandbox/workflow-workspace-rules'

const SOURCE_PRIORITY: Record<WorkflowSkillSummary['sourceKind'], number> = {
  repo: 0,
  home: 1,
  plugin: 2,
  bundled: 3
}

export type SkillDiscoveryFn = (
  cwd?: string | null,
  refresh?: boolean
) => Promise<WorkflowSkillSummary[]>

const SKILL_DISCOVERY_TIMEOUT_MS = 5000

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolvePromise) => {
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        resolvePromise(fallback)
      }
    }, ms)
    timer.unref?.()
    promise.then(
      (value) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolvePromise(value)
        }
      },
      () => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolvePromise(fallback)
        }
      }
    )
  })
}

export class WorkflowSkillsBridge {
  constructor(
    private readonly host?: RuntimeHost,
    private readonly customDiscover?: SkillDiscoveryFn
  ) {}

  /** Safely lists installed skills via Orca's native discovery with a strict timeout; degrades to [] on failure. */
  async listSkills(cwd?: string | null, refresh = false): Promise<WorkflowSkillSummary[]> {
    if (this.customDiscover) {
      return await withTimeout(this.customDiscover(cwd, refresh), SKILL_DISCOVERY_TIMEOUT_MS, [])
    }
    const scanPromise = (async (): Promise<WorkflowSkillSummary[]> => {
      const normalizedCwd = cwd?.trim() || undefined
      const resolvedTarget = await resolveSkillDiscoveryTarget(
        { cwd: normalizedCwd },
        { refuseStoppedWslDistro: true }
      )
      const repos = this.host?.store?.getRepos?.() ?? []
      const providerRootOverrides = this.host?.service?.resolveSkillDiscoveryProviderRoots
        ? await this.host.service
            .resolveSkillDiscoveryProviderRoots(resolvedTarget)
            .catch(() => undefined)
        : undefined
      const discovered = await discoverSkillsOnTarget(resolvedTarget, repos, {
        refresh,
        providerRootOverrides
      })
      const byName = new Map<string, WorkflowSkillSummary>()
      for (const skill of discovered.skills) {
        if (!skill.name?.trim()) {
          continue
        }
        const entry: WorkflowSkillSummary = {
          id: skill.id,
          name: skill.name.trim(),
          bundledName: skill.bundledName ?? null,
          description: skill.description?.trim() || null,
          sourceKind: skill.sourceKind,
          sourceLabel: skill.sourceLabel,
          skillFilePath: skill.skillFilePath
        }
        const key = entry.name.toLowerCase()
        const existing = byName.get(key)
        if (!existing || SOURCE_PRIORITY[entry.sourceKind] < SOURCE_PRIORITY[existing.sourceKind]) {
          byName.set(key, entry)
        }
      }
      return Array.from(byName.values()).sort((a, b) => {
        const pDiff = SOURCE_PRIORITY[a.sourceKind] - SOURCE_PRIORITY[b.sourceKind]
        return pDiff !== 0 ? pDiff : a.name.localeCompare(b.name)
      })
    })()
    return await withTimeout(scanPromise, SKILL_DISCOVERY_TIMEOUT_MS, [])
  }
}

/**
 * Formats concise thin-stub pointers for pinned skills without injecting full SKILL.md bodies.
 */
export function buildPinnedSkillsDirective(
  pinnedSkills: readonly string[] | undefined,
  availableSkills: readonly WorkflowSkillSummary[]
): string | null {
  if (!pinnedSkills || pinnedSkills.length === 0) {
    return null
  }
  const byLowerName = new Map<string, WorkflowSkillSummary>()
  for (const skill of availableSkills) {
    byLowerName.set(skill.name.toLowerCase(), skill)
    if (skill.bundledName) {
      byLowerName.set(skill.bundledName.toLowerCase(), skill)
    }
  }
  const lines: string[] = []
  const seen = new Set<string>()
  for (const rawName of pinnedSkills) {
    const trimmed = rawName.trim()
    const key = trimmed.toLowerCase()
    if (!trimmed || seen.has(key)) {
      continue
    }
    seen.add(key)
    const matched = byLowerName.get(key)
    if (matched?.bundledName) {
      lines.push(
        `- ${matched.name}: 优先运行 \`orca skills get ${matched.bundledName} --full\` 或读取 \`${matched.skillFilePath}\` 并严格遵循其规范。`
      )
    } else if (matched?.skillFilePath) {
      lines.push(`- ${matched.name}: 动手前先读取 \`${matched.skillFilePath}\` 并严格遵循其规范。`)
    } else {
      lines.push(`- ${trimmed}: 动手前先查阅已安装的「${trimmed}」技能规范并严格遵循。`)
    }
  }
  if (lines.length === 0) {
    return null
  }
  return `[指定技能]\n${lines.join('\n')}`
}

/** Formats at most 30 skills (name + <=80 char description) for Planner prompt budget safety. */
export function formatSkillsCatalogForPlanner(
  skills: readonly WorkflowSkillSummary[],
  maxItems = 30
): string[] {
  return skills.slice(0, maxItems).map((skill) => {
    const desc = (skill.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
    return desc ? `- ${skill.name}: ${desc}` : `- ${skill.name}`
  })
}

/** Composes concise workspace-rules bridge + thin-stub pinned skills prefix for AI nodes. */
export async function composeAiNodePromptPrefix(args: {
  cliId: WorkflowCliId
  repoPath: string | null
  pinnedSkills: readonly string[] | undefined
  skillsBridge: WorkflowSkillsBridge
}): Promise<string> {
  if (args.cliId === 'shell') {
    return ''
  }
  const parts: string[] = []
  if (args.repoPath) {
    const rules = await probeWorkspaceRules(args.repoPath)
    const rulesLine = buildWorkspaceRulesBridgeLine(args.cliId, rules)
    if (rulesLine) {
      parts.push(rulesLine)
    }
  }
  if (args.pinnedSkills && args.pinnedSkills.length > 0) {
    const avail = await args.skillsBridge.listSkills(args.repoPath, false).catch(() => [])
    const skillBlock = buildPinnedSkillsDirective(args.pinnedSkills, avail)
    if (skillBlock) {
      parts.push(skillBlock)
    }
  }
  return parts.join('\n\n')
}
