import type { PluginOptions } from 'claude-code'
import type { AgentMemoryLayer, AgentMemoryRuntimeToggles } from '../types'

export const ALL_LAYERS: readonly AgentMemoryLayer[] = ['L0', 'L1', 'L2', 'L3']

const TWO_PART_TLDS = new Set([
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn',
  'co.uk', 'org.uk', 'co.jp', 'ne.jp', 'or.jp',
  'com.hk', 'com.tw', 'com.au', 'co.kr', 'com.sg',
])

export type AgentMemoryConfig = {
  hubUrl: string
  instanceId: string
  userKey: string
  kernelUrl: string
  defaultAgentId: string
  useServerDefault: boolean
  projectAutoMatch: boolean
  pickOnFirstTurn: boolean
  autoSelectExpert: boolean
  injectMemory: boolean
  layers: AgentMemoryLayer[]
  topK: number
  skillIndex: boolean
  knowledgeIndex: boolean
  includeBorrowedMemories: boolean
  enableTools: boolean
  respectBindings: boolean
  writeMemory: boolean
  writeMinChars: number
  writeAssistant: boolean
  skillLearning: boolean
  allowSkillWrite: boolean
  allowWikiWrite: boolean
  assetReflection: boolean
  showSelectorBar: boolean
  allowedWorkspaces: string[]
  ignoredWorkspaces: string[]
  ignoreModelPatterns: string[]
  requireMatchingBaseUrl: boolean
  language: 'Auto' | '中文' | 'English'
  timeoutMs: number
  refreshMs: number
}

export type ActivationResult = {
  active: boolean
  reason: string
  ignoredBy?: 'workspace-ignored' | 'workspace-not-allowed' | 'model' | 'pattern' | 'baseurl'
}

const normalizeServiceUrl = (value: unknown) => {
  const raw = String(value ?? '').trim()
  if (raw === '') return ''
  // Strip browser hash routes (e.g. http://host:8125/#/team/api-keys) and trailing slashes.
  const withoutHash = raw.split('#')[0]?.trim() ?? ''
  return withoutHash.replace(/\/+$/, '')
}

const clampInt = (value: unknown, fallback: number, min: number, max: number) => {
  if (value === undefined || value === null) return fallback
  if (typeof value === 'string' && value.trim() === '') return fallback
  const raw = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number(value)
  if (!Number.isFinite(raw)) return fallback
  return Math.max(min, Math.min(max, Math.round(raw)))
}

export const parseLayers = (value: unknown, fallback: AgentMemoryLayer[] = ['L3', 'L2', 'L1']): AgentMemoryLayer[] => {
  const allowed = new Set<string>(ALL_LAYERS)
  const picked = String(value ?? '')
    .split(/[,\s]+/)
    .map(item => item.trim().toUpperCase())
    .filter((item): item is AgentMemoryLayer => allowed.has(item))
  return picked.length > 0 ? [...new Set(picked)] : [...fallback]
}

export const parseWorkspaceRules = (value: unknown): string[] => {
  const raw = String(value ?? '')
  return raw
    .split(/[,\n;]+/)
    .map(item => normalizeWorkspaceRule(item))
    .filter(item => item !== '')
}

export const normalizeWorkspaceRule = (raw: string): string => {
  const trimmed = raw.trim().replace(/\\/g, '/')
  if (trimmed === '') return ''
  if (trimmed === '/') return '/'
  return trimmed.replace(/\/+$/, '')
}

const escapeRegex = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')

const wildcardToRegExp = (pattern: string) =>
  new RegExp(`^${escapeRegex(pattern).replace(/\*/g, '.*')}$`, 'i')

