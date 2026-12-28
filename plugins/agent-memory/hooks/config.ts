import type { PluginOptions } from 'claude-code'
import type { AgentMemoryLayer, AgentMemoryRuntimeToggles } from '../types'
import { msg } from './i18n'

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
  /** 列表/选用/自动匹配是否包含队友创建的团队共享专家；默认关闭（当前 Hub 记忆数据面仅 owner 可读写）。 */
  loadTeamSharedExperts: boolean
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
    // 容错全角分隔符（全角逗号/顿号/全角分号），中文输入法下整串被当成一条废规则的高频踩坑点
    .split(/[,，、;；\n]+/)
    .map(item => {
      let text = item.trim()
      // 剥离成对引号（半角双/单引号与全角双/单引号）
      if (text.length >= 2) {
        const pairs: ReadonlyArray<readonly [string, string]> = [
          ['"', '"'],
          ["'", "'"],
          ['\u201c', '\u201d'],
          ['\u2018', '\u2019'],
        ]
        for (const [open, close] of pairs) {
          if (text.startsWith(open) && text.endsWith(close)) {
            text = text.slice(1, -1).trim()
            break
          }
        }
      }
      return normalizeWorkspaceRule(text)
    })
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
      // dir/* 与 dir/** 同时匹配 dir 根目录本身，与精确路径语义对齐
      const base = ruleLower.replace(/\/\*+$/, '')
      if (base !== ruleLower && base !== '' && base.includes('/') && !base.includes('*')) {
        if (base.startsWith('/')) {
          return wsLower === base || wsLower.startsWith(`${base}/`)
        }
        const rel = base.replace(/^\/+/, '')
        return wsLower === rel || wsLower.endsWith(`/${rel}`) || wsLower.includes(`/${rel}/`)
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
    loadTeamSharedExperts: options.loadTeamSharedExperts === true,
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

export const effectiveFlags = (
  config: AgentMemoryConfig,
  toggles: AgentMemoryRuntimeToggles,
  localConfig?: WorkspaceLocalConfig | null,
) => {
  const localPinnedExpert = Boolean(localConfig?.agentId || localConfig?.expert)
  const pickOnFirstTurn = localConfig?.pickOnFirstTurn !== undefined
    ? localConfig.pickOnFirstTurn
    : localPinnedExpert
      ? false
      : (toggles.pickOnFirstTurn ?? config.pickOnFirstTurn)
  return {
    useServerDefault: toggles.useServerDefault ?? config.useServerDefault,
    projectAutoMatch: toggles.projectAutoMatch ?? config.projectAutoMatch,
    pickOnFirstTurn,
    requireMatchingBaseUrl: toggles.requireMatchingBaseUrl ?? config.requireMatchingBaseUrl,
    injectMemory: localConfig?.injectMemory ?? toggles.injectMemory ?? config.injectMemory,
    knowledgeIndex: toggles.knowledgeIndex ?? config.knowledgeIndex,
    includeBorrowedMemories: toggles.includeBorrowedMemories ?? config.includeBorrowedMemories,
    writeMemory: localConfig?.writeMemory ?? toggles.writeMemory ?? config.writeMemory,
    skillLearning: toggles.skillLearning ?? config.skillLearning,
    allowSkillWrite: toggles.allowSkillWrite ?? config.allowSkillWrite,
    allowWikiWrite: toggles.allowWikiWrite ?? config.allowWikiWrite,
    assetReflection: toggles.assetReflection ?? config.assetReflection,
    showSelectorBar: toggles.showSelectorBar ?? config.showSelectorBar,
  }
}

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

export type WorkspaceLocalConfig = {
  /** Explicitly enable or disable Agent Memory for this workspace/bot (`true` bypasses global allowlist; `false` disables like ignorelist). */
  enabled?: boolean
  /** Pin this workspace/bot to a specific expert by name or ID. */
  expert?: string
  /** Optional explicit agentId (takes precedence over `expert`). */
  agentId?: string
  /** Optional teamId or team name to narrow expert lookup. */
  teamId?: string
  team?: string
  /** Override `pickOnFirstTurn` for this workspace/bot. */
  pickOnFirstTurn?: boolean
  /** Override `injectMemory` for this workspace/bot. */
  injectMemory?: boolean
  /** Override `writeMemory` for this workspace/bot. */
  writeMemory?: boolean
  /** Mark this workspace as a headless / third-party chat host (fail-open if `$.ui.ask` is unsupported). */
  headless?: boolean
}

export const parseWorkspaceLocalConfig = (raw: string): WorkspaceLocalConfig | null => {
  const trimmed = raw.trim()
  if (trimmed === '') return null
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const rec = parsed as Record<string, unknown>
    const str = (...keys: string[]) => {
      for (const k of keys) {
        if (typeof rec[k] === 'string' && rec[k].trim() !== '') return rec[k].trim()
      }
      return undefined
    }
    const bool = (...keys: string[]) => {
      for (const k of keys) {
        if (typeof rec[k] === 'boolean') return rec[k]
      }
      return undefined
    }
    const out: WorkspaceLocalConfig = {}
    const enabled = bool('enabled')
    if (enabled !== undefined) out.enabled = enabled
    const expert = str('expert', 'agentName', 'agent_name', 'agent')
    if (expert !== undefined) out.expert = expert
    const agentId = str('agentId', 'agent_id')
    if (agentId !== undefined) out.agentId = agentId
    const teamId = str('teamId', 'team_id')
    if (teamId !== undefined) out.teamId = teamId
    const team = str('team', 'teamName', 'team_name')
    if (team !== undefined) out.team = team
    const pickOnFirstTurn = bool('pickOnFirstTurn', 'pick_on_first_turn')
    if (pickOnFirstTurn !== undefined) out.pickOnFirstTurn = pickOnFirstTurn
    const injectMemory = bool('injectMemory', 'inject_memory')
    if (injectMemory !== undefined) out.injectMemory = injectMemory
    const writeMemory = bool('writeMemory', 'write_memory')
    if (writeMemory !== undefined) out.writeMemory = writeMemory
    const headless = bool('headless')
    if (headless !== undefined) out.headless = headless
    return Object.keys(out).length > 0 ? out : null
  } catch {
    return null
  }
}

