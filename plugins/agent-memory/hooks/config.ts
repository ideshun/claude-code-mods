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
  autoSelectExpert: boolean
  injectMemory: boolean
  layers: AgentMemoryLayer[]
  topK: number
  skillIndex: boolean
  enableTools: boolean
  respectBindings: boolean
  writeMemory: boolean
  writeAssistant: boolean
  skillLearning: boolean
  showSelectorBar: boolean
  matchModelEndpoint: boolean
  modelMatchPatterns: string[]
  language: 'Auto' | '中文' | 'English'
  timeoutMs: number
  refreshMs: number
}

export type EndpointMatchResult = {
  matched: boolean
  via: 'disabled' | 'baseurl' | 'model' | 'none'
  detail: string
}

const normalizeServiceUrl = (value: unknown) => {
  const raw = String(value ?? '').trim()
  if (raw === '') return ''
  // Strip browser hash routes (e.g. http://host:8125/#/team/api-keys) and trailing slashes.
  const withoutHash = raw.split('#')[0]?.trim() ?? ''
  return withoutHash.replace(/\/+$/, '')
}

const clampInt = (value: unknown, fallback: number, min: number, max: number) => {
  const raw = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : Number(value)
  if (!Number.isFinite(raw)) return fallback
  return Math.max(min, Math.min(max, Math.round(raw)))
}

export const parseLayers = (value: unknown, fallback: AgentMemoryLayer[] = ['L3', 'L2']): AgentMemoryLayer[] => {
  const allowed = new Set<string>(ALL_LAYERS)
  const picked = String(value ?? '')
    .split(/[,\s]+/)
    .map(item => item.trim().toUpperCase())
    .filter((item): item is AgentMemoryLayer => allowed.has(item))
  return picked.length > 0 ? [...new Set(picked)] : [...fallback]
}

export const parseModelPatterns = (value: unknown, defaultValue = 'memory-'): string[] => {
  const raw = value === undefined ? defaultValue : String(value ?? '')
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
    autoSelectExpert: options.autoSelectExpert !== false,
    injectMemory: options.injectMemory !== false,
    layers: parseLayers(options.layers),
    topK: clampInt(options.topK, 4, 1, 10),
    skillIndex: options.skillIndex !== false,
    enableTools: options.enableTools !== false,
    respectBindings: options.respectBindings !== false,
    writeMemory: options.writeMemory === true,
    writeAssistant: options.writeAssistant !== false,
    skillLearning: options.skillLearning === true,
    showSelectorBar: options.showSelectorBar !== false,
    matchModelEndpoint: options.matchModelEndpoint === true,
    modelMatchPatterns: parseModelPatterns(options.modelMatchPatterns, 'memory-'),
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
  matchModelEndpoint: toggles.matchModelEndpoint ?? config.matchModelEndpoint,
  injectMemory: toggles.injectMemory ?? config.injectMemory,
  writeMemory: toggles.writeMemory ?? config.writeMemory,
  skillLearning: toggles.skillLearning ?? config.skillLearning,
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

export const evaluateEndpointMatch = (
  config: AgentMemoryConfig,
  toggles: AgentMemoryRuntimeToggles,
  baseUrl: string,
  modelId: string,
  modelLabel = '',
  allowedModels: readonly string[] = [],
): EndpointMatchResult => {
  const flags = effectiveFlags(config, toggles)
  if (!flags.matchModelEndpoint) {
    return { matched: true, via: 'disabled', detail: 'endpoint-match-off' }
  }

  const hubHosts = extractUrlHosts(config.hubUrl)
  const baseHosts = extractUrlHosts(baseUrl)

  // Strategy 1: Direct / same-host or same-domain match between ANTHROPIC_BASE_URL and hubUrl.
  for (const bHost of baseHosts) {
    for (const hHost of hubHosts) {
      if (hostsMatch(bHost, hHost)) {
        return { matched: true, via: 'baseurl', detail: `${bHost} ~ ${hHost}` }
      }
    }
  }

  // Strategy 2a: Explicitly allowed model IDs (e.g. magpie opaque aliases added via /expert allow or Pane).
  const normModel = normalizeModelId(modelId)
  if (normModel !== '' && allowedModels.some(item => normalizeModelId(item) === normModel)) {
    return { matched: true, via: 'model', detail: `allowed:${normModel}` }
  }

  // Strategy 2b: Gateway / proxy-router model pattern match (e.g. memory-deepseek/*).
  const target = `${modelId} ${modelLabel}`.toLowerCase().trim()
  if (target !== '' && config.modelMatchPatterns.length > 0) {
    for (const rawPattern of config.modelMatchPatterns) {
      const clean = rawPattern.replace(/\*+/g, '').trim().toLowerCase()
      if (clean !== '' && target.includes(clean)) {
        return { matched: true, via: 'model', detail: rawPattern }
      }
    }
  }

  const baseDesc = baseHosts[0] || '(unset)'
  const modelDesc = modelId || '(unknown)'
  return { matched: false, via: 'none', detail: `base=${baseDesc}, model=${modelDesc}` }
}