export const matchWorkspaceRule = (
  workspacePath: string,
  rawRule: string,
  homeDir = '',
): boolean => {
  const wsNorm = normalizeWorkspaceRule(workspacePath)
  let rule = normalizeWorkspaceRule(rawRule)
  if (wsNorm === '' || rule === '') return false

  const homeNorm = normalizeWorkspaceRule(homeDir)
  if (rule === '~' && homeNorm !== '') {
    rule = homeNorm
  } else if (rule.startsWith('~/') && homeNorm !== '') {
    rule = `${homeNorm}${rule.slice(1)}`
  }

  const wsLower = wsNorm.toLowerCase()
  const ruleLower = rule.toLowerCase()
  const segments = wsNorm.split('/').filter(Boolean)
  const projectName = segments[segments.length - 1] ?? ''

  // Path-based rule (contains '/')
  if (ruleLower.includes('/')) {
    if (ruleLower.includes('*')) {
      if (wildcardToRegExp(ruleLower).test(wsLower)) return true
      // Also allow matching relative path patterns like "code/work/*" against suffix
      if (!ruleLower.startsWith('/') && new RegExp(`(?:^|/)${escapeRegex(ruleLower).replace(/\*/g, '.*')}(?:/|$)`, 'i').test(wsLower)) {
        return true
      }
      return false
    }
    if (ruleLower.startsWith('/')) {
      // Exact directory or any child project inside that workspace root
      return wsLower === ruleLower || wsLower.startsWith(`${ruleLower}/`)
    }
    // Relative path rule such as "Code/work" or "~/Code/work" (when homeDir unset)
    const rel = ruleLower.startsWith('~/') ? ruleLower.slice(2) : ruleLower.replace(/^\/+/, '')
    if (rel === '') return false
    return wsLower === rel || wsLower.endsWith(`/${rel}`) || wsLower.includes(`/${rel}/`)
  }

  // Folder / project name or wildcard pattern (no '/')
  if (ruleLower.includes('*')) {
    const rx = wildcardToRegExp(ruleLower)
    return rx.test(projectName) || segments.some(seg => rx.test(seg))
  }
  return projectName.toLowerCase() === ruleLower || segments.some(seg => seg.toLowerCase() === ruleLower)
}

export const parseModelPatterns = (value: unknown): string[] => {
  const raw = String(value ?? '')
  return raw
    .split(/[,\n;]+/)
    .map(item => item.trim())
    .filter(item => item !== '')
}

export const normalizeConfig = (options: PluginOptions): AgentMemoryConfig => {
  const rawLang = String(options.language ?? 'Auto')
  const language: AgentMemoryConfig['language'] =
    rawLang === '中文' || rawLang === 'zh-CN' || rawLang === 'zh'
      ? '中文'
      : rawLang === 'English' || rawLang === 'en'
        ? 'English'
        : 'Auto'

  return {
    hubUrl: normalizeServiceUrl(options.hubUrl),
    instanceId: String(options.instanceId ?? 'default').trim() || 'default',
    userKey: String(options.userKey ?? '').trim(),
    kernelUrl: normalizeServiceUrl(options.kernelUrl),
    defaultAgentId: String(options.defaultAgentId ?? '').trim(),
    useServerDefault: options.useServerDefault !== false,
    projectAutoMatch: options.projectAutoMatch !== false,
    pickOnFirstTurn: options.pickOnFirstTurn !== false,
    autoSelectExpert: options.autoSelectExpert !== false,
    injectMemory: options.injectMemory !== false,
    layers: parseLayers(options.layers),
    topK: clampInt(options.topK, 4, 1, 10),
    skillIndex: options.skillIndex !== false,
    knowledgeIndex: options.knowledgeIndex !== false,
    includeBorrowedMemories: options.includeBorrowedMemories !== false,
    enableTools: options.enableTools !== false,
    respectBindings: options.respectBindings !== false,
    writeMemory: options.writeMemory !== false,
    writeMinChars: clampInt(options.writeMinChars, 5, 0, 500),
    writeAssistant: options.writeAssistant !== false,
    skillLearning: options.skillLearning === true,
    allowSkillWrite: options.allowSkillWrite === true,
    allowWikiWrite: options.allowWikiWrite === true,
    assetReflection: options.assetReflection === true,
    showSelectorBar: options.showSelectorBar !== false,
    allowedWorkspaces: parseWorkspaceRules(options.allowedWorkspaces),
    ignoredWorkspaces: parseWorkspaceRules(options.ignoredWorkspaces),
    ignoreModelPatterns: parseModelPatterns(options.ignoreModelPatterns),
    requireMatchingBaseUrl: options.requireMatchingBaseUrl === true,
    language,
    // Keep strictly under Claude Code's 10,000 ms hook budget.
    timeoutMs: clampInt(options.timeoutMs, 5000, 1000, 8000),
    refreshMs: clampInt(options.refreshMs, 10000, 5000, 600000),
  }
}

