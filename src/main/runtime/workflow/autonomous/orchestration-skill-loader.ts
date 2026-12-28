import type { AutonomousAllowedProfile } from '../../../../shared/workflow/workflow-types'
import bundledSkillRaw from './assets/orchestration-skill.md?raw'

export type LoadedOrchestrationSkill = {
  id: string
  version: string
  title: string
  body: string
  raw: string
}

let cachedSkill: LoadedOrchestrationSkill | null = null

function parseFrontmatterField(frontmatter: string, key: string, fallback: string): string {
  const re = new RegExp(`^${key}:\\s*(.+)$`, 'm')
  const match = re.exec(frontmatter)
  return match ? match[1].trim().replace(/^['"]|['"]$/g, '') : fallback
}

export function parseOrchestrationSkillMarkdown(raw: string): LoadedOrchestrationSkill {
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
  const fmMatch = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized)
  if (!fmMatch) {
    return {
      id: 'orca-autonomous-orchestration',
      version: '1.0.0',
      title: '全自动推进编排策略',
      body: normalized,
      raw: normalized
    }
  }
  const frontmatter = fmMatch[1]
  const body = fmMatch[2].trim()
  return {
    id: parseFrontmatterField(frontmatter, 'id', 'orca-autonomous-orchestration'),
    version: parseFrontmatterField(frontmatter, 'version', '1.0.0'),
    title: parseFrontmatterField(frontmatter, 'title', '全自动推进编排策略'),
    body,
    raw: normalized
  }
}

/** Loads the version-bundled autonomous orchestration skill rulebook. */
export function loadOrchestrationSkill(): LoadedOrchestrationSkill {
  if (!cachedSkill) {
    cachedSkill = parseOrchestrationSkillMarkdown(bundledSkillRaw)
  }
  return cachedSkill
}

/** Optional Phase 5C extensibility slot: injects explicit allowed expert profiles only when configured. */
export function formatAllowedProfilesSection(
  allowedProfiles?: readonly AutonomousAllowedProfile[]
): string {
  if (!allowedProfiles || allowedProfiles.length === 0) {
    return ''
  }
  const lines = allowedProfiles.map((p) => {
    const modelPart = p.model ? `model=${p.model}` : 'model=default'
    const effortPart = p.effort ? `, effort=${p.effort}` : ''
    const notePart = p.description ? ` — ${p.description}` : ''
    return `- ${p.id}: cliId=${p.cliId}, ${modelPart}${effortPart}${notePart}`
  })
  return `【已授权专家档案】\n${lines.join('\n')}`
}
