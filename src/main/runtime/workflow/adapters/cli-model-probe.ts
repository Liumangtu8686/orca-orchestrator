import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type {
  CliEffortSupport,
  CliModelDescriptor,
  WorkflowEffort
} from '../../../../shared/workflow/workflow-types'
import { KIRO_MODEL_LISTING_ARGS, parseKiroModelListing } from '../../../kiro/kiro-model-listing'
import { parseAgyModelListing } from '../../../antigravity/acp/antigravity-model-listing'
import { parseCursorModels } from '../../../../shared/source-control/ai/generation/commit-message-model-parsers'

export type ProbedCliModelCatalog = {
  availableModels: CliModelDescriptor[]
  defaultModel: string | null
  supportedEfforts: Exclude<WorkflowEffort, null>[]
  effortSupport: CliEffortSupport
}

const STANDARD_EFFORTS: Exclude<WorkflowEffort, null>[] = ['low', 'medium', 'high', 'xhigh', 'max']
const GROK_EFFORTS: Exclude<WorkflowEffort, null>[] = ['low', 'medium', 'high', 'xhigh']
const VALID_EFFORT_SET = new Set<string>(STANDARD_EFFORTS)
const MODEL_PROBE_TIMEOUT_MS = 15_000
const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g

function filterSupportedEfforts(raw: unknown): Exclude<WorkflowEffort, null>[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const out: Exclude<WorkflowEffort, null>[] = []
  for (const item of raw) {
    const val =
      typeof item === 'string'
        ? item
        : item && typeof item === 'object' && 'effort' in item
          ? String((item as { effort?: unknown }).effort ?? '')
          : ''
    if (VALID_EFFORT_SET.has(val) && !out.includes(val as Exclude<WorkflowEffort, null>)) {
      out.push(val as Exclude<WorkflowEffort, null>)
    }
  }
  return out
}

async function probeCodexModels(): Promise<ProbedCliModelCatalog> {
  const codexHome = process.env.CODEX_HOME?.trim() || join(homedir(), '.codex')
  const cachePath = join(codexHome, 'models_cache.json')
  try {
    const raw = await readFile(cachePath, 'utf8')
    const parsed = JSON.parse(raw) as {
      models?: {
        slug?: string
        visibility?: string
        default_reasoning_level?: string
        supported_reasoning_levels?: unknown[]
      }[]
    }
    const items = Array.isArray(parsed.models) ? parsed.models : []
    const visible: CliModelDescriptor[] = []
    const hidden: CliModelDescriptor[] = []
    for (const m of items) {
      if (!m.slug) {
        continue
      }
      const effs = filterSupportedEfforts(m.supported_reasoning_levels)
      const defEff =
        m.default_reasoning_level && VALID_EFFORT_SET.has(m.default_reasoning_level)
          ? (m.default_reasoning_level as Exclude<WorkflowEffort, null>)
          : 'medium'
      const desc: CliModelDescriptor = {
        id: m.slug,
        label: m.slug,
        ...(m.visibility === 'list' ? {} : { note: '扩展' }),
        defaultEffort: defEff,
        supportedEfforts: effs.length > 0 ? effs : STANDARD_EFFORTS
      }
      if (m.visibility === 'list') {
        visible.push(desc)
      } else {
        hidden.push(desc)
      }
    }
    const combined = [...visible, ...hidden]
    if (combined.length > 0) {
      return {
        availableModels: combined,
        defaultModel: combined[0].id,
        supportedEfforts: STANDARD_EFFORTS,
        effortSupport: 'full'
      }
    }
  } catch {
    // Fallback below if ~/.codex/models_cache.json is missing or unreadable
  }
  return {
    availableModels: [
      { id: 'gpt-6-luna', label: 'gpt-6-luna', defaultEffort: 'medium' },
      { id: 'gpt-5.6-luna', label: 'gpt-5.6-luna', defaultEffort: 'medium' }
    ],
    defaultModel: 'gpt-6-luna',
    supportedEfforts: STANDARD_EFFORTS,
    effortSupport: 'full'
  }
}