export const isConfigured = (config: AgentMemoryConfig) => config.hubUrl !== '' && config.userKey !== ''

export const kernelBaseOf = (config: AgentMemoryConfig) => {
  if (config.kernelUrl !== '') return config.kernelUrl
  if (config.hubUrl === '') return ''
  try {
    const parsed = new URL(config.hubUrl)
    return `${parsed.protocol}//${parsed.hostname}:8420`
  } catch {
    return ''
  }
}

export const keyHintOf = (userKey: string) => {
  if (userKey === '') return ''
  return userKey.length <= 4 ? '****' : `****${userKey.slice(-4)}`
}

export const resolveLocale = (config: AgentMemoryConfig, envLocale: string): 'zh' | 'en' => {
  if (config.language === '中文') return 'zh'
  if (config.language === 'English') return 'en'
  return /^zh/i.test(envLocale) ? 'zh' : 'en'
}

export const effectiveFlags = (config: AgentMemoryConfig, toggles: AgentMemoryRuntimeToggles) => ({
  useServerDefault: toggles.useServerDefault ?? config.useServerDefault,
  projectAutoMatch: toggles.projectAutoMatch ?? config.projectAutoMatch,
  pickOnFirstTurn: toggles.pickOnFirstTurn ?? config.pickOnFirstTurn,
  requireMatchingBaseUrl: toggles.requireMatchingBaseUrl ?? config.requireMatchingBaseUrl,
  injectMemory: toggles.injectMemory ?? config.injectMemory,
  knowledgeIndex: toggles.knowledgeIndex ?? config.knowledgeIndex,
  includeBorrowedMemories: toggles.includeBorrowedMemories ?? config.includeBorrowedMemories,
  writeMemory: toggles.writeMemory ?? config.writeMemory,
  skillLearning: toggles.skillLearning ?? config.skillLearning,
  allowSkillWrite: toggles.allowSkillWrite ?? config.allowSkillWrite,
  allowWikiWrite: toggles.allowWikiWrite ?? config.allowWikiWrite,
  assetReflection: toggles.assetReflection ?? config.assetReflection,
  showSelectorBar: toggles.showSelectorBar ?? config.showSelectorBar,
})

const isLoopbackHost = (host: string) => host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'

const isIpHost = (host: string) => {
  const bare = host.replace(/^\[|\]$/g, '')
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(bare)) return true
  return bare.includes(':')
}

