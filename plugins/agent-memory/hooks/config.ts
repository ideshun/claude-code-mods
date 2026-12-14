import type { PluginOptions } from 'claude-code'
import type { AgentMemoryLayer, AgentMemoryRuntimeToggles } from '../types'

export const ALL_LAYERS: readonly AgentMemoryLayer[] = ['L0', 'L1', 'L2', 'L3']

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
  language: 'Auto' | '中文' | 'English'
  timeoutMs: number
  refreshMs: number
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
  injectMemory: toggles.injectMemory ?? config.injectMemory,
  writeMemory: toggles.writeMemory ?? config.writeMemory,
  skillLearning: toggles.skillLearning ?? config.skillLearning,
  showSelectorBar: toggles.showSelectorBar ?? config.showSelectorBar,
})