async function probeKiroModels(
  executable: string | null,
  online: boolean
): Promise<ProbedCliModelCatalog> {
  if (executable && online) {
    try {
      const res = await runProcess({
        program: executable,
        args: [...KIRO_MODEL_LISTING_ARGS],
        timeoutMs: MODEL_PROBE_TIMEOUT_MS,
        maxOutputBytes: 256 * 1024,
        env: { ...process.env, NO_COLOR: '1', CI: 'true' }
      })
      if (res.code === 0 && res.stdout.trim()) {
        const parsed = parseKiroModelListing(res.stdout)
        if (parsed.length > 0) {
          const defaultEntry = parsed.find((m) => m.isDefault) ?? parsed[0]
          return {
            availableModels: parsed.map((m) => ({
              id: m.id,
              label: m.id,
              ...(m.description ? { note: m.description } : {}),
              ...(m.id === 'auto' ? { supportedEfforts: [] } : {})
            })),
            defaultModel: defaultEntry.id,
            supportedEfforts: STANDARD_EFFORTS,
            effortSupport: 'model_dependent'
          }
        }
      }
    } catch {
      // Fall back to curated defaults
    }
  }
  return {
    availableModels: [
      { id: 'auto', label: 'auto', note: '自动路由', supportedEfforts: [] },
      { id: 'claude-sonnet-4.5', label: 'claude-sonnet-4.5' },
      { id: 'claude-haiku-4.5', label: 'claude-haiku-4.5' }
    ],
    defaultModel: 'auto',
    supportedEfforts: STANDARD_EFFORTS,
    effortSupport: 'model_dependent'
  }
}

function probeAgyModels(authStdout: string | null, online: boolean): ProbedCliModelCatalog {
  if (online && authStdout?.trim()) {
    const parsed = parseAgyModelListing(authStdout)
    if (parsed.length > 0) {
      const defaultEntry = parsed.find((m) => m.isDefault) ?? parsed[0]
      return {
        availableModels: parsed.map((m) => ({
          id: m.id,
          label: m.label || m.id
        })),
        defaultModel: defaultEntry.id,
        supportedEfforts: STANDARD_EFFORTS,
        effortSupport: 'full'
      }
    }
  }
  return {
    availableModels: [
      { id: 'gemini-3.5-pro', label: 'gemini-3.5-pro', note: '登录后同步' },
      { id: 'gemini-3.5-flash', label: 'gemini-3.5-flash', note: '登录后同步' }
    ],
    defaultModel: 'gemini-3.5-pro',
    supportedEfforts: STANDARD_EFFORTS,
    effortSupport: 'full'
  }
}

export function parseGrokModelListing(stdout: string): {
  models: CliModelDescriptor[]
  defaultModel: string | null
} {
  let declaredDefault: string | null = null
  const models: CliModelDescriptor[] = []
  const seen = new Set<string>()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.replace(ZERO_WIDTH_RE, '').trim()
    if (!line) {
      continue
    }
    const defMatch = /^default\s+model\s*:\s*([A-Za-z0-9._:/-]+)$/i.exec(line)
    if (defMatch) {
      declaredDefault = defMatch[1]
      continue
    }
    const itemMatch = /^([*-])\s+([A-Za-z0-9._:/-]+)(?:\s+\((default)\))?$/i.exec(line)
    if (!itemMatch) {
      continue
    }
    const id = itemMatch[2]
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    if (itemMatch[1] === '*' || itemMatch[3]) {
      declaredDefault = declaredDefault ?? id
    }
    models.push({
      id,
      label: id,
      defaultEffort: 'medium',
      supportedEfforts: GROK_EFFORTS
    })
  }
  const defaultModel =
    (declaredDefault && models.some((m) => m.id === declaredDefault) ? declaredDefault : null) ??
    models[0]?.id ??
    null
  return { models, defaultModel }
}

function probeGrokModels(authStdout: string | null, online: boolean): ProbedCliModelCatalog {
  if (online && authStdout?.trim()) {
    const parsed = parseGrokModelListing(authStdout)
    if (parsed.models.length > 0) {
      return {
        availableModels: parsed.models,
        defaultModel: parsed.defaultModel,
        supportedEfforts: GROK_EFFORTS,
        effortSupport: 'full'
      }
    }
  }
  return {
    availableModels: [
      {
        id: 'grok-4.7',
        label: 'grok-4.7',
        defaultEffort: 'medium',
        supportedEfforts: GROK_EFFORTS
      },
      {
        id: 'grok-4.7-build-fast',
        label: 'grok-4.7-build-fast',
        defaultEffort: 'medium',
        supportedEfforts: GROK_EFFORTS
      },
      {
        id: 'grok-4.6',
        label: 'grok-4.6',
        defaultEffort: 'medium',
        supportedEfforts: GROK_EFFORTS
      },
      { id: 'grok-4.5', label: 'grok-4.5', defaultEffort: 'medium', supportedEfforts: GROK_EFFORTS }
    ],
    defaultModel: 'grok-4.7',
    supportedEfforts: GROK_EFFORTS,
    effortSupport: 'full'
  }
}