const registrableDomain = (host: string): string => {
  const clean = host.toLowerCase().replace(/\.$/, '')
  if (clean === '' || isIpHost(clean) || isLoopbackHost(clean)) return clean
  const parts = clean.split('.').filter(Boolean)
  if (parts.length <= 2) return clean
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`
  if (TWO_PART_TLDS.has(lastTwo) && parts.length >= 3) {
    return `${parts[parts.length - 3]}.${lastTwo}`
  }
  return lastTwo
}

export const extractUrlHosts = (rawUrl: string): string[] => {
  const text = rawUrl.trim()
  if (text === '') return []
  const hosts = new Set<string>()
  const candidates = text.match(/https?:\/\/[^\s"'<>]+/gi) ?? [text]
  for (const candidate of candidates) {
    try {
      const parsed = new URL(candidate)
      if (parsed.hostname) hosts.add(parsed.hostname.toLowerCase())
    } catch {
      // ignore unparseable segments
    }
  }
  return [...hosts]
}

export const hostsMatch = (hostA: string, hostB: string): boolean => {
  const a = hostA.trim().toLowerCase().replace(/\.$/, '')
  const b = hostB.trim().toLowerCase().replace(/\.$/, '')
  if (a === '' || b === '') return false
  if (a === b) return true
  if (isLoopbackHost(a) && isLoopbackHost(b)) return true
  if (isIpHost(a) || isIpHost(b) || isLoopbackHost(a) || isLoopbackHost(b)) return false
  if (a.endsWith(`.${b}`) || b.endsWith(`.${a}`)) return true
  const domA = registrableDomain(a)
  const domB = registrableDomain(b)
  return domA !== '' && domA === domB && domA.includes('.')
}

export const normalizeModelId = (modelId: string) => modelId.trim().toLowerCase().replace(/\[[^\]]+\]$/, '')

export type ActivationContext = {
  workspacePath?: string
  homeDir?: string
  allowedWorkspaces?: readonly string[]
  ignoredWorkspaces?: readonly string[]
}

/**
 * Workspace & Model activation evaluation:
 * 1. Workspace ignorelist (config + runtime) -> ALWAYS wins; hidden & no Memory Hub calls.
 * 2. Workspace allowlist (config + runtime) -> when non-empty, ONLY matching workspaces are active.
 *    When empty, all non-ignored workspaces are active by default.
 * 3. If the active model is in the persisted `ignoredModels` list -> hidden.
 * 4. If the active model (ID or label) matches any pattern in `ignoreModelPatterns` -> hidden.
 * 5. Optional strict direct-mode check (`requireMatchingBaseUrl`).
 * 6. Otherwise -> active (card shown).
 */
export const evaluateActivation = (
  config: AgentMemoryConfig,
  toggles: AgentMemoryRuntimeToggles,
  baseUrl: string,
  modelId: string,
  modelLabel = '',
  ignoredModels: readonly string[] = [],
  wsCtx?: ActivationContext,
): ActivationResult => {
  const workspacePath = (wsCtx?.workspacePath ?? '').trim()
  const homeDir = (wsCtx?.homeDir ?? '').trim()
  const combinedIgnoredWs = [
    ...config.ignoredWorkspaces,
    ...(wsCtx?.ignoredWorkspaces ?? []),
  ]
  for (const rule of combinedIgnoredWs) {
    if (matchWorkspaceRule(workspacePath, rule, homeDir)) {
      return { active: false, ignoredBy: 'workspace-ignored', reason: `workspace-ignored:${rule}` }
    }
  }

  const combinedAllowedWs = [
    ...config.allowedWorkspaces,
    ...(wsCtx?.allowedWorkspaces ?? []),
  ]
  if (combinedAllowedWs.length > 0) {
    const allowed = combinedAllowedWs.some(rule => matchWorkspaceRule(workspacePath, rule, homeDir))
    if (!allowed) {
      return {
        active: false,
        ignoredBy: 'workspace-not-allowed',
        reason: `workspace-not-allowed:${workspacePath || '(unknown)'}`,
      }
    }
  }

  const normModel = normalizeModelId(modelId)
  if (normModel !== '' && ignoredModels.some(item => normalizeModelId(item) === normModel)) {
    return { active: false, ignoredBy: 'model', reason: `ignored:${normModel}` }
  }

  const modelLower = modelId.trim().toLowerCase()
  const target = `${modelLower} ${modelLabel.trim().toLowerCase()}`.trim()
  if (target !== '' && config.ignoreModelPatterns.length > 0) {
    for (const rawPattern of config.ignoreModelPatterns) {
      const clean = rawPattern.replace(/\*+/g, '').trim().toLowerCase()
      if (clean === '') continue
      const matched = clean.endsWith('/') ? modelLower.startsWith(clean) : target.includes(clean)
      if (matched) {
        return { active: false, ignoredBy: 'pattern', reason: `pattern:${rawPattern}` }
      }
    }
  }

  const flags = effectiveFlags(config, toggles)
  if (flags.requireMatchingBaseUrl) {
    const hubHosts = extractUrlHosts(config.hubUrl)
    const baseHosts = extractUrlHosts(baseUrl)
    const hubIsRemote = hubHosts.length > 0 && !hubHosts.every(isLoopbackHost)
    const baseIsLoopbackOnly = baseHosts.length > 0 && baseHosts.every(isLoopbackHost)
    // Behind a local loopback router (e.g. magpie -> 127.0.0.1) pointing to a remote Hub,
    // upstream baseUrl is opaque, so fall back to blacklist instead of hiding everything.
    if (!(hubIsRemote && baseIsLoopbackOnly)) {
      const matched = baseHosts.some(bHost => hubHosts.some(hHost => hostsMatch(bHost, hHost)))
      if (!matched) {
        return {
          active: false,
          ignoredBy: 'baseurl',
          reason: `base=${baseHosts[0] || '(unset)'} != hub=${hubHosts[0] || '(unset)'}`,
        }
      }
    }
  }

  return { active: true, reason: 'ok' }
}