/**
 * Resolve the main repository path from a Git worktree `.git` file (`gitdir: .../.git/worktrees/<name>`).
 * Returns `""` if not a linked worktree.
 */
export const resolveWorktreeMainRepo = (workspacePath: string, dotGitContent: string): string => {
  const match = dotGitContent.match(/^\s*gitdir:\s*(.+?)\s*$/im)
  if (!match?.[1]) return ''
  let gitDir = match[1].trim().replace(/\\/g, '/')
  if (gitDir === '') return ''
  if (!gitDir.startsWith('/') && !/^[a-zA-Z]:\//.test(gitDir)) {
    const base = normalizeWorkspaceRule(workspacePath)
    if (base === '') return ''
    const parts = base.split('/').filter(Boolean)
    const leadingSlash = base.startsWith('/')
    for (const seg of gitDir.split('/')) {
      if (seg === '' || seg === '.') continue
      if (seg === '..') {
        if (parts.length > 0) parts.pop()
      } else {
        parts.push(seg)
      }
    }
    gitDir = `${leadingSlash ? '/' : ''}${parts.join('/')}`
  }
  const wtMatch = gitDir.replace(/\/+$/, '').match(/^(.*)\/\.git\/worktrees\/[^/]+$/i)
  if (!wtMatch?.[1]) return ''
  return normalizeWorkspaceRule(wtMatch[1])
}

export type ActivationContext = {
  workspacePath?: string
  fallbackWorkspacePath?: string
  homeDir?: string
  allowedWorkspaces?: readonly string[]
  ignoredWorkspaces?: readonly string[]
  localEnabled?: boolean
}