export function parseCursorModelListing(stdout: string): {
  models: CliModelDescriptor[]
  defaultModel: string | null
} {
  const cleanedLines = stdout
    .replace(ZERO_WIDTH_RE, '')
    .split(/\r?\n/)
    .filter((line) => {
      const t = line.trim()
      return t.length > 0 && !/^available models$/i.test(t) && !/^tip:/i.test(t)
    })
  const parsed = parseCursorModels(cleanedLines.join('\n'))
  const models: CliModelDescriptor[] = parsed.map((m) => ({
    id: m.id,
    label: m.label.replace(ZERO_WIDTH_RE, '').trim() || m.id,
    supportedEfforts: []
  }))
  const defaultEntry = parsed.find((m) => m.isDefault) ?? parsed.find((m) => m.id === 'auto')
  return {
    models,
    defaultModel: defaultEntry?.id ?? models[0]?.id ?? null
  }
}

async function probeCursorModels(
  executable: string | null,
  online: boolean
): Promise<ProbedCliModelCatalog> {
  if (executable && online) {
    try {
      const res = await runProcess({
        program: executable,
        args: ['models'],
        timeoutMs: MODEL_PROBE_TIMEOUT_MS,
        maxOutputBytes: 512 * 1024,
        env: { ...process.env, NO_COLOR: '1', CI: 'true' }
      })
      if (res.code === 0 && res.stdout.trim()) {
        const parsed = parseCursorModelListing(res.stdout)
        if (parsed.models.length > 0) {
          return {
            availableModels: parsed.models,
            defaultModel: parsed.defaultModel,
            supportedEfforts: [],
            effortSupport: 'none'
          }
        }
      }
    } catch {
      // Fall back to curated defaults
    }
  }
  return {
    availableModels: [
      { id: 'auto', label: 'Auto', note: '自动路由', supportedEfforts: [] },
      { id: 'composer-2.5', label: 'Composer 2.5', supportedEfforts: [] },
      {
        id: 'claude-sonnet-5-thinking-high',
        label: 'Claude Sonnet 5 Thinking',
        supportedEfforts: []
      },
      { id: 'gpt-5.3-codex', label: 'Codex 5.3', supportedEfforts: [] }
    ],
    defaultModel: 'auto',
    supportedEfforts: [],
    effortSupport: 'none'
  }
}

export async function probeCliModelCatalog(args: {
  cliId: string
  executable: string | null
  online: boolean
  authStdout: string | null
}): Promise<ProbedCliModelCatalog> {
  if (args.cliId === 'codex') {
    return probeCodexModels()
  }
  if (args.cliId === 'kiro') {
    return probeKiroModels(args.executable, args.online)
  }
  if (args.cliId === 'agy') {
    return probeAgyModels(args.authStdout, args.online)
  }
  if (args.cliId === 'grok') {
    return probeGrokModels(args.authStdout, args.online)
  }
  if (args.cliId === 'cursor') {
    return probeCursorModels(args.executable, args.online)
  }
  if (args.cliId === 'claude') {
    return {
      availableModels: [
        { id: 'claude-sonnet-4-5', label: 'claude-sonnet-4-5' },
        { id: 'claude-opus-4-5', label: 'claude-opus-4-5' }
      ],
      defaultModel: 'claude-sonnet-4-5',
      supportedEfforts: [],
      effortSupport: 'none'
    }
  }
  if (args.cliId === 'gemini') {
    return {
      availableModels: [
        { id: 'gemini-2.5-pro', label: 'gemini-2.5-pro' },
        { id: 'gemini-2.5-flash', label: 'gemini-2.5-flash' }
      ],
      defaultModel: 'gemini-2.5-pro',
      supportedEfforts: [],
      effortSupport: 'none'
    }
  }
  return {
    availableModels: [],
    defaultModel: null,
    supportedEfforts: [],
    effortSupport: 'none'
  }
}