/**
 * Workspace & Model activation evaluation:
 * 1. Workspace `.agent-memory.json` with `enabled: false` -> disabled.
 * 2. Workspace ignorelist (config + runtime) -> ALWAYS wins; hidden & no Memory Hub calls.
 * 3. Workspace allowlist (config + runtime) -> when non-empty (and not explicitly `localEnabled: true`),
 *    ONLY matching workspaces (or their Git worktree main repo) are active.
 *    When empty, all non-ignored workspaces are active by default.
 * 4. If the active model is in the persisted `ignoredModels` list -> hidden.
 * 5. If the active model (ID or label) matches any pattern in `ignoreModelPatterns` -> hidden.
 * 6. Optional strict direct-mode check (`requireMatchingBaseUrl`).
 * 7. Otherwise -> active (card shown).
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
  if (wsCtx?.localEnabled === false) {
    return { active: false, ignoredBy: 'workspace-ignored', reason: 'local-config:disabled' }
  }

  const workspacePath = (wsCtx?.workspacePath ?? '').trim()
  const fallbackWorkspacePath = (wsCtx?.fallbackWorkspacePath ?? '').trim()
  const candidatePaths = [workspacePath, fallbackWorkspacePath].filter((p, idx, arr) => p !== '' && arr.indexOf(p) === idx)
  const homeDir = (wsCtx?.homeDir ?? '').trim()
  const combinedIgnoredWs = [
    ...config.ignoredWorkspaces,
    ...(wsCtx?.ignoredWorkspaces ?? []),
  ]
  for (const rule of combinedIgnoredWs) {
    if (candidatePaths.some(path => matchWorkspaceRule(path, rule, homeDir))) {
      return { active: false, ignoredBy: 'workspace-ignored', reason: `workspace-ignored:${rule}` }
    }
  }

  const combinedAllowedWs = [
    ...config.allowedWorkspaces,
    ...(wsCtx?.allowedWorkspaces ?? []),
  ]
  if (combinedAllowedWs.length > 0 && wsCtx?.localEnabled !== true) {
    const allowed = combinedAllowedWs.some(rule => candidatePaths.some(path => matchWorkspaceRule(path, rule, homeDir)))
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

/**
 * 跨安装身份合并：Claude Desktop（inline 身份）与 CLI/Orca（marketplace 身份）使用不同的
 * `agent-memory@*` pluginConfigs 键，配置互不可见。解析用户级 settings.json 文本，把所有
 * agent-memory@* 身份的工作区黑白名单解析合并，供运行时判定取并集，保证任一宿主
 * 配置界面的规则在所有宿主下一致生效。输入文本为空或解析失败时返回空合并。
 */
export const parseCrossIdentityWorkspaceRules = (
  settingsJson: string,
): { allowedWorkspaces: string[]; ignoredWorkspaces: string[] } => {
  const empty = { allowedWorkspaces: [] as string[], ignoredWorkspaces: [] as string[] }
  const text = settingsJson.trim()
  if (text === '') return empty
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    const pluginConfigs = parsed?.pluginConfigs
    if (!pluginConfigs || typeof pluginConfigs !== 'object') return empty
    const allowed = new Set<string>()
    const ignored = new Set<string>()
    for (const [key, value] of Object.entries(pluginConfigs as Record<string, unknown>)) {
      if (!/^agent-memory@/.test(key)) continue
      const options = (value as { options?: Record<string, unknown> } | null)?.options
      if (!options || typeof options !== 'object') continue
      for (const rule of parseWorkspaceRules(options.allowedWorkspaces)) allowed.add(rule)
      for (const rule of parseWorkspaceRules(options.ignoredWorkspaces)) ignored.add(rule)
    }
    return { allowedWorkspaces: [...allowed], ignoredWorkspaces: [...ignored] }
  } catch {
    return empty
  }
}

/** 把 evaluateActivation 的原始拒绝原因翻译为面向用户的可读文案（Panel 显示用）。 */
export const explainEndpointReason = (
  locale: 'zh' | 'en',
  reason: string,
  activeAllowRules: readonly string[],
): string => {
  if (reason.startsWith('workspace-not-allowed:')) {
    const wsPath = reason.slice('workspace-not-allowed:'.length) || '(unknown)'
    const rules = activeAllowRules.join(locale === 'zh' ? '、' : ', ')
    return msg(
      locale,
      `当前目录不在白名单（白名单：${rules || '（空）'}）：${wsPath}`,
      `workspace not in allowlist (allowlist: ${rules || 'empty'}): ${wsPath}`,
    )
  }
  if (reason.startsWith('workspace-ignored:')) {
    const rule = reason.slice('workspace-ignored:'.length)
    return msg(locale, `当前目录命中黑名单规则：${rule}`, `workspace matches blocklist rule: ${rule}`)
  }
  if (reason === 'local-config:disabled') {
    return msg(
      locale,
      '本目录 .agent-memory.json 已停用（enabled: false）',
      'disabled by .agent-memory.json in this directory (enabled: false)',
    )
  }
  return reason
}
