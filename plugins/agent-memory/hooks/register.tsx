import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import type {
  AgentMemoryAgent,
  AgentMemoryBarPicker,
  AgentMemoryBindings,
  AgentMemoryBorrowedSource,
  AgentMemoryKnowledgeItem,
  AgentMemoryLayer,
  AgentMemoryPaneTab,
  AgentMemoryRuntimeToggles,
  AgentMemorySelection,
  AgentMemoryServerDefault,
  AgentMemoryTask,
  AgentMemoryTeam,
  AgentMemoryTimeRange,
} from '../types'
import {
  addSkillConversation,
  allocateChatMemory,
  allocateKnowledge,
  browseMemories,
  checkHealth,
  clearApiCaches,
  createApiContext,
  createTask,
  deleteMemoryItems,
  deleteUserSessionDefault,
  extractSkill,
  findFirstOwnedAgent,
  findOwnedAgent,
  findOwnedAgentByProject,
  forceArchiveSkillConversation,
  getAgentBindings,
  getAgentDetail,
  getAgentProfile,
  getBlockInfo,
  getIdentity,
  getUserSessionDefault,
  importMemories,
  isUsableExpert,
  listAgents,
  listAllKnowledgeResources,
  listMemoryGenerationLogs,
  listSkills,
  listTasksWithAgents,
  listTeams,
  listTeamSharedMemories,
  peekCachedAgentProfile,
  readL2Scene,
  setUserSessionDefault,
  syncCodeGraph,
  unbindChatMemory,
  unbindKnowledge,
  updateAgentMeta,
  updateMemory,
  updateTask,
} from './api'
import type { AgentMemoryApiContext, AgentProfileBundle, ConversationEntry } from './api'
import {
  importLocalSessionsToAgent,
  importLocalSkillsToAgent,
  scanLocalSkills,
  scanRecentLocalSessions,
} from './local-import'
import type { LocalSkillCandidate } from './local-import'
import {
  effectiveFlags,
  evaluateActivation,
  explainEndpointReason,
  isConfigured,
  kernelBaseOf,
  keyHintOf,
  normalizeConfig,
  normalizeModelId,
  normalizeWorkspaceRule,
  parseCrossIdentityWorkspaceRules,
  parseWorkspaceLocalConfig,
  resolveLocale,
  resolveWorktreeMainRepo,
} from './config'
import type { ActivationContext, AgentMemoryConfig, WorkspaceLocalConfig } from './config'
import { msg, truncate } from './i18n'
import {
  buildDynamicRecallContext,
  cleanAssistantWriteBackText,
  cleanWriteBackText,
  formatBoundFooterHintBlock,
  formatExpertProfileSection,
  trimSkillIndex,
} from './prompt'
import {
  clearSessionSelection,
  initialActivityState,
  initialAssetsState,
  initialCatalogState,
  initialHealthState,
  initialMemoryState,
  initialTogglesState,
  initialUiState,
  loadPersistedState,
  saveAllowedWorkspaces,
  saveIgnoredModels,
  saveIgnoredWorkspaces,
  saveRuntimeToggles,
  saveSessionSelection,
} from './state'
import { executeAssetTool, FULL_TOOL_NAMES, registerAssetTools } from './tools'
import type { ToolScope } from './tools'
import {
  BAR_LIST_WINDOW,
  filterAgents,
  filterTeams,
  renderAbovePromptBar,
  sessionModeLabel,
  supportsAbovePrompt,
} from './ui-bar'
import { renderAgentMemoryPane } from './ui-pane'

const uiAtom = atom({ plugin: 'agent-memory', key: 'ui' } as const, initialUiState, { shape: 'am-v9' })
const catalogAtom = atom({ plugin: 'agent-memory', key: 'catalog' } as const, initialCatalogState, { shape: 'am-v9' })
const healthAtom = atom({ plugin: 'agent-memory', key: 'health' } as const, initialHealthState, { shape: 'am-v9' })
const activityAtom = atom({ plugin: 'agent-memory', key: 'activity' } as const, initialActivityState, { shape: 'am-v9' })
const memoryAtom = atom({ plugin: 'agent-memory', key: 'memory' } as const, initialMemoryState, { shape: 'am-v9' })
const assetsAtom = atom({ plugin: 'agent-memory', key: 'assets' } as const, initialAssetsState, { shape: 'am-v9' })
const togglesAtom = atom({ plugin: 'agent-memory', key: 'toggles' } as const, initialTogglesState, { shape: 'am-v9' })

const PANE_ID = 'agent-memory'
const TOOL_ENTRY_LIMIT = 30
const TOOL_CONTENT_LIMIT = 2000
const SESSION_MESSAGE_LIMIT = 40

const IGNORED_ORIGINS = new Set(['task-notification', 'scheduled-trigger', 'peer'])
const OUR_TOOL_SET = new Set<string>(Object.values(FULL_TOOL_NAMES))
/** Hub 不可达时，自动触发的目录同步在此时间内不重复尝试，避免每轮提问都等待一次请求超时。 */
const SYNC_RETRY_COOLDOWN_MS = 30000
const DEBUG_LOG_CHAR_LIMIT = 256 * 1024

/**
 * Live authoritative runtime state for the active session.
 *
 * `$.state` uses per-dispatch snapshot isolation (a `get` after a `set` within the
 * same hook dispatch returns the pre-dispatch snapshot), so `rt` holds the live
 * mutable mirror for hook logic while every change is mirrored into `$.state` atoms
 * to drive reactive `ui.render` redraws.
 */
type Runtime = {
  config: AgentMemoryConfig
  configured: boolean
  api: AgentMemoryApiContext
  generation: number
  ended: boolean
  locale: 'zh' | 'en'
  currentSessionId: string
  homeDir: string
  workspaceKey: string
  /** session.start 基础初始化（configured/active/首轮判定）完成的信号；冷启动后立即发送的消息等待它，避免首轮确认与注入被静默错过。 */
  initReady: Promise<void> | null
  /** workspaceKey 仍指向 Desktop 备用工作区（spare-*）时为 true，等待 relocate 后自动纠正。 */
  workspaceKeyStale: boolean
  /** 正在进行的 spare 工作区恢复（含 refreshEndpointContext），并发 hook 共享等待，避免 prompt.submit 在激活重判定前提前读到 endpointActive=false。 */
  workspaceRecoverInFlight: Promise<boolean> | null
  projectName: string
  mainWorkspaceKey: string
  mainProjectName: string
  localConfig: WorkspaceLocalConfig | null
  botName: string
  askOnlyHost: boolean
  headlessHost: boolean
  recentSelections: AgentMemorySelection[]
  announcedSelectionKey: string
  lastSyncError: string
  lastSyncFailedAt: number
  allowedWorkspaces: string[]
  ignoredWorkspaces: string[]
  /** 仅来自 settings.json 跨身份合并的规则（小写），运行时增删清单时不写入持久化存储。 */
  settingsOnlyAllowed: string[]
  settingsOnlyIgnored: string[]
  knownWorkspaces: string[]
  firstTurnConfirmed: boolean
  firstTurnAsking: boolean
  firstTurnAborted: boolean
  sessionSkipped: boolean
  pendingPrompt: string
  pendingPromptAutoSend: boolean
  activeTeamId: string
  barPicker: AgentMemoryBarPicker
  barSearch: string
  barScrollOffset: number
  teams: AgentMemoryTeam[]
  agentsByTeam: Record<string, AgentMemoryAgent[]>
  tasksByTeam: Record<string, AgentMemoryTask[]>
  selection: AgentMemorySelection | null
  activeTask: AgentMemoryTask | null
  serverDefault: AgentMemoryServerDefault | null
  bindings: AgentMemoryBindings | null
  borrowedMemories: AgentMemoryBorrowedSource[]
  toggles: AgentMemoryRuntimeToggles
  currentModel: string
  currentBaseUrl: string
  modelLabels: Record<string, string>
  ignoredModels: string[]
  endpointActive: boolean
  endpointReason: string
  lastUserText: string
  lastInjectionKey: string
  composeObserved: boolean
  submittedTurns: number
  lastProfileActivityKey: string
  lastContextProfileKey: string
  turnTools: ConversationEntry[]
  sessionMessages: ConversationEntry[]
  localSkillsCache: LocalSkillCandidate[]
  learnQueue: Promise<void>
  syncInFlight: Promise<void> | null
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Strip verbose `agent-memory: $.http.fetch(http://...): ` prefix so error cards show the actual
 * failure reason (e.g. `No route to host`, `ECONNREFUSED`, `timed out`, `HTTP 401`) instead of
 * truncating right after the URL.
 */
function formatCompactSyncError(raw: string, maxLen = 140): string {
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  const stripped = trimmed
    .replace(/^agent-memory:\s*/i, '')
    .replace(/^\$\.http\.fetch\((https?:\/\/[^)]+)\):\s*/i, (_, url: string) => {
      try {
        const u = new URL(url)
        return `${u.host}: `
      } catch {
        return ''
      }
    })
  return truncate(stripped, maxLen)
}

function isMemoryProxyUrl(url: string) {
  return /\/claude-code\/|:\s*8096(\/|$)/i.test(url.trim())
}

function isEndpointActive(rt: Runtime): boolean {
  return rt.configured && rt.endpointActive
}

async function safeGetSessionModel($: EngineInterface): Promise<string> {
  try {
    const model = await $.session.model()
    return typeof model === 'string' ? model.trim() : ''
  } catch {
    return ''
  }
}

async function safeHasSessionHistory($: EngineInterface): Promise<boolean> {
  try {
    const messages = await $.session.messages()
    return Array.isArray(messages) && messages.length > 0
  } catch {
    return false
  }
}

async function safeGetWorkspacePath($: EngineInterface, fallbackCwd: string): Promise<string> {
  try {
    const root = await $.session.root()
    if (typeof root === 'string' && root.trim() !== '') {
      // Claude Desktop 3p 会话先在 ~/.claude/spares/spare-* 备用工作区启动，
      // relocate 到真实项目目录之前 session.root() 返回的是备用路径；
      // 用它做 allowlist 匹配会误拒所有真实项目目录，命中备用路径时改用 session.start 的 cwd。
      if (!isSpareWorkspace(root.trim())) return root.trim()
    }
  } catch {
    // fallback to session.start e.cwd
  }
  return fallbackCwd.trim()
}

/**
 * Claude Desktop 3p 在会话 relocate 之前，session.start 的 cwd 与 session.root() 都指向
 * 内部备用工作区（~/.claude/spares/spare-*）。检测到该形态时标记 workspaceKey 为"陈旧"，
 * 之后通过 $.session.cwd()（relocate 完成后返回真实项目目录）自动纠正。
 */
const SPARE_WS_RE = /(^|\/)\.claude\/spares\/spare-[^/]+$/
const isSpareWorkspace = (path: string) => SPARE_WS_RE.test(path)

async function refreshWorkspaceIfStale($: EngineInterface, rt: Runtime): Promise<boolean> {
  if (!rt.workspaceKeyStale) return false
  try {
    const cwdNow = (await $.session.cwd()).trim()
    if (cwdNow === '' || isSpareWorkspace(cwdNow)) return false
    const info = normalizeWorkspacePath(cwdNow)
    if (info.key === '') return false
    const changed = normalizeWorkspaceRule(info.key) !== normalizeWorkspaceRule(rt.workspaceKey)
    if (changed) {
      rt.workspaceKey = info.key
      rt.projectName = info.name
      const ctx = await loadWorkspaceContext($, info.key)
      rt.mainWorkspaceKey = ctx.mainWorkspaceKey
      rt.mainProjectName = ctx.mainProjectName
      rt.localConfig = ctx.localConfig
      rt.botName = ctx.botName
    }
    await update($, uiAtom, prev => ({ ...prev, currentWorkspace: info.key })).catch(() => {})
    if (changed) {
      await amDebugLog($, 'workspace-recovered', { from: 'spare', to: info.key })
    }
    return true
  } catch {
    return false
  }
}

async function runStaleWorkspaceRecovery($: EngineInterface, rt: Runtime): Promise<boolean> {
  if (!rt.workspaceKeyStale) return false
  const recovered = await refreshWorkspaceIfStale($, rt)
  if (!recovered) return false
  await refreshEndpointContext($, rt, { syncIfActivated: true })
  rt.workspaceKeyStale = false
  safeInvalidateUi($)
  return true
}

/**
 * Desktop 备用工作区纠正：共享单飞 promise，确保并发到达的 session.attach / ui.render /
 * prompt.submit / prompt.compose 都等待 workspace 恢复与 refreshEndpointContext 完成后再判定激活状态。
 */
async function recoverStaleWorkspace($: EngineInterface, rt: Runtime): Promise<boolean> {
  if (rt.workspaceRecoverInFlight) return rt.workspaceRecoverInFlight
  if (!rt.workspaceKeyStale) return false
  const run = runStaleWorkspaceRecovery($, rt)
  const tracked: Promise<boolean> = run.finally(() => {
    if (rt.workspaceRecoverInFlight === tracked) rt.workspaceRecoverInFlight = null
  })
  rt.workspaceRecoverInFlight = tracked
  return tracked
}

/**
 * 冷启动竞态保护：会话刚启动时用户消息可能先于 session.start 初始化到达
 * （实测 Desktop 冷启动 2 秒内发送的首条消息会因此被静默跳过首轮确认与注入）。
 * 等待基础状态就绪后再处理；初始化异常未完成时最多等待 timeoutMs 兜底放行。
 */
async function waitForInitReady(rt: Runtime, timeoutMs = 8000): Promise<void> {
  if (!rt.initReady) return
  await Promise.race([
    rt.initReady,
    new Promise<void>(resolve => setTimeout(resolve, timeoutMs)),
  ])
}

// ── 飞行记录仪：把激活判定与渲染事件的关键状态落盘到 ~/.agent-memory-debug.log ──
let debugLogHome = ''
let debugLastRenderState = ''
let debugLogQueue: Promise<void> = Promise.resolve()
const amDebugLogPath = () => `${debugLogHome.replace(/\/+$/, '')}/.agent-memory-debug.log`
export const amDebugLog = async ($: EngineInterface, event: string, data: Record<string, unknown>): Promise<void> => {
  if (debugLogHome === '') return
  if (event === 'render:AbovePrompt') {
    const state = JSON.stringify(data)
    if (state === debugLastRenderState) return
    debugLastRenderState = state
  }
  const prevTurn = debugLogQueue
  let release!: () => void
  debugLogQueue = new Promise<void>(resolve => { release = resolve })
  await prevTurn
  try {
    const path = amDebugLogPath()
    let prev = ''
    try {
      if (await $.fs.exists(path)) prev = await $.fs.read(path)
    } catch {
      prev = ''
    }
    const line = `${new Date().toISOString()} ${JSON.stringify({ event, ...data })}\n`
    if (prev.length > DEBUG_LOG_CHAR_LIMIT) {
      const tail = prev.slice(-DEBUG_LOG_CHAR_LIMIT)
      prev = tail.slice(tail.indexOf('\n') + 1)
    }
    await $.fs.write(path, `${prev}${line}`)
  } catch {
    // 诊断失败不影响主流程
  } finally {
    release()
  }
}

function normalizeWorkspacePath(rawPath: string): { key: string; name: string } {
  const clean = rawPath.trim().replace(/[\\/]+$/, '')
  if (clean === '' || clean === '/' || /^[a-zA-Z]:$/.test(clean)) return { key: '', name: '' }
  const parts = clean.split(/[\\/]/).filter(Boolean)
  const name = parts[parts.length - 1] ?? ''
  return { key: clean, name }
}

async function safeFillPrompt($: EngineInterface, text: string): Promise<void> {
  try {
    await $.prompt.fill({ text, mode: 'replace' })
  } catch {
    // ignore if surface/test harness does not support prompt.fill
  }
}

async function safeSubmitPrompt($: EngineInterface, text: string): Promise<boolean> {
  const clean = text.trim()
  if (clean === '') return false
  try {
    const res = await $.prompt.submit({ text: clean, asUser: true })
    return !(res && typeof res === 'object' && 'drop' in res && Boolean(res.drop))
  } catch {
    return false
  }
}

function canAutoResendPrompt(text: string, hasAttachments: boolean): boolean {
  // Only binary attachments (images/audio/documents) cannot be re-sent via $.prompt.submit.
  // @file/@folder mentions are preserved as paths in text and can be auto-submitted directly.
  if (hasAttachments) return false
  return text.trim() !== ''
}

async function safeReadModelLabels($: EngineInterface): Promise<Record<string, string>> {
  const labels: Record<string, string> = {}
  try {
    const picker = await $.settings.read({ key: 'modelPicker' })
    const options = picker && typeof picker === 'object' ? (picker as { options?: unknown }).options : undefined
    if (Array.isArray(options)) {
      for (const entry of options) {
        if (!entry || typeof entry !== 'object') continue
        const rec = entry as { model?: unknown; label?: unknown }
        if (typeof rec.model === 'string' && typeof rec.label === 'string') {
          const id = rec.model.trim().toLowerCase()
          const baseId = id.replace(/\[[^\]]+\]$/, '')
          labels[id] = rec.label.trim()
          if (baseId !== '') labels[baseId] = rec.label.trim()
        }
      }
    }
  } catch {
    // settings.read may be unavailable or restricted in some hosts
  }
  return labels
}

function lookupModelLabel(labels: Record<string, string>, modelId: string): string {
  const clean = modelId.trim().toLowerCase()
  if (clean === '') return ''
  return labels[clean] ?? labels[clean.replace(/\[[^\]]+\]$/, '')] ?? ''
}

function safeInvalidateUi($: EngineInterface) {
  try {
    $.ui.invalidate('ui.render')
  } catch {
    // ignore if surface/test harness does not support invalidate
  }
}

function safeInvalidatePromptContext($: EngineInterface) {
  try {
    $.ui.invalidate('prompt.context')
  } catch {
    // ignore if surface/test harness does not support invalidate
  }
}

function activationCtx(rt: Runtime): ActivationContext {
  return {
    workspacePath: rt.workspaceKey,
    fallbackWorkspacePath: rt.mainWorkspaceKey,
    homeDir: rt.homeDir,
    allowedWorkspaces: rt.allowedWorkspaces,
    ignoredWorkspaces: rt.ignoredWorkspaces,
    localEnabled: rt.localConfig?.enabled,
  }
}

async function safeReadTextFile($: EngineInterface, filePath: string): Promise<string> {
  if (filePath === '') return ''
  try {
    if (!(await $.fs.exists(filePath))) return ''
    const content = await $.fs.read(filePath)
    return typeof content === 'string' ? content : ''
  } catch {
    return ''
  }
}

async function loadWorkspaceContext($: EngineInterface, workspaceKey: string): Promise<{
  mainWorkspaceKey: string
  mainProjectName: string
  localConfig: WorkspaceLocalConfig | null
  isOrcaBot: boolean
  botName: string
}> {
  if (workspaceKey === '') {
    return { mainWorkspaceKey: '', mainProjectName: '', localConfig: null, isOrcaBot: false, botName: '' }
  }
  const cleanWs = normalizeWorkspaceRule(workspaceKey)
  const [dotGitText, localJsonText, botJsonText] = await Promise.all([
    safeReadTextFile($, `${cleanWs}/.git`),
    safeReadTextFile($, `${cleanWs}/.agent-memory.json`),
    safeReadTextFile($, `${cleanWs}/bot.json`),
  ])
  const mainRepoPath = dotGitText !== '' ? resolveWorktreeMainRepo(cleanWs, dotGitText) : ''
  const mainInfo = mainRepoPath !== '' ? normalizeWorkspacePath(mainRepoPath) : { key: '', name: '' }
  let localConfig = parseWorkspaceLocalConfig(localJsonText)
  if (!localConfig && mainInfo.key !== '') {
    const mainLocalText = await safeReadTextFile($, `${mainInfo.key}/.agent-memory.json`)
    localConfig = parseWorkspaceLocalConfig(mainLocalText)
  }
  let botName = ''
  let isOrcaBot = /\/\.orca\/bots\//i.test(cleanWs)
  if (botJsonText !== '') {
    isOrcaBot = true
    try {
      const parsed = JSON.parse(botJsonText) as { name?: unknown }
      if (typeof parsed?.name === 'string' && parsed.name.trim() !== '') {
        botName = parsed.name.trim()
      }
    } catch {
      // ignore malformed bot.json
    }
  }
  return {
    mainWorkspaceKey: mainInfo.key,
    mainProjectName: mainInfo.name,
    localConfig,
    isOrcaBot,
    botName,
  }
}

async function resolveLocalPinnedExpert(
  $: EngineInterface,
  rt: Runtime,
  teams: readonly AgentMemoryTeam[],
  force: boolean,
): Promise<AgentMemorySelection | null> {
  const cfg = rt.localConfig
  if (!cfg || (!cfg.agentId && !cfg.expert)) return null

  const teamFilter = (cfg.teamId || cfg.team || '').trim().toLowerCase()
  const candidateTeams = teamFilter !== ''
    ? teams.filter(t => t.teamId.toLowerCase() === teamFilter || t.name.toLowerCase() === teamFilter || t.name.toLowerCase().includes(teamFilter))
    : teams
  const searchTeams = candidateTeams.length > 0 ? candidateTeams : teams

  const targetId = (cfg.agentId ?? '').trim()
  const targetName = (cfg.expert ?? '').trim()
  const targetLower = targetName.toLowerCase()

  let partialMatch: AgentMemorySelection | null = null
  for (const team of searchTeams) {
    const agents = await listAgents($, rt.api, team.teamId, force)
    const owned = agents.filter(a => isUsableExpert(a, rt.config.loadTeamSharedExperts))
    if (targetId !== '') {
      const byId = owned.find(a => a.agentId === targetId)
      if (byId) {
        return { teamId: team.teamId, teamName: team.name, agentId: byId.agentId, agentName: byId.name }
      }
    }
    if (targetName !== '') {
      const exact = owned.find(a => a.agentId === targetName || a.name.toLowerCase() === targetLower)
      if (exact) {
        return { teamId: team.teamId, teamName: team.name, agentId: exact.agentId, agentName: exact.name }
      }
      if (!partialMatch) {
        const fuzzy = owned.find(a =>
          a.name.toLowerCase().includes(targetLower) ||
          a.description.toLowerCase().includes(targetLower),
        )
        if (fuzzy) {
          partialMatch = { teamId: team.teamId, teamName: team.name, agentId: fuzzy.agentId, agentName: fuzzy.name }
        }
      }
    }
  }
  return partialMatch
}

function parentDirOf(rawPath: string): string {
  const clean = normalizeWorkspaceRule(rawPath)
  if (clean === '' || clean === '/') return ''
  const idx = clean.lastIndexOf('/')
  if (idx <= 0) return ''
  return clean.slice(0, idx)
}

async function discoverCandidateWorkspaces(
  $: EngineInterface,
  rt: Runtime,
  persistedKnown: readonly string[],
): Promise<string[]> {
  const seen = new Set<string>()
  const out: string[] = []
  const push = (p: string) => {
    const clean = normalizeWorkspaceRule(p)
    if (clean === '' || clean === '/') return
    const key = clean.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(clean)
  }

  if (rt.workspaceKey) {
    push(rt.workspaceKey)
    const parent = parentDirOf(rt.workspaceKey)
    const homeNorm = normalizeWorkspaceRule(rt.homeDir)
    if (parent !== '' && parent.toLowerCase() !== homeNorm.toLowerCase() && parent !== '/Users' && parent !== '/home') {
      push(parent)
      try {
        const entries = await $.fs.list(parent)
        const dirs = entries
          .filter(entry => entry.kind === 'dir' && !entry.name.startsWith('.') && entry.name !== 'node_modules')
          .slice(0, 12)
        for (const dir of dirs) {
          push(`${parent}/${dir.name}`)
        }
      } catch {
        // ignore unreadable parent directory or test harness without fs.list
      }
    }
  }

  for (const ws of persistedKnown) push(ws)
  return out.slice(0, 20)
}

async function refreshEndpointContext(
  $: EngineInterface,
  rt: Runtime,
  options?: { explicitModel?: string; reloadLabels?: boolean; syncIfActivated?: boolean },
): Promise<boolean> {
  const gen = rt.generation
  const [baseUrlRaw, fetchedModel, labels] = await Promise.all([
    $.env.get('ANTHROPIC_BASE_URL'),
    options?.explicitModel !== undefined ? Promise.resolve(options.explicitModel) : safeGetSessionModel($),
    options?.reloadLabels ? safeReadModelLabels($) : Promise.resolve(rt.modelLabels),
  ])
  if (gen !== rt.generation || rt.ended) return rt.endpointActive

  const baseUrl = (baseUrlRaw ?? '').trim()
  const model = fetchedModel.trim()
  rt.modelLabels = labels
  rt.currentBaseUrl = baseUrl
  rt.currentModel = model

  const modelLabel = lookupModelLabel(labels, model)
  const verdict = evaluateActivation(
    rt.config,
    rt.toggles,
    baseUrl,
    model,
    modelLabel,
    rt.ignoredModels,
    activationCtx(rt),
  )
  const wasActive = rt.endpointActive
  rt.endpointActive = verdict.active
  rt.endpointReason = verdict.reason

  const proxyWarning = baseUrl !== '' && isMemoryProxyUrl(baseUrl)
    ? msg(
      rt.locale,
      '检测到 ANTHROPIC_BASE_URL 指向 MemoryProxy，可能与插件重复注入记忆；建议移除 Proxy 或关闭本插件记忆注入。',
      'ANTHROPIC_BASE_URL appears to point at MemoryProxy; remove Proxy or disable plugin memory injection to avoid duplicates.',
    )
    : ''

  await update($, uiAtom, prev => ({
    ...prev,
    currentModel: model,
    currentBaseUrl: baseUrl,
    currentWorkspace: rt.workspaceKey,
    ignoredModels: rt.ignoredModels,
    allowedWorkspaces: rt.allowedWorkspaces,
    ignoredWorkspaces: rt.ignoredWorkspaces,
    knownWorkspaces: rt.knownWorkspaces,
    endpointActive: verdict.active,
    endpointReason: verdict.reason,
    proxyWarning,
    ...(!verdict.active ? { barPicker: 'none' as const, barSearch: '' } : {}),
  }))
  if (!verdict.active) {
    rt.barPicker = 'none'
    rt.barSearch = ''
  }

  safeInvalidateUi($)

  if (options?.syncIfActivated !== false && rt.configured && isEndpointActive(rt) && (!wasActive || rt.teams.length === 0)) {
    void syncCatalog($, rt, false)
  }
  return verdict.active
}

async function getSessionId($: EngineInterface, rt: Runtime) {
  if (rt.currentSessionId !== '') return rt.currentSessionId
  rt.currentSessionId = await $.session.id()
  return rt.currentSessionId
}

async function refreshBindings($: EngineInterface, rt: Runtime, selection: AgentMemorySelection | null, gen: number) {
  try {
    if (!selection || !rt.configured) {
      if (gen === rt.generation && !rt.ended) {
        rt.bindings = null
        await update($, catalogAtom, prev => ({ ...prev, bindings: null }))
      }
      return
    }
    const bindings = await getAgentBindings($, rt.api, selection.agentId)
    if (gen !== rt.generation || rt.ended) return
    rt.bindings = bindings
    await update($, catalogAtom, prev => ({ ...prev, bindings }))
  } catch {
    // Best-effort background refresh; never leak rejections after session unload.
  }
}

async function loadAgentsForTeam($: EngineInterface, rt: Runtime, teamId: string, force = false, gen = rt.generation) {
  if (!rt.configured || teamId === '') return []
  const agents = await listAgents($, rt.api, teamId, force)
  if (gen !== rt.generation || rt.ended) return agents
  rt.agentsByTeam = { ...rt.agentsByTeam, [teamId]: agents }
  await update($, catalogAtom, prev => ({
    ...prev,
    agentsByTeam: { ...prev.agentsByTeam, [teamId]: agents },
  }))
  return agents
}

async function recordActionActivity(
  $: EngineInterface,
  label: string,
  ok: boolean,
  detail?: string,
) {
  try {
    const now = await $.clock.now()
    await update($, activityAtom, prev => ({
      ...prev,
      action: { at: now, label, ok, ...(detail ? { detail } : {}) },
    }))
  } catch {
    // ignore unload
  }
}

async function loadTasksForTeam($: EngineInterface, rt: Runtime, teamId: string, force = false): Promise<AgentMemoryTask[]> {
  if (teamId === '' || rt.ended) return []
  const gen = rt.generation
  try {
    const tasks = await listTasksWithAgents($, rt.api, teamId, force)
    if (gen !== rt.generation || rt.ended) return tasks
    rt.tasksByTeam[teamId] = tasks
    let activeTask = rt.activeTask && rt.activeTask.teamId === teamId
      ? (tasks.find(t => t.taskId === rt.activeTask?.taskId) ?? rt.activeTask)
      : (rt.activeTask?.teamId === teamId ? rt.activeTask : null)
    if (!activeTask && rt.serverDefault && rt.serverDefault.teamId === teamId && rt.serverDefault.taskId !== '' && rt.serverDefault.taskId !== 'default') {
      activeTask = tasks.find(t => t.taskId === rt.serverDefault?.taskId) ?? null
    }
    rt.activeTask = activeTask
    await update($, catalogAtom, prev => ({
      ...prev,
      tasksByTeam: { ...prev.tasksByTeam, [teamId]: tasks },
      activeTask,
    }))
    return tasks
  } catch {
    return rt.tasksByTeam[teamId] ?? []
  }
}

async function refreshBorrowedMemories(
  $: EngineInterface,
  rt: Runtime,
  selection: AgentMemorySelection | null,
  gen: number,
) {
  if (gen !== rt.generation || rt.ended) return
  if (!selection) {
    rt.borrowedMemories = []
    await update($, catalogAtom, prev => ({ ...prev, borrowedMemories: [] })).catch(() => {})
    return
  }
  try {
    const info = await getBlockInfo($, rt.api, selection.teamId, selection.agentId)
    if (gen !== rt.generation || rt.ended || rt.selection?.agentId !== selection.agentId) return
    rt.borrowedMemories = info.borrowed
    await update($, catalogAtom, prev => ({ ...prev, borrowedMemories: info.borrowed }))
  } catch {
    // ignore background fetch failure or unload
  }
}

async function applySelection(
  $: EngineInterface,
  rt: Runtime,
  selection: AgentMemorySelection,
  options?: { persist?: boolean; updateLastLocal?: boolean },
) {
  const gen = rt.generation
  const sessionId = await getSessionId($, rt)
  const now = await $.clock.now()
  const persist = options?.persist !== false
  const stamped = persist
    ? await saveSessionSelection($, sessionId, selection, now, {
      updateLastLocal: options?.updateLastLocal,
      workspaceKey: rt.workspaceKey,
    })
    : selection
  if (gen !== rt.generation || rt.ended) return stamped
  const teamChanged = rt.selection?.teamId !== stamped.teamId
  rt.selection = stamped
  rt.bindings = null
  rt.borrowedMemories = []
  if (teamChanged) rt.activeTask = null
  rt.activeTeamId = stamped.teamId
  rt.firstTurnConfirmed = true
  rt.firstTurnAsking = false
  rt.firstTurnAborted = false
  rt.sessionSkipped = false
  rt.barPicker = 'none'
  rt.barSearch = ''
  rt.barScrollOffset = 0
  rt.lastInjectionKey = ''
  rt.lastProfileActivityKey = ''
  rt.lastContextProfileKey = ''
  await update($, catalogAtom, prev => ({
    ...prev,
    selection: stamped,
    bindings: null,
    borrowedMemories: [],
    ...(teamChanged ? { activeTask: null } : {}),
  }))
  await update($, uiAtom, prev => ({
    ...prev,
    activeTeamId: stamped.teamId,
    barPicker: 'none' as const,
    barSearch: '',
    barScrollOffset: 0,
    editingPrompt: false,
    firstTurnAsking: false,
    firstTurnAborted: false,
    sessionSkipped: false,
    error: '',
  }))
  safeInvalidateUi($)
  await update($, memoryAtom, () => initialMemoryState)
  safeInvalidatePromptContext($)
  void refreshBindings($, rt, stamped, gen)
  void refreshBorrowedMemories($, rt, stamped, gen)
  void loadTasksForTeam($, rt, stamped.teamId, false)
  void warmExpertProfile($, rt, stamped, gen)
  return stamped
}

async function recordProfileActivity(
  $: EngineInterface,
  rt: Runtime,
  selection: AgentMemorySelection,
  profile: AgentProfileBundle,
  via: 'system' | 'context',
) {
  const skillsCount = profile.skillListing ? trimSkillIndex(profile.skillListing).ids.length : 0
  const knowledgeCount = profile.knowledgeItems.length
  const borrowedCount = profile.borrowedProfiles.length
  const taskTitle = rt.activeTask?.title ?? ''
  const key = `${selection.teamId}:${selection.agentId}:${via}:${profile.detail.prompt.length}:${profile.l3Content.length}:${profile.l2Scenes.length}:${skillsCount}:${knowledgeCount}:${borrowedCount}:${taskTitle}`
  if (rt.lastProfileActivityKey === key) return
  rt.lastProfileActivityKey = key
  try {
    const now = await $.clock.now()
    await update($, activityAtom, prev => ({
      ...prev,
      profile: {
        at: now,
        agentId: selection.agentId,
        agentName: profile.detail.name || selection.agentName,
        hasPrompt: profile.detail.prompt.trim() !== '',
        promptChars: profile.detail.prompt.trim().length,
        l3Chars: profile.l3Content.length,
        l2Count: profile.l2Scenes.length,
        skillsCount,
        knowledgeCount,
        borrowedCount,
        ...(taskTitle !== '' ? { taskTitle } : {}),
        via,
        ms: profile.ms,
        ...(profile.error ? { error: profile.error } : {}),
      },
    }))
  } catch {
    // Environment unloaded.
  }
}

async function warmExpertProfile(
  $: EngineInterface,
  rt: Runtime,
  selection: AgentMemorySelection | null,
  gen: number,
) {
  if (!selection || !rt.configured || !isEndpointActive(rt)) return
  const flags = effectiveFlags(rt.config, rt.toggles, rt.localConfig)
  if (!flags.injectMemory) return
  try {
    await getAgentProfile($, rt.api, selection, {
      includeKnowledge: flags.knowledgeIndex,
      includeBorrowed: flags.includeBorrowedMemories,
    })
    if (gen !== rt.generation || rt.ended || rt.selection?.agentId !== selection.agentId) return
  } catch {
    // Non-fatal background warm-up.
  }
}

async function resolveLocalCandidate(
  $: EngineInterface,
  rt: Runtime,
  candidate: AgentMemorySelection | null,
  teams: readonly AgentMemoryTeam[],
  force: boolean,
): Promise<AgentMemorySelection | null> {
  if (!candidate) return null
  const team = teams.find(item => item.teamId === candidate.teamId)
  if (!team) return null
  const agents = await listAgents($, rt.api, candidate.teamId, force)
  const match = agents.find(agent => agent.agentId === candidate.agentId && isUsableExpert(agent, rt.config.loadTeamSharedExperts))
  if (!match) return null
  return {
    teamId: team.teamId,
    teamName: team.name,
    agentId: match.agentId,
    agentName: match.name,
  }
}

function serverDefaultToSelection(serverDefault: AgentMemoryServerDefault | null): AgentMemorySelection | null {
  if (!serverDefault) return null
  return {
    teamId: serverDefault.teamId,
    teamName: serverDefault.teamName,
    agentId: serverDefault.agentId,
    agentName: serverDefault.agentName,
  }
}

async function syncCatalog($: EngineInterface, rt: Runtime, force = false): Promise<void> {
  if (!rt.configured || rt.ended) return
  if (rt.syncInFlight && !force) return rt.syncInFlight
  const gen = rt.generation
  const run = (async () => {
    try {
      await update($, uiAtom, prev => ({ ...prev, loading: true, error: '' }))
      if (force) clearApiCaches(rt.api)
      const sessionId = await getSessionId($, rt)
      const [me, persisted] = await Promise.all([
        getIdentity($, rt.api, force),
        loadPersistedState($, sessionId, rt.workspaceKey, rt.mainWorkspaceKey),
      ])
      if (gen !== rt.generation || rt.ended) return
      const teams = await listTeams($, rt.api, force)
      if (gen !== rt.generation || rt.ended) return
      const serverDefault = await getUserSessionDefault($, rt.api, teams, force)
      if (gen !== rt.generation || rt.ended) return

      rt.serverDefault = serverDefault
      const flags = effectiveFlags(rt.config, rt.toggles, rt.localConfig)
      let selection = rt.selection ?? persisted.sessionSelection

      if (!selection && !persisted.isCleared) {
        let pickedAutomatically = false
        // 0. Explicit workspace/bot `.agent-memory.json` pinned expert.
        selection = await resolveLocalPinnedExpert($, rt, teams, force)
        // 1. Project-directory binding & auto-matching (remembers per-repo pick, or matches repo / worktree / bot name).
        if (!selection && flags.projectAutoMatch) {
          selection = await resolveLocalCandidate($, rt, persisted.workspaceSelection, teams, force)
          if (!selection && rt.projectName !== '') {
            selection = await findOwnedAgentByProject($, rt.api, teams, rt.projectName, force)
          }
          if (!selection && rt.mainProjectName !== '' && rt.mainProjectName !== rt.projectName) {
            selection = await findOwnedAgentByProject($, rt.api, teams, rt.mainProjectName, force)
          }
          if (!selection && rt.botName !== '' && rt.botName !== rt.projectName) {
            selection = await findOwnedAgentByProject($, rt.api, teams, rt.botName, force)
          }
        }
        // 2. Fallback to server default / global local history according to useServerDefault toggle.
        if (!selection) {
          if (flags.useServerDefault) {
            selection = serverDefaultToSelection(serverDefault)
            if (!selection && rt.config.defaultAgentId !== '') {
              selection = await findOwnedAgent($, rt.api, rt.config.defaultAgentId)
            }
            if (!selection) {
              selection = await resolveLocalCandidate($, rt, persisted.lastSelection, teams, force)
            }
            if (!selection && rt.config.autoSelectExpert) {
              selection = await findFirstOwnedAgent($, rt.api)
            }
          } else {
            selection = await resolveLocalCandidate($, rt, persisted.lastSelection, teams, force)
            if (!selection) {
              selection = serverDefaultToSelection(serverDefault)
            }
            if (!selection && rt.config.defaultAgentId !== '') {
              selection = await findOwnedAgent($, rt.api, rt.config.defaultAgentId)
            }
            if (!selection && rt.config.autoSelectExpert) {
              selection = await findFirstOwnedAgent($, rt.api)
            }
          }
        }
        pickedAutomatically = selection !== null
        if (selection && pickedAutomatically && (!flags.pickOnFirstTurn || rt.firstTurnConfirmed) && gen === rt.generation && !rt.ended) {
          const now = await $.clock.now()
          // Persist for this session only; keep `last-selection-v1` & `workspace-selections-v1` for explicit user choices.
          selection = await saveSessionSelection($, sessionId, selection, now, { updateLastLocal: false })
        }
      }

      if (gen !== rt.generation || rt.ended) return

      const preferredTeamId =
        (rt.activeTeamId && teams.some(team => team.teamId === rt.activeTeamId) ? rt.activeTeamId : '') ||
        (selection && teams.some(team => team.teamId === selection.teamId) ? selection.teamId : '') ||
        teams[0]?.teamId ||
        ''

      const agentsByTeam: Record<string, AgentMemoryAgent[]> = { ...rt.agentsByTeam }
      if (preferredTeamId !== '') {
        agentsByTeam[preferredTeamId] = await listAgents($, rt.api, preferredTeamId, force)
      }
      if (selection && selection.teamId !== preferredTeamId && teams.some(team => team.teamId === selection.teamId)) {
        agentsByTeam[selection.teamId] = await listAgents($, rt.api, selection.teamId, force)
      }
      if (gen !== rt.generation || rt.ended) return

      rt.teams = teams
      rt.agentsByTeam = agentsByTeam
      rt.selection = selection
      rt.activeTeamId = preferredTeamId
      rt.recentSelections = persisted.recentSelections
      rt.lastSyncError = ''
      rt.lastSyncFailedAt = 0

      await update($, catalogAtom, prev => ({
        ...prev,
        identity: me,
        teams,
        agentsByTeam,
        selection,
        serverDefault,
      }))
      await update($, uiAtom, prev => ({
        ...prev,
        activeTeamId: preferredTeamId,
        loading: false,
        error: '',
      }))
      void refreshBindings($, rt, selection, gen)
      void refreshBorrowedMemories($, rt, selection, gen)
      if (preferredTeamId !== '') void loadTasksForTeam($, rt, preferredTeamId, force)
      void warmExpertProfile($, rt, selection, gen)
    } catch (error) {
      if (gen !== rt.generation || rt.ended) return
      const errMsg = errorMessage(error)
      rt.lastSyncError = errMsg
      rt.lastSyncFailedAt = await $.clock.now().catch(() => 0)
      try {
        $.ui.log(`agent-memory syncCatalog failed: ${errMsg}`, { to: 'debug' })
      } catch {
        // ignore if debug logging unavailable
      }
      try {
        await update($, uiAtom, prev => ({
          ...prev,
          loading: false,
          error: errMsg,
        }))
      } catch {
        // Environment unloaded before error state could be written.
      }
    }
  })()
  const tracked: Promise<void> = run.finally(() => {
    if (rt.syncInFlight === tracked) rt.syncInFlight = null
  })
  rt.syncInFlight = tracked
  return tracked
}

async function ensureSelection(
  $: EngineInterface,
  rt: Runtime,
  options?: { respectCooldown?: boolean },
): Promise<AgentMemorySelection | null> {
  if (rt.sessionSkipped) return null
  if (rt.selection) return rt.selection
  if (!rt.configured) return null
  if (options?.respectCooldown && !rt.syncInFlight && rt.lastSyncFailedAt > 0) {
    if (await $.clock.now() - rt.lastSyncFailedAt < SYNC_RETRY_COOLDOWN_MS) return null
  }
  await syncCatalog($, rt, false)
  return rt.sessionSkipped ? null : rt.selection
}

async function resolveToolScope($: EngineInterface, rt: Runtime): Promise<ToolScope> {
  const selection = await ensureSelection($, rt)
  if (selection) return selection
  if (rt.lastSyncError !== '') throw new Error(rt.lastSyncError)
  const teams = await listTeams($, rt.api)
  const first = teams[0]
  if (!first) throw new Error('当前 userKey 下没有可见团队')
  return { teamId: first.teamId, teamName: first.name, agentId: '', agentName: '' }
}

async function loadMemoryLayer(
  $: EngineInterface,
  rt: Runtime,
  layer: AgentMemoryLayer,
  query: string,
  offset = 0,
  overrides?: { timeRange?: AgentMemoryTimeRange; sourceBlockId?: string; sourceName?: string },
) {
  const selection = rt.selection
  if (!selection) {
    try {
      await update($, memoryAtom, prev => ({ ...prev, layer, query, items: [], loading: false, error: '' }))
    } catch {
      // ignore unload
    }
    return
  }
  const gen = rt.generation
  try {
    const prevState = await read($, memoryAtom)
    const timeRange = overrides?.timeRange ?? prevState.timeRange
    const sourceBlockId = overrides?.sourceBlockId !== undefined ? overrides.sourceBlockId : prevState.sourceBlockId
    const sourceName = overrides?.sourceName !== undefined ? overrides.sourceName : prevState.sourceName
    await update($, memoryAtom, prev => ({
      ...prev,
      layer,
      query,
      timeRange,
      sourceBlockId,
      sourceName,
      confirmDeleteId: '',
      editingItemId: '',
      editDraft: '',
      loading: true,
      error: '',
    }))
    const [result, genLogs] = await Promise.all([
      browseMemories($, rt.api, selection, layer, query, offset, 20, {
        timeRange,
        ...(sourceBlockId !== '' ? { blockIdOverride: sourceBlockId } : {}),
      }),
      offset === 0 ? listMemoryGenerationLogs($, rt.api, { limit: 8 }) : Promise.resolve(prevState.generationLogs),
    ])
    if (gen !== rt.generation || rt.ended) return
    rt.borrowedMemories = result.borrowed
    await update($, catalogAtom, prev => ({ ...prev, borrowedMemories: result.borrowed }))
    await update($, memoryAtom, prev => ({
      ...prev,
      layer,
      query,
      timeRange,
      sourceBlockId,
      sourceName,
      offset,
      items: offset === 0 ? result.items : [...prev.items, ...result.items],
      counts: result.counts ?? prev.counts,
      total: result.total,
      expandedIds: offset === 0 ? [] : prev.expandedIds,
      confirmDeleteId: '',
      editingItemId: '',
      editDraft: '',
      generationLogs: genLogs,
      loading: false,
      error: '',
    }))
  } catch (error) {
    if (gen !== rt.generation || rt.ended) return
    try {
      await update($, memoryAtom, prev => ({
        ...prev,
        layer,
        query,
        items: offset === 0 ? [] : prev.items,
        loading: false,
        error: errorMessage(error),
      }))
    } catch {
      // ignore unload
    }
  }
}

async function runHealthCheck($: EngineInterface, rt: Runtime) {
  const gen = rt.generation
  try {
    await update($, healthAtom, prev => {
      const { error: _ignored, ...rest } = prev
      return { ...rest, state: 'busy' as const }
    })
  } catch {
    // ignore unload
  }
  const result = await checkHealth($, rt.api)
  if (gen !== rt.generation || rt.ended) return result
  try {
    await update($, healthAtom, () => result)
  } catch {
    // ignore unload
  }
  return result
}

async function selectTeamAction(
  $: EngineInterface,
  rt: Runtime,
  teamId: string,
  nextBarPicker?: AgentMemoryBarPicker,
) {
  rt.activeTeamId = teamId
  if (nextBarPicker !== undefined) {
    rt.barPicker = nextBarPicker
    rt.barSearch = ''
    rt.barScrollOffset = 0
  }
  await update($, uiAtom, prev => ({
    ...prev,
    activeTeamId: teamId,
    ...(nextBarPicker !== undefined ? { barPicker: nextBarPicker, barSearch: '', barScrollOffset: 0 } : {}),
    error: '',
  }))
  try {
    await loadAgentsForTeam($, rt, teamId, false)
  } catch (error) {
    if (rt.ended) return
    await update($, uiAtom, prev => ({ ...prev, error: errorMessage(error) }))
  }
}

async function toggleBarPickerAction(
  $: EngineInterface,
  rt: Runtime,
  picker: Exclude<AgentMemoryBarPicker, 'none' | 'confirm'>,
) {
  const prevUi = await read($, uiAtom)
  const nextPicker: AgentMemoryBarPicker = prevUi.barPicker === picker ? 'none' : picker
  rt.barPicker = nextPicker
  rt.barSearch = ''
  rt.barScrollOffset = 0
  await update($, uiAtom, prev => ({
    ...prev,
    barPicker: nextPicker,
    barSearch: '',
    barScrollOffset: 0,
  }))
  if (nextPicker === 'agent' && rt.activeTeamId !== '' && !(rt.agentsByTeam[rt.activeTeamId]?.length)) {
    try {
      await loadAgentsForTeam($, rt, rt.activeTeamId, false)
    } catch {
      // ignore background error; bar shows existing state
    }
  }
}

const ASK_PAGE_SIZE = 3
const MAX_ASK_STEPS = 20

async function ensureAllTeamsLoaded($: EngineInterface, rt: Runtime, maxTeams = 8): Promise<void> {
  const missing = rt.teams.filter(team => !(rt.agentsByTeam[team.teamId]?.length)).slice(0, maxTeams)
  if (missing.length === 0) return
  await Promise.allSettled(missing.map(team => loadAgentsForTeam($, rt, team.teamId, false)))
}

async function pickAlternateExpert(
  $: EngineInterface,
  rt: Runtime,
  recommended: AgentMemorySelection | null,
  activeTeamId: string,
): Promise<AgentMemorySelection | null> {
  const teamNameById = new Map(rt.teams.map(team => [team.teamId, team.name]))
  const excludeId = recommended?.agentId ?? ''

  const verifyCandidate = async (cand: AgentMemorySelection | null | undefined): Promise<AgentMemorySelection | null> => {
    if (!cand || cand.agentId === '' || cand.agentId === excludeId) return null
    if (!teamNameById.has(cand.teamId)) return null
    if (!(rt.agentsByTeam[cand.teamId]?.length)) {
      await loadAgentsForTeam($, rt, cand.teamId, false).catch(() => {})
    }
    const found = (rt.agentsByTeam[cand.teamId] ?? []).find(a => isUsableExpert(a, rt.config.loadTeamSharedExperts) && a.agentId === cand.agentId)
    if (!found) return null
    return {
      teamId: cand.teamId,
      teamName: teamNameById.get(cand.teamId) ?? cand.teamName,
      agentId: found.agentId,
      agentName: found.name,
    }
  }

  // 1. Recent user picks (last selection / workspace history), most recent first.
  for (const recent of rt.recentSelections) {
    const valid = await verifyCandidate(recent)
    if (valid) return valid
  }

  // 2. Server default expert if different from recommended.
  const def = serverDefaultToSelection(rt.serverDefault)
  const validDef = await verifyCandidate(def)
  if (validDef) return validDef

  // 3. Next owned expert in active team.
  if (activeTeamId !== '') {
    const activeOwned = (rt.agentsByTeam[activeTeamId] ?? []).filter(a => isUsableExpert(a, rt.config.loadTeamSharedExperts) && a.agentId !== excludeId)
    if (activeOwned[0]) {
      return {
        teamId: activeTeamId,
        teamName: teamNameById.get(activeTeamId) ?? '',
        agentId: activeOwned[0].agentId,
        agentName: activeOwned[0].name,
      }
    }
  }

  // 4. First owned expert from another team if active team has only 1 expert.
  if (rt.teams.length > 1) {
    await ensureAllTeamsLoaded($, rt, 6)
    for (const team of rt.teams) {
      const other = (rt.agentsByTeam[team.teamId] ?? []).find(a => isUsableExpert(a, rt.config.loadTeamSharedExperts) && a.agentId !== excludeId)
      if (other) {
        return {
          teamId: team.teamId,
          teamName: team.name,
          agentId: other.agentId,
          agentName: other.name,
        }
      }
    }
  }
  return null
}

function isAskSkipKeyword(answer: string): boolean {
  const lower = answer.trim().toLowerCase()
  return lower === '' || lower === 'skip' || lower === 'none' || lower === 'no' || lower === '跳过' || lower === '不关联' || lower === '不用'
}

function isAskTeamKeyword(answer: string): boolean {
  const lower = answer.trim().toLowerCase()
  return lower === 'team' || lower === 'teams' || lower === '团队' || lower.startsWith('切换团队')
}

function isAskAbortedError(errText: string): boolean {
  return /\babort(?:ed)?\b|request interrupted/i.test(errText)
}

function isAskDismissedError(errText: string): boolean {
  return /dismiss|cancel|declin|escap/i.test(errText)
}

async function collapseBarAfterAskAbort($: EngineInterface, rt: Runtime): Promise<void> {
  rt.firstTurnAsking = false
  rt.firstTurnAborted = true
  rt.barPicker = 'none'
  rt.barSearch = ''
  rt.barScrollOffset = 0
  rt.pendingPrompt = ''
  rt.pendingPromptAutoSend = false
  await update($, uiAtom, prev => ({
    ...prev,
    barPicker: 'none' as const,
    barSearch: '',
    barScrollOffset: 0,
    firstTurnAsking: false,
    firstTurnAborted: true,
    pendingPrompt: '',
    pendingPromptAutoSend: false,
  })).catch(() => {})
  safeInvalidateUi($)
}

async function handleFirstTurnAskError(
  $: EngineInterface,
  rt: Runtime,
  error: unknown,
  isAskOnly: boolean,
): Promise<{ action: 'continue' | 'continue-auto' | 'aborted' | 'fallback-confirm' }> {
  const errText = errorMessage(error)
  await amDebugLog($, 'ask:error', { err: errText, askOnlyHost: isAskOnly, headlessHost: rt.headlessHost })
  try {
    $.ui.log(`agent-memory first-turn ui.ask rejected${isAskOnly ? ' (ask-only)' : ''}: ${errText}`, { to: 'debug' })
  } catch {
    // ignore if debug logging unavailable
  }
  if (isAskAbortedError(errText)) {
    await collapseBarAfterAskAbort($, rt)
    return { action: 'aborted' }
  }
  if (isAskDismissedError(errText)) {
    await clearSelectionAction($, rt)
    return { action: 'continue' }
  }
  if (isAskOnly || rt.headlessHost) {
    return { action: 'continue-auto' }
  }
  return { action: 'fallback-confirm' }
}

async function runAskExpertBrowser(
  $: EngineInterface,
  rt: Runtime,
  opts: {
    header: string
    recommended: AgentMemorySelection | null
    alternate: AgentMemorySelection | null
    initialTeamId: string
    initialMode: 'list' | 'teams'
    initialSearch: string
    initialNotice: string
    isAskOnly: boolean
  },
): Promise<{ action: 'continue' | 'continue-auto' | 'aborted' | 'fallback-confirm' }> {
  const { header, recommended, alternate, isAskOnly } = opts
  let currentTeamId = opts.initialTeamId
  let mode: 'list' | 'teams' = opts.initialMode
  let searchQuery = opts.initialSearch
  let page = 0
  let notice = opts.initialNotice

  const recentOrder = new Map<string, number>()
  if (recommended) recentOrder.set(recommended.agentId, 0)
  if (alternate) recentOrder.set(alternate.agentId, 1)
  rt.recentSelections.forEach((item, idx) => {
    if (!recentOrder.has(item.agentId)) recentOrder.set(item.agentId, idx + 2)
  })

  for (let step = 0; step < MAX_ASK_STEPS; step++) {
    if (mode === 'teams' && rt.teams.length > 1) {
      const totalPages = Math.max(1, Math.ceil(rt.teams.length / ASK_PAGE_SIZE))
      const safePage = ((page % totalPages) + totalPages) % totalPages
      const pageTeams = rt.teams.slice(safePage * ASK_PAGE_SIZE, safePage * ASK_PAGE_SIZE + ASK_PAGE_SIZE)
      const teamOptionMap = new Map<string, AgentMemoryTeam>()
      const options: string[] = []
      for (const team of pageTeams) {
        const suffix = team.teamId === currentTeamId ? msg(rt.locale, '（当前）', ' (Current)') : ''
        const label = `${truncate(team.name, 26)}${suffix}`
        teamOptionMap.set(label, team)
        options.push(label)
      }
      const nextLabel = totalPages > 1
        ? msg(rt.locale, `下一页 (${safePage + 1}/${totalPages})`, `Next page (${safePage + 1}/${totalPages})`)
        : msg(rt.locale, '返回专家列表', 'Back to experts')
      options.push(nextLabel)

      const prefix = notice ? `${notice} ` : ''
      const question = `${prefix}${msg(
        rt.locale,
        `选择团队（第 ${safePage + 1}/${totalPages} 页；可直接输入团队名或专家关键词搜索，输入 skip 不关联）`,
        `Select team (Page ${safePage + 1}/${totalPages}; type team or expert keyword to search, or "skip")`,
      )}`

      let answer: string
      try {
        answer = (await $.ui.ask(question, { header, options })).trim()
      } catch (error) {
        return handleFirstTurnAskError($, rt, error, isAskOnly)
      }
      notice = ''

      const pickedTeam = teamOptionMap.get(answer)
      if (pickedTeam) {
        currentTeamId = pickedTeam.teamId
        rt.activeTeamId = currentTeamId
        mode = 'list'
        searchQuery = ''
        page = 0
        if (!(rt.agentsByTeam[currentTeamId]?.length)) {
          await loadAgentsForTeam($, rt, currentTeamId, false).catch(() => {})
        }
        continue
      }
      if (answer === nextLabel) {
        if (totalPages > 1) {
          page = (safePage + 1) % totalPages
        } else {
          mode = 'list'
          page = 0
        }
        continue
      }
      if (isAskSkipKeyword(answer)) {
        await clearSelectionAction($, rt)
        return { action: 'continue' }
      }
      const teamHits = filterTeams(rt.teams, answer)
      if (teamHits.length === 1 && teamHits[0]) {
        currentTeamId = teamHits[0].teamId
        rt.activeTeamId = currentTeamId
        mode = 'list'
        searchQuery = ''
        page = 0
        if (!(rt.agentsByTeam[currentTeamId]?.length)) {
          await loadAgentsForTeam($, rt, currentTeamId, false).catch(() => {})
        }
        continue
      }
      await ensureAllTeamsLoaded($, rt)
      const expertHits = filterAgents({ teams: rt.teams, agentsByTeam: rt.agentsByTeam }, currentTeamId, answer, rt.config.loadTeamSharedExperts)
      if (expertHits[0] && (expertHits.length === 1 || expertHits[0].score === 0)) {
        await applySelection($, rt, {
          teamId: expertHits[0].teamId,
          teamName: expertHits[0].teamName,
          agentId: expertHits[0].agent.agentId,
          agentName: expertHits[0].agent.name,
        }, { persist: true, updateLastLocal: true })
        safeInvalidatePromptContext($)
        return { action: 'continue' }
      }
      if (expertHits.length > 1) {
        mode = 'list'
        searchQuery = answer
        page = 0
        continue
      }
      notice = msg(rt.locale, `未找到匹配「${truncate(answer, 20)}」的团队或专家。`, `No team or expert matched "${truncate(answer, 20)}".`)
      continue
    }

    // mode === 'list'
    if (searchQuery !== '') {
      await ensureAllTeamsLoaded($, rt)
    } else if (currentTeamId !== '' && !(rt.agentsByTeam[currentTeamId]?.length)) {
      await loadAgentsForTeam($, rt, currentTeamId, false).catch(() => {})
    }

    const currentTeamName = rt.teams.find(t => t.teamId === currentTeamId)?.name ?? ''
    const rawItems = searchQuery !== ''
      ? filterAgents({ teams: rt.teams, agentsByTeam: rt.agentsByTeam }, currentTeamId, searchQuery, rt.config.loadTeamSharedExperts)
      : [...(rt.agentsByTeam[currentTeamId] ?? [])]
        .filter(agent => isUsableExpert(agent, rt.config.loadTeamSharedExperts))
        .sort((a, b) => {
          const ra = recentOrder.get(a.agentId) ?? 999
          const rb = recentOrder.get(b.agentId) ?? 999
          return ra !== rb ? ra - rb : 0
        })
        .map(agent => ({
          teamId: currentTeamId,
          teamName: currentTeamName,
          agent,
          crossTeam: false,
          score: 0,
        }))

    const totalPages = Math.max(1, Math.ceil(rawItems.length / ASK_PAGE_SIZE))
    const safePage = ((page % totalPages) + totalPages) % totalPages
    const pageItems = rawItems.slice(safePage * ASK_PAGE_SIZE, safePage * ASK_PAGE_SIZE + ASK_PAGE_SIZE)

    const itemOptionMap = new Map<string, (typeof pageItems)[number]>()
    const options: string[] = []
    const usedLabels = new Set<string>()
    for (const item of pageItems) {
      const sharedTag = !item.agent.owned ? msg(rt.locale, '（共享）', ' (shared)') : ''
      const tag = recommended && item.agent.agentId === recommended.agentId
        ? msg(rt.locale, '（推荐）', ' (Recommended)')
        : ''
      let label = `${truncate(item.agent.name, 22)}${sharedTag}${item.crossTeam ? ` · ${truncate(item.teamName, 12)}` : ''}${tag}`
      if (usedLabels.has(label)) {
        label = `${truncate(item.agent.name, 16)} · ${truncate(item.teamName, 12)} (${item.agent.agentId.slice(-4)})`
      }
      usedLabels.add(label)
      itemOptionMap.set(label, item)
      options.push(label)
    }

    const hasNextPage = safePage + 1 < totalPages
    const canClearSearch = searchQuery !== ''
    const canSwitchTeam = rt.teams.length > 1
    const skipLabel = msg(rt.locale, '不关联（普通会话）', 'Skip (Plain Session)')
    const refreshLabel = msg(rt.locale, '刷新专家列表', 'Refresh experts')
    let actionKind: 'next' | 'first-page' | 'clear-search' | 'teams' | 'skip'
    let actionLabel: string
    if (hasNextPage) {
      actionKind = 'next'
      actionLabel = msg(
        rt.locale,
        `下一页 (${safePage + 2}/${totalPages})`,
        `Next page (${safePage + 2}/${totalPages})`,
      )
    } else if (canClearSearch) {
      actionKind = 'clear-search'
      actionLabel = msg(rt.locale, '清除搜索（返回全部）', 'Clear search (show all)')
    } else if (canSwitchTeam) {
      actionKind = 'teams'
      actionLabel = msg(
        rt.locale,
        `切换团队（当前：${truncate(currentTeamName, 14)}）`,
        `Switch team (${truncate(currentTeamName, 14)})`,
      )
    } else if (totalPages > 1) {
      actionKind = 'first-page'
      actionLabel = msg(rt.locale, '返回第 1 页', 'Back to page 1')
    } else {
      actionKind = 'skip'
      actionLabel = skipLabel
    }
    options.push(actionLabel)
    // Claude Code's $.ui.ask requires >= 2 options (otherwise it pads a bogus "Yes" option).
    if (options.length < 2) {
      if (actionKind !== 'skip') {
        options.push(skipLabel)
      } else {
        options.unshift(refreshLabel)
      }
    }

    const prefix = notice ? `${notice} ` : ''
    const scopeHint = searchQuery !== ''
      ? msg(rt.locale, `搜索「${truncate(searchQuery, 16)}」共 ${rawItems.length} 位`, `Search "${truncate(searchQuery, 16)}" (${rawItems.length})`)
      : msg(rt.locale, `团队「${truncate(currentTeamName, 18)}」`, `Team "${truncate(currentTeamName, 18)}"`)
    const shortcutsHint = canSwitchTeam
      ? msg(rt.locale, '输入关键词跨团队搜索，输入 team 切团队，skip 不关联', 'type keyword to search, "team" to switch team, "skip" for plain chat')
      : msg(rt.locale, '输入关键词搜索专家，输入 skip 不关联', 'type keyword to search, or "skip" for plain chat')
    const question = `${prefix}${msg(
      rt.locale,
      `选择专家 · ${scopeHint}（第 ${safePage + 1}/${totalPages} 页；${shortcutsHint}）`,
      `Select expert · ${scopeHint} (Page ${safePage + 1}/${totalPages}; ${shortcutsHint})`,
    )}`

    let answer: string
    try {
      answer = (await $.ui.ask(question, { header, options })).trim()
    } catch (error) {
      return handleFirstTurnAskError($, rt, error, isAskOnly)
    }
    notice = ''

    const pickedItem = itemOptionMap.get(answer)
    if (pickedItem) {
      await applySelection($, rt, {
        teamId: pickedItem.teamId,
        teamName: pickedItem.teamName,
        agentId: pickedItem.agent.agentId,
        agentName: pickedItem.agent.name,
      }, { persist: true, updateLastLocal: true })
      safeInvalidatePromptContext($)
      return { action: 'continue' }
    }
    if (answer === refreshLabel) {
      await syncCatalog($, rt, true).catch(() => {})
      if (currentTeamId === '' && rt.teams[0]) {
        currentTeamId = rt.teams[0].teamId
      }
      page = 0
      continue
    }
    if (answer === skipLabel || isAskSkipKeyword(answer)) {
      await clearSelectionAction($, rt)
      return { action: 'continue' }
    }
    if (answer === actionLabel) {
      if (actionKind === 'next') {
        page = safePage + 1
      } else if (actionKind === 'first-page') {
        page = 0
      } else if (actionKind === 'clear-search') {
        searchQuery = ''
        page = 0
      } else if (actionKind === 'teams') {
        mode = 'teams'
        page = 0
      } else {
        await clearSelectionAction($, rt)
        return { action: 'continue' }
      }
      continue
    }
    if (isAskTeamKeyword(answer) && rt.teams.length > 1) {
      mode = 'teams'
      page = 0
      continue
    }

    // Free-text keyword search across all teams.
    await ensureAllTeamsLoaded($, rt)
    const hits = filterAgents({ teams: rt.teams, agentsByTeam: rt.agentsByTeam }, currentTeamId, answer, rt.config.loadTeamSharedExperts)
    const first = hits[0]
    if (first && (hits.length === 1 || first.score === 0)) {
      await applySelection($, rt, {
        teamId: first.teamId,
        teamName: first.teamName,
        agentId: first.agent.agentId,
        agentName: first.agent.name,
      }, { persist: true, updateLastLocal: true })
      safeInvalidatePromptContext($)
      return { action: 'continue' }
    }
    if (hits.length > 1) {
      searchQuery = answer
      page = 0
      continue
    }
    notice = msg(rt.locale, `未找到匹配「${truncate(answer, 20)}」的专家。`, `No expert matched "${truncate(answer, 20)}".`)
  }

  return { action: 'continue-auto' }
}

async function askFirstTurnInAskOnlyHost(
  $: EngineInterface,
  rt: Runtime,
): Promise<{ action: 'continue' | 'continue-auto' | 'aborted' }> {
  const header = msg(rt.locale, '团队资产', 'Agent Memory')

  // Always wait for any in-flight catalog sync and force-retry once using prompt.submit's fresh `$`
  // if teams are still empty (e.g. session.start hydrated a cached selection before sync finished, or hit a transient glitch).
  if (rt.syncInFlight) {
    await rt.syncInFlight.catch(() => {})
  }
  if (rt.teams.length === 0) {
    await syncCatalog($, rt, true).catch(() => {})
  }

  // If the Hub is still unreachable or returned no teams/experts AND we have no cached recommendation,
  // offer a clean 2-option Retry / Skip card with the actual error reason (never an empty `Team ""` loop).
  for (let retry = 0; rt.teams.length === 0 && !rt.selection && retry < 3; retry++) {
    const retryLabel = msg(rt.locale, '重试连接 Agent Memory', 'Retry connecting to Agent Memory')
    const skipLabel = msg(rt.locale, '不关联（普通会话）', 'Skip (Plain Session)')
    const reason = rt.lastSyncError
      ? msg(rt.locale, `（${formatCompactSyncError(rt.lastSyncError)}）`, ` (${formatCompactSyncError(rt.lastSyncError)})`)
      : ''
    const question = msg(
      rt.locale,
      `暂时无法加载 Agent Memory 专家列表${reason}。是否重试连接，或跳过以普通会话继续？`,
      `Unable to load Agent Memory experts${reason}. Retry connecting or skip for a plain session?`,
    )
    let answer: string
    try {
      answer = (await $.ui.ask(question, { header, options: [retryLabel, skipLabel] })).trim()
    } catch (error) {
      const res = await handleFirstTurnAskError($, rt, error, true)
      return { action: res.action === 'fallback-confirm' ? 'continue-auto' : res.action }
    }
    if (answer === retryLabel || /^retry|重试/i.test(answer)) {
      await syncCatalog($, rt, true).catch(() => {})
      continue
    }
    await clearSelectionAction($, rt)
    return { action: 'continue' }
  }

  if (rt.teams.length === 0 && !rt.selection) {
    await clearSelectionAction($, rt)
    return { action: 'continue' }
  }

  let recommended = rt.selection
  let currentTeamId = rt.activeTeamId || recommended?.teamId || rt.teams[0]?.teamId || ''
  if (currentTeamId !== '' && !(rt.agentsByTeam[currentTeamId]?.length)) {
    await loadAgentsForTeam($, rt, currentTeamId, false).catch(() => {})
  }

  let alternate = await pickAlternateExpert($, rt, recommended, currentTeamId)
  let activeOwnedCount = (rt.agentsByTeam[currentTeamId] ?? []).filter(a => isUsableExpert(a, rt.config.loadTeamSharedExperts)).length
  const computeHasMoreExperts = () => {
    const knownOwnedIds = new Set<string>()
    for (const list of Object.values(rt.agentsByTeam)) {
      for (const agent of list) {
        if (isUsableExpert(agent, rt.config.loadTeamSharedExperts)) knownOwnedIds.add(agent.agentId)
      }
    }
    return knownOwnedIds.size > (recommended && alternate ? 2 : recommended ? 1 : 0) || rt.teams.length > 1
  }
  let hasMoreExperts = computeHasMoreExperts()

  let mode: 'list' | 'teams' = 'list'
  let searchQuery = ''
  let notice = ''

  // Step 1: up to 4-option quick confirmation screen when a recommended expert exists.
  // If catalog sync failed while a cached recommendation exists (`rt.teams.length === 0`),
  // ALWAYS surface the exact sync error and a "Retry loading experts" option instead of silently hiding switching!
  for (let step1Attempt = 0; recommended && step1Attempt < 4; step1Attempt++) {
    const catalogUnavailable = rt.teams.length === 0
    const recLabel = msg(
      rt.locale,
      `关联「${truncate(recommended.agentName, 20)}」（推荐）`,
      `Use "${truncate(recommended.agentName, 20)}" (Recommended)`,
    )
    const altLabel = !catalogUnavailable && alternate
      ? msg(
        rt.locale,
        `关联「${truncate(alternate.agentName, 20)}」（常用）`,
        `Use "${truncate(alternate.agentName, 20)}" (Recent)`,
      )
      : ''
    const moreLabel = msg(rt.locale, '更多专家（列表 / 切团队 / 搜索）', 'More experts (Browse / Teams / Search)')
    const retryCatalogLabel = msg(rt.locale, '重试加载更多专家（切换 / 浏览）', 'Retry loading experts (Switch / Browse)')
    const skipLabel = msg(rt.locale, '不关联（普通会话）', 'Skip (Plain Session)')

    const options: string[] = [recLabel]
    if (altLabel !== '' && altLabel !== recLabel) options.push(altLabel)
    if (catalogUnavailable) {
      options.push(retryCatalogLabel)
    } else if (hasMoreExperts) {
      options.push(moreLabel)
    }
    options.push(skipLabel)

    const syncWarn = catalogUnavailable
      ? msg(
        rt.locale,
        `；专家目录拉取失败${rt.lastSyncError ? `：${formatCompactSyncError(rt.lastSyncError, 120)}` : ''}`,
        `; failed to load expert catalog${rt.lastSyncError ? `: ${formatCompactSyncError(rt.lastSyncError, 120)}` : ''}`,
      )
      : ''
    const question = msg(
      rt.locale,
      `是否关联 Agent Memory 团队资产？（推荐：${truncate(recommended.teamName, 16)} / ${truncate(recommended.agentName, 22)}${syncWarn}；也可直接在下方输入关键词搜索专家）`,
      `Connect Agent Memory team assets? (Recommended: ${truncate(recommended.teamName, 16)} / ${truncate(recommended.agentName, 22)}${syncWarn}; or type a keyword below to search)`,
    )

    let answer: string
    try {
      answer = (await $.ui.ask(question, { header, options })).trim()
    } catch (error) {
      const res = await handleFirstTurnAskError($, rt, error, true)
      return { action: res.action === 'fallback-confirm' ? 'continue-auto' : res.action }
    }

    if (answer === recLabel) {
      await applySelection($, rt, recommended, { persist: true, updateLastLocal: false })
      safeInvalidatePromptContext($)
      return { action: 'continue' }
    }
    if (alternate && answer === altLabel) {
      await applySelection($, rt, alternate, { persist: true, updateLastLocal: true })
      safeInvalidatePromptContext($)
      return { action: 'continue' }
    }
    if (answer === skipLabel || isAskSkipKeyword(answer)) {
      await clearSelectionAction($, rt)
      return { action: 'continue' }
    }
    if (answer === retryCatalogLabel || /^retry|重试/i.test(answer)) {
      await syncCatalog($, rt, true).catch(() => {})
      recommended = rt.selection ?? recommended
      currentTeamId = rt.activeTeamId || recommended?.teamId || rt.teams[0]?.teamId || ''
      if (currentTeamId !== '' && !(rt.agentsByTeam[currentTeamId]?.length)) {
        await loadAgentsForTeam($, rt, currentTeamId, false).catch(() => {})
      }
      alternate = await pickAlternateExpert($, rt, recommended, currentTeamId)
      activeOwnedCount = (rt.agentsByTeam[currentTeamId] ?? []).filter(a => isUsableExpert(a, rt.config.loadTeamSharedExperts)).length
      hasMoreExperts = computeHasMoreExperts()
      continue
    }
    if (answer === moreLabel) {
      mode = 'list'
      searchQuery = ''
      break
    }
    if (isAskTeamKeyword(answer) && rt.teams.length > 1) {
      mode = 'teams'
      break
    }
    if (rt.teams.length === 0) {
      await syncCatalog($, rt, true).catch(() => {})
    }
    await ensureAllTeamsLoaded($, rt)
    const hits = filterAgents({ teams: rt.teams, agentsByTeam: rt.agentsByTeam }, currentTeamId, answer, rt.config.loadTeamSharedExperts)
    const first = hits[0]
    if (first && (hits.length === 1 || first.score === 0)) {
      await applySelection($, rt, {
        teamId: first.teamId,
        teamName: first.teamName,
        agentId: first.agent.agentId,
        agentName: first.agent.name,
      }, { persist: true, updateLastLocal: true })
      safeInvalidatePromptContext($)
      return { action: 'continue' }
    }
    if (hits.length > 1) {
      mode = 'list'
      searchQuery = answer
      break
    }
    mode = 'list'
    searchQuery = ''
    notice = msg(rt.locale, `未找到匹配「${truncate(answer, 20)}」的专家。`, `No expert matched "${truncate(answer, 20)}".`)
    break
  }

  if (!recommended && activeOwnedCount === 0 && rt.teams.length > 1) {
    await ensureAllTeamsLoaded($, rt)
  }

  const res = await runAskExpertBrowser($, rt, {
    header,
    recommended,
    alternate,
    initialTeamId: currentTeamId,
    initialMode: mode,
    initialSearch: searchQuery,
    initialNotice: notice,
    isAskOnly: true,
  })
  return { action: res.action === 'fallback-confirm' ? 'continue-auto' : res.action }
}

async function askFirstTurnAssociation(
  $: EngineInterface,
  rt: Runtime,
  opts?: { allowInPlaceSwitch?: boolean },
): Promise<{ action: 'continue' | 'continue-auto' | 'aborted' | 'fallback-confirm' }> {
  const allowInPlaceSwitch = Boolean(opts?.allowInPlaceSwitch)
  const teamsBeforeWait = rt.teams.length
  if (!rt.askOnlyHost && rt.teams.length === 0 && rt.syncInFlight) {
    await Promise.race([
      rt.syncInFlight.catch(() => {}),
      new Promise<void>(resolve => setTimeout(resolve, 1500)),
    ])
  }
  await amDebugLog($, 'ask:enter', {
    askOnlyHost: rt.askOnlyHost,
    recommended: rt.selection?.agentName ?? null,
    teams: rt.teams.length,
    teamsBeforeWait,
    allowInPlaceSwitch,
    workspaceKey: rt.workspaceKey,
  })
  if (rt.askOnlyHost) {
    return askFirstTurnInAskOnlyHost($, rt)
  }
  const header = msg(rt.locale, '团队资产', 'Agent Memory')
  const recommended = rt.selection
  const activeTeamId = rt.activeTeamId || recommended?.teamId || rt.teams[0]?.teamId || ''

  // Expand the full searchable AbovePrompt expert picker right away so the user can either
  // 1) click Submit immediately to use the recommended expert, or
  // 2) search/filter/pick another expert in the already-open bar below and click Submit — all in ONE step,
  //    with ZERO { drop }, ZERO "Prompt blocked by a hook", and ZERO duplicate first message.
  if (activeTeamId !== '' && !(rt.agentsByTeam[activeTeamId]?.length)) {
    await loadAgentsForTeam($, rt, activeTeamId, false).catch(() => {})
  }
  rt.firstTurnAsking = true
  rt.firstTurnAborted = false
  rt.barPicker = 'agent'
  rt.barSearch = ''
  rt.barScrollOffset = 0
  await update($, uiAtom, prev => ({
    ...prev,
    activeTeamId: activeTeamId || prev.activeTeamId,
    barPicker: 'agent' as const,
    barSearch: '',
    barScrollOffset: 0,
    sessionSkipped: false,
    firstTurnAsking: true,
    firstTurnAborted: false,
  }))
  safeInvalidateUi($)

  const connectLabel = msg(rt.locale, '关联已选资产并继续', 'Connect selected assets & Continue')
  const switchLabel = msg(rt.locale, '切换团队 / 专家', 'Switch Team / Expert')
  const skipLabel = msg(rt.locale, '不关联（普通会话）', 'Skip (Plain Session)')
  const options = allowInPlaceSwitch ? [connectLabel, switchLabel, skipLabel] : [connectLabel, skipLabel]
  const question = recommended
    ? allowInPlaceSwitch
      ? msg(
        rt.locale,
        `是否关联 Agent Memory 团队资产？（当前默认「${truncate(recommended.agentName, 26)}」，可点「切换团队 / 专家」或在下方搜索切换后再提交）`,
        `Connect Agent Memory team assets? (Default: "${truncate(recommended.agentName, 26)}" — choose "Switch Team / Expert" or search below, then Submit)`,
      )
      : msg(
        rt.locale,
        `是否关联 Agent Memory 团队资产？（当前默认「${truncate(recommended.agentName, 26)}」，可直接在下方搜索切换专家后再点提交）`,
        `Connect Agent Memory team assets? (Default: "${truncate(recommended.agentName, 26)}" — search/switch below if needed, then Submit)`,
      )
    : allowInPlaceSwitch
      ? msg(
        rt.locale,
        '是否关联 Agent Memory 团队资产？（可点「切换团队 / 专家」选择目标专家，或不关联）',
        'Connect Agent Memory team assets? (Choose "Switch Team / Expert" to pick an expert, or skip for a plain session)',
      )
      : msg(
        rt.locale,
        '已在下方展开专家搜索列表：请先选择目标专家后再点提交，或选择不关联（普通会话）？',
        'Searchable expert list opened below: pick your expert then Submit, or skip for a plain session?',
      )

  let answer: string
  try {
    answer = (await $.ui.ask(question, {
      header,
      options,
    })).trim()
  } catch (error) {
    return handleFirstTurnAskError($, rt, error, false)
  } finally {
    rt.firstTurnAsking = false
    await update($, uiAtom, prev => (prev.firstTurnAsking ? { ...prev, firstTurnAsking: false } : prev)).catch(() => {})
    safeInvalidateUi($)
  }

  if (answer === '' || answer === skipLabel || isAskSkipKeyword(answer)) {
    await clearSelectionAction($, rt)
    return { action: 'continue' }
  }

  if (answer === connectLabel) {
    rt.barPicker = 'none'
    rt.barSearch = ''
    rt.barScrollOffset = 0
    await update($, uiAtom, prev => ({
      ...prev,
      barPicker: 'none' as const,
      barSearch: '',
      barScrollOffset: 0,
      firstTurnAsking: false,
      firstTurnAborted: false,
    }))
    safeInvalidateUi($)
    // Respect if the user clicked "Don't use" in the bar before submitting.
    if (rt.sessionSkipped) {
      rt.firstTurnConfirmed = true
      return { action: 'continue' }
    }
    const chosen = rt.selection ?? recommended
    rt.firstTurnConfirmed = true
    rt.firstTurnAborted = false
    rt.sessionSkipped = false
    if (chosen) {
      rt.selection = chosen
      const sessionId = await getSessionId($, rt)
      const now = await $.clock.now()
      await saveSessionSelection($, sessionId, chosen, now, { updateLastLocal: false })
    }
    safeInvalidatePromptContext($)
    return { action: 'continue' }
  }

  // Post-Stop fallback switch option or free text typed under "Other":
  // stay in-place inside $.ui.ask without `{ drop }` (never triggers "A hook blocked your prompt").
  if (rt.teams.length === 0) {
    await syncCatalog($, rt, true).catch(() => {})
  }
  const currentTeamId = rt.activeTeamId || recommended?.teamId || rt.teams[0]?.teamId || ''
  if (allowInPlaceSwitch && answer === switchLabel) {
    const alternate = await pickAlternateExpert($, rt, recommended, currentTeamId)
    return runAskExpertBrowser($, rt, {
      header,
      recommended,
      alternate,
      initialTeamId: currentTeamId,
      initialMode: 'list',
      initialSearch: '',
      initialNotice: '',
      isAskOnly: false,
    })
  }
  await ensureAllTeamsLoaded($, rt)
  const hits = filterAgents({ teams: rt.teams, agentsByTeam: rt.agentsByTeam }, currentTeamId, answer, rt.config.loadTeamSharedExperts)
  const first = hits[0]
  if (first && (hits.length === 1 || first.score === 0)) {
    await applySelection($, rt, {
      teamId: first.teamId,
      teamName: first.teamName,
      agentId: first.agent.agentId,
      agentName: first.agent.name,
    }, { persist: true, updateLastLocal: true })
    safeInvalidatePromptContext($)
    return { action: 'continue' }
  }
  const alternate = await pickAlternateExpert($, rt, recommended, currentTeamId)
  return runAskExpertBrowser($, rt, {
    header,
    recommended,
    alternate,
    initialTeamId: currentTeamId,
    initialMode: isAskTeamKeyword(answer) && rt.teams.length > 1 ? 'teams' : 'list',
    initialSearch: hits.length > 1 ? answer : '',
    initialNotice: hits.length === 0 && !isAskTeamKeyword(answer)
      ? msg(rt.locale, `未找到匹配「${truncate(answer, 20)}」的专家。`, `No expert matched "${truncate(answer, 20)}".`)
      : '',
    isAskOnly: false,
  })
}

async function consumeAndMaybeAutoSend($: EngineInterface, rt: Runtime) {
  const pending = rt.pendingPrompt
  const autoSend = rt.pendingPromptAutoSend
  rt.pendingPrompt = ''
  rt.pendingPromptAutoSend = false
  await update($, uiAtom, prev => ({
    ...prev,
    pendingPrompt: '',
    pendingPromptAutoSend: false,
  }))
  safeInvalidatePromptContext($)
  if (pending !== '' && autoSend) {
    // Preserve lastUserText for turn.complete L0 write-back even when plugin-initiated $.prompt.submit bypasses own prompt.submit hook.
    rt.lastUserText = pending.trim()
    rt.turnTools = []
    if (!rt.sessionSkipped && rt.selection) {
      await getAgentProfile($, rt.api, rt.selection).catch(() => null)
    }
    const sent = await safeSubmitPrompt($, pending)
    if (sent) {
      await safeFillPrompt($, '')
    } else {
      await safeFillPrompt($, pending)
      try {
        $.ui.toast(
          msg(rt.locale, '自动发送未成功，草稿已保留在输入框，请按回车发送', 'Auto-send did not complete; draft kept — press Enter to send'),
          { timeoutMs: 4500 },
        )
      } catch {
        // ignore if toast unavailable
      }
    }
  } else if (pending !== '' && !autoSend) {
    try {
      $.ui.toast(
        rt.selection && !rt.sessionSkipped
          ? msg(rt.locale, `已关联「${rt.selection.agentName}」，当前消息含附件，请按回车发送`, `Connected "${rt.selection.agentName}" — message has attachment, press Enter to send`)
          : msg(rt.locale, '已设为普通会话，当前消息含附件，请按回车发送', 'Plain session selected — message has attachment, press Enter to send'),
        { timeoutMs: 4500 },
      )
    } catch {
      // ignore if toast unavailable
    }
  }
}

async function closeBarPickerAction($: EngineInterface, rt: Runtime) {
  rt.firstTurnConfirmed = true
  rt.barPicker = 'none'
  rt.barSearch = ''
  rt.barScrollOffset = 0
  rt.pendingPrompt = ''
  rt.pendingPromptAutoSend = false
  await update($, uiAtom, prev => ({
    ...prev,
    barPicker: 'none' as const,
    barSearch: '',
    barScrollOffset: 0,
    pendingPrompt: '',
    pendingPromptAutoSend: false,
  }))
}

async function confirmAttachAction($: EngineInterface, rt: Runtime) {
  rt.firstTurnConfirmed = true
  rt.firstTurnAborted = false
  rt.sessionSkipped = false
  rt.barPicker = 'none'
  rt.barSearch = ''
  rt.barScrollOffset = 0
  await update($, uiAtom, prev => ({
    ...prev,
    barPicker: 'none' as const,
    barSearch: '',
    barScrollOffset: 0,
    firstTurnAborted: false,
    sessionSkipped: false,
  }))
  if (rt.selection) {
    const sessionId = await getSessionId($, rt)
    const now = await $.clock.now()
    await saveSessionSelection($, sessionId, rt.selection, now, { updateLastLocal: false })
  }
  await consumeAndMaybeAutoSend($, rt)
}

async function skipAttachAction($: EngineInterface, rt: Runtime) {
  await clearSelectionAction($, rt)
  await consumeAndMaybeAutoSend($, rt)
}

async function setBarSearchAction($: EngineInterface, rt: Runtime, query: string) {
  rt.barSearch = query
  rt.barScrollOffset = 0
  await update($, uiAtom, prev => ({ ...prev, barSearch: query, barScrollOffset: 0 }))
}

function barPickerTotalCount(rt: Runtime): number {
  if (rt.barPicker === 'team') {
    return filterTeams(rt.teams, rt.barSearch).length
  }
  if (rt.barPicker === 'agent') {
    const activeTeamId = rt.activeTeamId || rt.selection?.teamId || rt.teams[0]?.teamId || ''
    return filterAgents({ teams: rt.teams, agentsByTeam: rt.agentsByTeam }, activeTeamId, rt.barSearch, rt.config.loadTeamSharedExperts).length
  }
  return 0
}

async function scrollBarListAction($: EngineInterface, rt: Runtime, delta: number) {
  if (rt.barPicker !== 'team' && rt.barPicker !== 'agent') return
  const total = barPickerTotalCount(rt)
  const maxOffset = Math.max(0, total - BAR_LIST_WINDOW)
  if (maxOffset === 0) {
    if (rt.barScrollOffset !== 0) {
      rt.barScrollOffset = 0
      await update($, uiAtom, prev => ({ ...prev, barScrollOffset: 0 }))
    }
    return
  }
  const step = delta > 0 ? Math.max(1, Math.round(delta)) : delta < 0 ? Math.min(-1, Math.round(delta)) : 0
  if (step === 0) return
  const nextOffset = Math.max(0, Math.min(maxOffset, rt.barScrollOffset + step))
  if (nextOffset === rt.barScrollOffset) return
  rt.barScrollOffset = nextOffset
  await update($, uiAtom, prev => ({ ...prev, barScrollOffset: nextOffset }))
}

async function selectAgentAction($: EngineInterface, rt: Runtime, teamId: string, agentId: string) {
  const team = rt.teams.find(item => item.teamId === teamId)
  let agents = rt.agentsByTeam[teamId] ?? []
  if (agents.length === 0) {
    agents = await loadAgentsForTeam($, rt, teamId, false)
  }
  const agent = agents.find(item => item.agentId === agentId)
  if (!team || !agent) {
    await update($, uiAtom, prev => ({ ...prev, error: 'Selected agent is no longer available.' }))
    return
  }
  if (!isUsableExpert(agent, rt.config.loadTeamSharedExperts)) {
    await update($, uiAtom, prev => ({
      ...prev,
      error: msg(prev.locale, '仅可选择本人创建或团队共享的专家', 'Only experts you own or team-shared experts can be selected'),
    }))
    return
  }
  await applySelection($, rt, {
    teamId: team.teamId,
    teamName: team.name,
    agentId: agent.agentId,
    agentName: agent.name,
  })
  if (rt.pendingPrompt !== '') {
    await consumeAndMaybeAutoSend($, rt)
  }
}

async function useServerDefaultAction($: EngineInterface, rt: Runtime) {
  const def = serverDefaultToSelection(rt.serverDefault)
  if (!def) return
  await applySelection($, rt, def, { persist: true, updateLastLocal: true })
  if (rt.pendingPrompt !== '') {
    await consumeAndMaybeAutoSend($, rt)
  }
}

async function clearSelectionAction($: EngineInterface, rt: Runtime) {
  const sessionId = await getSessionId($, rt)
  await clearSessionSelection($, sessionId)
  rt.selection = null
  rt.activeTask = null
  rt.bindings = null
  rt.borrowedMemories = []
  rt.firstTurnConfirmed = true
  rt.firstTurnAsking = false
  rt.firstTurnAborted = false
  rt.sessionSkipped = true
  rt.barPicker = 'none'
  rt.barSearch = ''
  rt.barScrollOffset = 0
  rt.lastInjectionKey = ''
  rt.lastProfileActivityKey = ''
  rt.lastContextProfileKey = ''
  await update($, catalogAtom, prev => ({ ...prev, selection: null, activeTask: null, bindings: null, borrowedMemories: [] }))
  await update($, uiAtom, prev => ({ ...prev, barPicker: 'none' as const, barSearch: '', barScrollOffset: 0, editingPrompt: false, firstTurnAsking: false, firstTurnAborted: false, sessionSkipped: true }))
  await update($, memoryAtom, () => initialMemoryState)
  safeInvalidateUi($)
  safeInvalidatePromptContext($)
}

async function openPaneAction($: EngineInterface, rt: Runtime, tab: AgentMemoryPaneTab) {
  rt.barPicker = 'none'
  rt.barSearch = ''
  rt.barScrollOffset = 0
  await update($, uiAtom, prev => ({ ...prev, tab, barPicker: 'none' as const, barSearch: '', barScrollOffset: 0 }))
  await $.ui.open({ id: PANE_ID, title: 'Agent Memory', focus: true, closeOnEscape: true })
  if (tab === 'memory') {
    const mem = await read($, memoryAtom)
    void loadMemoryLayer($, rt, mem.layer, mem.query, 0)
  } else if (tab === 'assets') {
    void loadAssetsTabAction($, rt, false)
  } else if (tab === 'diagnostics') {
    void runHealthCheck($, rt)
  } else if (rt.configured) {
    void syncCatalog($, rt, false)
  }
}

async function toggleFlagAction($: EngineInterface, rt: Runtime, key: keyof AgentMemoryRuntimeToggles) {
  const effective = effectiveFlags(rt.config, rt.toggles)
  const nextToggles: AgentMemoryRuntimeToggles = {
    ...rt.toggles,
    [key]: !effective[key],
  }
  rt.toggles = nextToggles
  await saveRuntimeToggles($, nextToggles)
  await update($, togglesAtom, () => nextToggles)
  if (key === 'requireMatchingBaseUrl') {
    await refreshEndpointContext($, rt, { explicitModel: rt.currentModel, syncIfActivated: true })
  }
  if (key === 'knowledgeIndex' || key === 'includeBorrowedMemories' || key === 'assetReflection' || key === 'allowSkillWrite' || key === 'allowWikiWrite') {
    rt.lastContextProfileKey = ''
    rt.api.profileCache.clear()
    safeInvalidatePromptContext($)
  }
}

async function selectTaskAction($: EngineInterface, rt: Runtime, task: AgentMemoryTask | null) {
  rt.activeTask = task
  rt.lastContextProfileKey = ''
  rt.lastProfileActivityKey = ''
  await update($, catalogAtom, prev => ({ ...prev, activeTask: task }))
  safeInvalidatePromptContext($)
  await recordActionActivity($, task ? `Task: ${task.title}` : 'Task cleared', true)
}

async function createTaskAction($: EngineInterface, rt: Runtime, title: string, description = ''): Promise<AgentMemoryTask> {
  const teamId = rt.selection?.teamId || rt.activeTeamId || rt.teams[0]?.teamId || ''
  if (teamId === '') throw new Error(msg(rt.locale, '请先选择团队或专家。', 'Select a team or expert first.'))
  const cleanTitle = title.trim()
  if (cleanTitle === '') throw new Error(msg(rt.locale, '任务标题不能为空。', 'Task title cannot be empty.'))
  const created = await createTask($, rt.api, {
    teamId,
    title: cleanTitle,
    description: description.trim() || undefined,
    agentId: rt.selection?.agentId,
  })
  const existing = rt.tasksByTeam[teamId] ?? []
  const nextTasks = [created, ...existing.filter(item => item.taskId !== created.taskId)]
  rt.tasksByTeam[teamId] = nextTasks
  rt.activeTask = created
  rt.lastContextProfileKey = ''
  await update($, catalogAtom, prev => ({
    ...prev,
    tasksByTeam: { ...prev.tasksByTeam, [teamId]: nextTasks },
    activeTask: created,
  }))
  await update($, uiAtom, prev => ({ ...prev, taskDraft: '', error: '' }))
  safeInvalidatePromptContext($)
  await recordActionActivity($, `Created task: ${created.title}`, true)
  return created
}

async function updateTaskAction($: EngineInterface, rt: Runtime, description: string, title?: string): Promise<AgentMemoryTask> {
  if (!rt.activeTask) throw new Error(msg(rt.locale, '当前未绑定 Task，请先创建或选择一个 Task。', 'No active task bound; create or select one first.'))
  const cleanDesc = description.trim()
  const cleanTitle = title?.trim()
  await updateTask($, rt.api, {
    taskId: rt.activeTask.taskId,
    teamId: rt.activeTask.teamId,
    ...(cleanTitle ? { title: cleanTitle } : {}),
    ...(cleanDesc ? { description: cleanDesc } : {}),
  })
  const updated: AgentMemoryTask = {
    ...rt.activeTask,
    ...(cleanTitle ? { title: cleanTitle } : {}),
    ...(cleanDesc ? { description: cleanDesc } : {}),
  }
  rt.activeTask = updated
  rt.lastContextProfileKey = ''
  const teamId = updated.teamId
  const nextTasks = (rt.tasksByTeam[teamId] ?? []).map(item => (item.taskId === updated.taskId ? updated : item))
  rt.tasksByTeam[teamId] = nextTasks
  await update($, catalogAtom, prev => ({
    ...prev,
    tasksByTeam: { ...prev.tasksByTeam, [teamId]: nextTasks },
    activeTask: updated,
  }))
  safeInvalidatePromptContext($)
  await recordActionActivity($, `Updated task: ${updated.title}`, true)
  return updated
}

async function syncSessionAssetsAction($: EngineInterface, rt: Runtime): Promise<string> {
  clearApiCaches(rt.api)
  rt.lastInjectionKey = ''
  rt.lastContextProfileKey = ''
  rt.lastProfileActivityKey = ''
  await syncCatalog($, rt, true)
  const selection = rt.selection
  if (selection) {
    const flags = effectiveFlags(rt.config, rt.toggles)
    const profile = await getAgentProfile($, rt.api, selection, {
      force: true,
      includeKnowledge: flags.knowledgeIndex,
      includeBorrowed: flags.includeBorrowedMemories,
    })
    await refreshBindings($, rt, selection, rt.generation)
    await refreshBorrowedMemories($, rt, selection, rt.generation)
    await loadTasksForTeam($, rt, selection.teamId, true)
    safeInvalidatePromptContext($)
    safeInvalidateUi($)
    const detail = msg(
      rt.locale,
      `已刷新「${selection.agentName}」资产：Prompt ${profile.detail.prompt.length}字 · L3 ${profile.l3Content.length}字 · L2 ${profile.l2Scenes.length}篇 · 知识 ${profile.knowledgeItems.length}个 · 借入记忆 ${profile.borrowedProfiles.length}个`,
      `Synced "${selection.agentName}": prompt ${profile.detail.prompt.length}c · L3 ${profile.l3Content.length}c · L2 ${profile.l2Scenes.length} · knowledge ${profile.knowledgeItems.length} · borrowed ${profile.borrowedProfiles.length}`,
    )
    await recordActionActivity($, 'Sync', true, detail)
    return detail
  }
  safeInvalidateUi($)
  const fallback = msg(rt.locale, '已刷新团队与专家目录。', 'Synced team and expert catalog.')
  await recordActionActivity($, 'Sync', true)
  return fallback
}

async function createSkillFromSessionAction($: EngineInterface, rt: Runtime, reason = ''): Promise<string> {
  const selection = await ensureSelection($, rt)
  if (!selection) throw new Error(msg(rt.locale, '当前未选择专家，无法提炼技能。', 'Select an expert first before extracting a skill.'))
  const sessionId = await getSessionId($, rt)
  const cleanReason = reason.trim() || undefined
  const messages = rt.sessionMessages.slice(-SESSION_MESSAGE_LIMIT)
  if (messages.length > 0) {
    const res = await extractSkill($, rt.api, selection, {
      sessionId,
      taskId: rt.activeTask?.taskId,
      messages,
      reason: cleanReason,
    })
    const text = msg(
      rt.locale,
      `已提交当前会话（${messages.length} 条记录）给内核异步提炼 Skill（status=${res.status}${cleanReason ? `，提示：${cleanReason}` : ''}）。`,
      `Submitted ${messages.length} session entries for async skill extraction (status=${res.status}).`,
    )
    await recordActionActivity($, 'Create Skill', true, res.status)
    return text
  }
  const archived = await forceArchiveSkillConversation($, rt.api, selection, {
    sessionId,
    reason: cleanReason,
  })
  const text = msg(
    rt.locale,
    `已触发服务端会话归档并开始提炼 Skill（status=${archived.status}）。`,
    `Triggered server session archive for skill extraction (status=${archived.status}).`,
  )
  await recordActionActivity($, 'Create Skill', true, archived.status)
  return text
}

async function lockServerDefaultAction($: EngineInterface, rt: Runtime): Promise<string> {
  const selection = await ensureSelection($, rt)
  if (!selection) throw new Error(msg(rt.locale, '请先选择一个专家再保存为服务端默认。', 'Select an expert first.'))
  const taskId = rt.activeTask?.taskId || 'default'
  await setUserSessionDefault($, rt.api, {
    teamId: selection.teamId,
    agentId: selection.agentId,
    taskId,
  })
  rt.serverDefault = {
    teamId: selection.teamId,
    teamName: selection.teamName,
    agentId: selection.agentId,
    agentName: selection.agentName,
    taskId,
  }
  await update($, catalogAtom, prev => ({ ...prev, serverDefault: rt.serverDefault }))
  const text = msg(
    rt.locale,
    `已将「${selection.teamName} / ${selection.agentName}${rt.activeTask ? ` · Task: ${rt.activeTask.title}` : ''}」保存为服务端账户级默认配置。`,
    `Saved "${selection.teamName} / ${selection.agentName}" as account server default.`,
  )
  await recordActionActivity($, 'Lock default', true)
  return text
}

async function unlockServerDefaultAction($: EngineInterface, rt: Runtime): Promise<string> {
  await deleteUserSessionDefault($, rt.api)
  rt.serverDefault = null
  await update($, catalogAtom, prev => ({ ...prev, serverDefault: null }))
  const text = msg(
    rt.locale,
    '已解除服务端账户级默认配置（不影响当前会话）。',
    'Cleared account server default (current session unchanged).',
  )
  await recordActionActivity($, 'Unlock default', true)
  return text
}

async function updateAgentPromptAction(
  $: EngineInterface,
  rt: Runtime,
  patch: { description?: string; prompt?: string },
): Promise<string> {
  const selection = await ensureSelection($, rt)
  if (!selection) throw new Error(msg(rt.locale, '请先选择专家。', 'Select an expert first.'))
  await updateAgentMeta($, rt.api, {
    agentId: selection.agentId,
    ...(patch.description !== undefined ? { description: patch.description } : {}),
    ...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
  })
  rt.lastContextProfileKey = ''
  rt.lastProfileActivityKey = ''
  await update($, uiAtom, prev => ({ ...prev, editingPrompt: false, error: '' }))
  safeInvalidatePromptContext($)
  void syncCatalog($, rt, true)
  const text = msg(
    rt.locale,
    `已更新专家「${selection.agentName}」的配置并清除旧缓存。`,
    `Updated expert "${selection.agentName}" and invalidated cached profile.`,
  )
  await recordActionActivity($, 'Update expert', true)
  return text
}

async function loadAssetsTabAction($: EngineInterface, rt: Runtime, force = false): Promise<void> {
  const selection = rt.selection
  const teamId = selection?.teamId || rt.activeTeamId || rt.teams[0]?.teamId || ''
  if (!rt.configured || teamId === '' || rt.ended) {
    await update($, assetsAtom, prev => ({ ...prev, loading: false, error: '' })).catch(() => {})
    return
  }
  const gen = rt.generation
  try {
    await update($, assetsAtom, prev => ({ ...prev, loading: true, error: '' }))
    if (force) {
      rt.api.knowledgeCache.delete(teamId)
      if (selection) {
        rt.api.bindingsCache.delete(selection.agentId)
        rt.api.blocksCache.delete(`${selection.teamId}:${selection.agentId}`)
      }
    }
    const [allKnowledge, bindings, skills, blockInfo] = await Promise.all([
      listAllKnowledgeResources($, rt.api).catch(() => []),
      selection ? getAgentBindings($, rt.api, selection.agentId, force) : Promise.resolve(null),
      selection ? listSkills($, rt.api, selection.teamId, selection.agentId).catch(() => []) : Promise.resolve([]),
      selection ? getBlockInfo($, rt.api, selection.teamId, selection.agentId, force).catch(() => null) : Promise.resolve(null),
    ])
    const borrowedSet = new Set((blockInfo?.borrowed ?? []).map(item => item.blockId))
    const sharedMemories = await listTeamSharedMemories($, rt.api, teamId, borrowedSet, blockInfo?.blockId ?? '').catch(() => [])
    if (gen !== rt.generation || rt.ended) return

    const boundKnowledgeIds = new Set([...(bindings?.wikis ?? []), ...(bindings?.graphs ?? [])])
    const knowledge: AgentMemoryKnowledgeItem[] = allKnowledge.map(item => ({
      knowledgeId: item.knowledge_id,
      name: item.name,
      type: item.type,
      serviceUrl: item.service_url,
      summary: item.summary,
      repoUrl: item.repo_url,
      branch: item.branch,
      updatedAt: item.updated_at ?? item.created_at,
      bound: boundKnowledgeIds.has(item.knowledge_id),
    }))
    knowledge.sort((a, b) => Number(b.bound) - Number(a.bound))

    if (blockInfo) {
      rt.borrowedMemories = blockInfo.borrowed
      await update($, catalogAtom, prev => ({
        ...prev,
        ...(bindings ? { bindings } : {}),
        borrowedMemories: blockInfo.borrowed,
      }))
    }
    await update($, assetsAtom, prev => ({
      ...prev,
      knowledge,
      skills,
      sharedMemories,
      loading: false,
      error: '',
    }))
  } catch (error) {
    if (gen !== rt.generation || rt.ended) return
    await update($, assetsAtom, prev => ({ ...prev, loading: false, error: errorMessage(error) })).catch(() => {})
  }
}

async function toggleKnowledgeBindAction($: EngineInterface, rt: Runtime, knowledgeId: string, currentlyBound: boolean) {
  const selection = rt.selection
  if (!selection) return
  await update($, assetsAtom, prev => ({ ...prev, busyKey: `k:${knowledgeId}`, notice: '', error: '' }))
  try {
    if (currentlyBound) {
      await unbindKnowledge($, rt.api, { teamId: selection.teamId, agentId: selection.agentId, knowledgeId })
    } else {
      await allocateKnowledge($, rt.api, { teamId: selection.teamId, agentId: selection.agentId, knowledgeId })
    }
    rt.lastContextProfileKey = ''
    safeInvalidatePromptContext($)
    await update($, assetsAtom, prev => ({
      ...prev,
      busyKey: '',
      notice: currentlyBound
        ? msg(rt.locale, `已解绑知识资产 ${knowledgeId}`, `Unbound ${knowledgeId}`)
        : msg(rt.locale, `已绑定知识资产 ${knowledgeId}`, `Bound ${knowledgeId}`),
    }))
    await loadAssetsTabAction($, rt, true)
  } catch (error) {
    await update($, assetsAtom, prev => ({ ...prev, busyKey: '', error: errorMessage(error) }))
  }
}

async function syncCodeGraphAction($: EngineInterface, rt: Runtime, codeGraphId: string) {
  await update($, assetsAtom, prev => ({ ...prev, busyKey: `sync:${codeGraphId}`, notice: '', error: '' }))
  try {
    await syncCodeGraph($, rt.api, codeGraphId)
    await update($, assetsAtom, prev => ({
      ...prev,
      busyKey: '',
      notice: msg(rt.locale, `已触发代码图谱 ${codeGraphId} 重新同步索引`, `Triggered sync for ${codeGraphId}`),
    }))
    await recordActionActivity($, `Sync ${codeGraphId}`, true)
    await loadAssetsTabAction($, rt, true)
  } catch (error) {
    await update($, assetsAtom, prev => ({ ...prev, busyKey: '', error: errorMessage(error) }))
  }
}

async function toggleBorrowMemoryAction($: EngineInterface, rt: Runtime, blockId: string, currentlyBorrowed: boolean) {
  const selection = rt.selection
  if (!selection) return
  await update($, assetsAtom, prev => ({ ...prev, busyKey: `m:${blockId}`, notice: '', error: '' }))
  try {
    if (currentlyBorrowed) {
      await unbindChatMemory($, rt.api, { teamId: selection.teamId, agentId: selection.agentId, blockId })
    } else {
      await allocateChatMemory($, rt.api, { teamId: selection.teamId, agentId: selection.agentId, blockId })
    }
    rt.lastContextProfileKey = ''
    safeInvalidatePromptContext($)
    await update($, assetsAtom, prev => ({
      ...prev,
      busyKey: '',
      notice: currentlyBorrowed
        ? msg(rt.locale, `已解绑借入记忆 ${blockId}`, `Unbound borrowed memory ${blockId}`)
        : msg(rt.locale, `已借入共享记忆 ${blockId}`, `Borrowed shared memory ${blockId}`),
    }))
    await loadAssetsTabAction($, rt, true)
  } catch (error) {
    await update($, assetsAtom, prev => ({ ...prev, busyKey: '', error: errorMessage(error) }))
  }
}

async function scanLocalSkillsAction($: EngineInterface, rt: Runtime): Promise<LocalSkillCandidate[]> {
  await update($, assetsAtom, prev => ({ ...prev, busyKey: 'scan-local', notice: '', error: '' }))
  try {
    const found = await scanLocalSkills($, rt.workspaceKey)
    rt.localSkillsCache = found
    await update($, assetsAtom, prev => ({
      ...prev,
      localSkills: found.map(({ name, description, path, scope, resourceCount }) => ({
        name,
        description,
        path,
        scope,
        resourceCount,
      })),
      busyKey: '',
      notice: msg(rt.locale, `扫描到 ${found.length} 个本地 Claude Code Skill`, `Found ${found.length} local Claude Code skills`),
    }))
    return found
  } catch (error) {
    await update($, assetsAtom, prev => ({ ...prev, busyKey: '', error: errorMessage(error) }))
    return []
  }
}

async function importLocalAssetsAction(
  $: EngineInterface,
  rt: Runtime,
  mode: 'skills' | 'sessions' | 'all',
): Promise<string> {
  const selection = await ensureSelection($, rt)
  if (!selection) throw new Error(msg(rt.locale, '请先选择一个专家再执行导入。', 'Select an expert before importing.'))
  await update($, assetsAtom, prev => ({ ...prev, busyKey: `import-${mode}`, notice: '', error: '' }))
  const parts: string[] = []
  try {
    if (mode === 'skills' || mode === 'all') {
      const skills = rt.localSkillsCache.length > 0 ? rt.localSkillsCache : await scanLocalSkills($, rt.workspaceKey)
      rt.localSkillsCache = skills
      if (skills.length === 0) {
        parts.push(msg(rt.locale, '未发现本地 Skill', 'No local skills found'))
      } else {
        const res = await importLocalSkillsToAgent($, rt.api, selection, skills)
        parts.push(
          msg(
            rt.locale,
            `Skill：导入 ${res.imported.length} 个，跳过重复 ${res.skipped.length} 个${res.failed.length > 0 ? `，失败 ${res.failed.length} 个` : ''}`,
            `Skills: imported ${res.imported.length}, skipped ${res.skipped.length}${res.failed.length > 0 ? `, failed ${res.failed.length}` : ''}`,
          ),
        )
      }
    }
    if (mode === 'sessions' || mode === 'all') {
      const sessions = await scanRecentLocalSessions($, 5)
      if (sessions.length === 0) {
        parts.push(msg(rt.locale, '未发现本地历史会话', 'No local sessions found'))
      } else {
        const res = await importLocalSessionsToAgent($, rt.api, selection, sessions)
        parts.push(
          msg(
            rt.locale,
            `会话：导入 ${res.imported} 个（共 ${res.messages} 条消息）${res.failed.length > 0 ? `，失败 ${res.failed.length} 个` : ''}`,
            `Sessions: imported ${res.imported} (${res.messages} msgs)${res.failed.length > 0 ? `, failed ${res.failed.length}` : ''}`,
          ),
        )
      }
    }
    const summary = parts.join('；')
    await update($, assetsAtom, prev => ({ ...prev, busyKey: '', notice: summary, error: '' }))
    await recordActionActivity($, 'Local import', true, summary)
    void loadAssetsTabAction($, rt, true)
    return summary
  } catch (error) {
    const errText = errorMessage(error)
    await update($, assetsAtom, prev => ({ ...prev, busyKey: '', error: errText }))
    throw error
  }
}

async function deleteMemoryRowAction($: EngineInterface, rt: Runtime, layer: 'L0' | 'L1', itemId: string) {
  const selection = rt.selection
  if (!selection || itemId === '') return
  const mem = await read($, memoryAtom)
  if (mem.confirmDeleteId !== itemId) {
    await update($, memoryAtom, prev => ({ ...prev, confirmDeleteId: itemId }))
    return
  }
  try {
    await deleteMemoryItems($, rt.api, selection, layer, [itemId])
    await update($, memoryAtom, prev => ({
      ...prev,
      confirmDeleteId: '',
      items: prev.items.filter(item => item.id !== itemId),
      total: prev.total !== null ? Math.max(0, prev.total - 1) : null,
    }))
    await recordActionActivity($, `Deleted ${layer}`, true, itemId)
  } catch (error) {
    await update($, memoryAtom, prev => ({ ...prev, confirmDeleteId: '', error: errorMessage(error) }))
  }
}

async function saveMemoryEditAction($: EngineInterface, rt: Runtime, layer: 'L1' | 'L2' | 'L3', itemId: string, content: string) {
  const selection = rt.selection
  const clean = content.trim()
  if (!selection || clean === '') return
  try {
    await updateMemory($, rt.api, selection, layer, itemId, clean)
    const now = await $.clock.now()
    await update($, activityAtom, prev => ({
      ...prev,
      update: { at: now, layer, id: layer === 'L3' ? 'core' : itemId, chars: clean.length },
    }))
    await update($, memoryAtom, prev => ({
      ...prev,
      editingItemId: '',
      editDraft: '',
      items: prev.items.map(item =>
        (layer === 'L3' || item.id === itemId) ? { ...item, body: clean } : item,
      ),
    }))
    rt.lastContextProfileKey = ''
    rt.api.profileCache.delete(`${selection.teamId}:${selection.agentId}`)
    safeInvalidatePromptContext($)
  } catch (error) {
    await update($, memoryAtom, prev => ({ ...prev, error: errorMessage(error) }))
  }
}

async function toggleIgnoreCurrentModelAction($: EngineInterface, rt: Runtime, mode: 'toggle' | 'ignore' | 'unignore' = 'toggle') {
  const live = rt.currentModel || (await safeGetSessionModel($))
  const norm = normalizeModelId(live)
  if (norm === '') return ''
  const exists = rt.ignoredModels.some(item => normalizeModelId(item) === norm)
  const shouldIgnore = mode === 'ignore' ? true : mode === 'unignore' ? false : !exists
  const nextModels = shouldIgnore
    ? [...new Set([...rt.ignoredModels, norm])]
    : rt.ignoredModels.filter(item => normalizeModelId(item) !== norm)
  rt.ignoredModels = nextModels
  await saveIgnoredModels($, nextModels)
  await refreshEndpointContext($, rt, { explicitModel: live, syncIfActivated: true })
  return norm
}

function withoutSettingsOnly(rules: readonly string[], settingsOnly: readonly string[]): string[] {
  return rules.filter(item => !settingsOnly.includes(item.toLowerCase()))
}

async function addWorkspaceRuleAction(
  $: EngineInterface,
  rt: Runtime,
  list: 'allow' | 'ignore',
  rawEntry?: string,
): Promise<string> {
  const clean = normalizeWorkspaceRule(rawEntry && rawEntry.trim() !== '' ? rawEntry : rt.workspaceKey)
  if (clean === '' || clean === '/') return ''
  const key = clean.toLowerCase()
  // 用户显式添加的规则归运行时清单所有，即使 settings.json 中已有同名规则。
  if (list === 'allow') rt.settingsOnlyAllowed = rt.settingsOnlyAllowed.filter(item => item !== key)
  else rt.settingsOnlyIgnored = rt.settingsOnlyIgnored.filter(item => item !== key)
  if (list === 'allow') {
    const nextAllow = rt.allowedWorkspaces.some(item => item.toLowerCase() === key)
      ? rt.allowedWorkspaces
      : [...rt.allowedWorkspaces, clean]
    const nextIgnore = rt.ignoredWorkspaces.filter(item => item.toLowerCase() !== key)
    rt.allowedWorkspaces = nextAllow
    rt.ignoredWorkspaces = nextIgnore
    await Promise.all([
      saveAllowedWorkspaces($, withoutSettingsOnly(nextAllow, rt.settingsOnlyAllowed)),
      saveIgnoredWorkspaces($, withoutSettingsOnly(nextIgnore, rt.settingsOnlyIgnored)),
    ])
  } else {
    const nextIgnore = rt.ignoredWorkspaces.some(item => item.toLowerCase() === key)
      ? rt.ignoredWorkspaces
      : [...rt.ignoredWorkspaces, clean]
    const nextAllow = rt.allowedWorkspaces.filter(item => item.toLowerCase() !== key)
    rt.ignoredWorkspaces = nextIgnore
    rt.allowedWorkspaces = nextAllow
    await Promise.all([
      saveIgnoredWorkspaces($, withoutSettingsOnly(nextIgnore, rt.settingsOnlyIgnored)),
      saveAllowedWorkspaces($, withoutSettingsOnly(nextAllow, rt.settingsOnlyAllowed)),
    ])
  }
  await update($, uiAtom, prev => ({ ...prev, workspaceDraft: '' }))
  await refreshEndpointContext($, rt, { syncIfActivated: true })
  safeInvalidatePromptContext($)
  return clean
}

async function removeWorkspaceRuleAction(
  $: EngineInterface,
  rt: Runtime,
  list: 'allow' | 'ignore',
  rawEntry?: string,
): Promise<string> {
  const raw = (rawEntry ?? '').trim()
  if (raw.toLowerCase() === 'all') {
    if (list === 'allow') {
      rt.allowedWorkspaces = []
      await saveAllowedWorkspaces($, [])
    } else {
      rt.ignoredWorkspaces = []
      await saveIgnoredWorkspaces($, [])
    }
    await refreshEndpointContext($, rt, { syncIfActivated: true })
    safeInvalidatePromptContext($)
    return 'all'
  }
  const clean = normalizeWorkspaceRule(raw !== '' ? raw : rt.workspaceKey)
  if (clean === '') return ''
  const key = clean.toLowerCase()
  if (list === 'allow') {
    rt.allowedWorkspaces = rt.allowedWorkspaces.filter(item => item.toLowerCase() !== key)
    await saveAllowedWorkspaces($, withoutSettingsOnly(rt.allowedWorkspaces, rt.settingsOnlyAllowed))
  } else {
    rt.ignoredWorkspaces = rt.ignoredWorkspaces.filter(item => item.toLowerCase() !== key)
    await saveIgnoredWorkspaces($, withoutSettingsOnly(rt.ignoredWorkspaces, rt.settingsOnlyIgnored))
  }
  await refreshEndpointContext($, rt, { syncIfActivated: true })
  safeInvalidatePromptContext($)
  return clean
}

async function toggleMemoryExpandAction($: EngineInterface, rt: Runtime, itemKey: string) {
  const prev = await read($, memoryAtom)
  const exists = prev.expandedIds.includes(itemKey)
  await update($, memoryAtom, state => ({
    ...state,
    expandedIds: exists
      ? state.expandedIds.filter(id => id !== itemKey)
      : [...state.expandedIds, itemKey],
  }))
  // L2 scenario/ls returns paths with empty body; lazily fetch Markdown content on expand.
  if (!exists && prev.layer === 'L2' && rt.selection) {
    const target = prev.items.find((item, index) => `${prev.layer}:${item.id || index}` === itemKey)
    if (target && target.body.trim() === '' && target.id.trim() !== '') {
      const gen = rt.generation
      const selection = rt.selection
      const path = target.id.trim()
      try {
        const scene = await readL2Scene($, rt.api, selection, path, prev.sourceBlockId || undefined)
        if (gen !== rt.generation || rt.ended) return
        await update($, memoryAtom, state => {
          if (state.layer !== 'L2') return state
          return {
            ...state,
            items: state.items.map(item =>
              item.id === path ? { ...item, body: scene.body || '(empty)', createdAt: scene.updatedAt ?? item.createdAt } : item,
            ),
          }
        })
      } catch (error) {
        if (gen !== rt.generation || rt.ended) return
        await update($, memoryAtom, state => ({ ...state, error: errorMessage(error) }))
      }
    }
  }
}

async function writeTurnMemory(
  $: EngineInterface,
  rt: Runtime,
  selection: AgentMemorySelection,
  sessionId: string,
  userText: string,
  assistantText: string,
  gen: number,
) {
  try {
    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [{ role: 'user', content: userText }]
    const reply = rt.config.writeAssistant ? assistantText.slice(0, 12000) : ''
    if (reply !== '') messages.push({ role: 'assistant', content: reply })
    await importMemories($, rt.api, selection, sessionId, messages)
    if (gen !== rt.generation || rt.ended) return
    const now = await $.clock.now()
    await update($, activityAtom, prev => ({
      ...prev,
      write: { at: now, ok: true, chars: userText.length, replyChars: reply.length },
    }))
  } catch (error) {
    if (gen !== rt.generation || rt.ended) return
    try {
      const now = await $.clock.now()
      await update($, activityAtom, prev => ({
        ...prev,
        write: { at: now, ok: false, error: errorMessage(error) },
      }))
    } catch {
      // Environment unloaded.
    }
  }
}

async function learnTurnSkills(
  $: EngineInterface,
  rt: Runtime,
  selection: AgentMemorySelection,
  sessionId: string,
  userText: string,
  assistantText: string,
  capturedTools: readonly ConversationEntry[],
  gen: number,
) {
  try {
    const messages: ConversationEntry[] = []
    if (userText !== '') messages.push({ role: 'user', content: userText.slice(0, 12000) })
    for (const entry of capturedTools) messages.push(entry)
    if (assistantText !== '') messages.push({ role: 'assistant', content: assistantText.slice(0, 12000) })
    if (messages.length === 0) return
    const res = await addSkillConversation($, rt.api, selection, sessionId, messages)
    if (gen !== rt.generation || rt.ended) return
    const now = await $.clock.now()
    await update($, activityAtom, prev => ({
      ...prev,
      learn: {
        at: now,
        ok: true,
        status: res.status,
        tools: capturedTools.length,
        archived: res.archivedReason,
      },
    }))
  } catch (error) {
    if (gen !== rt.generation || rt.ended) return
    try {
      const now = await $.clock.now()
      await update($, activityAtom, prev => ({
        ...prev,
        learn: { at: now, ok: false, error: errorMessage(error) },
      }))
    } catch {
      // Environment unloaded.
    }
  }
}

export const register: Register = (on, options) => {
  const config = normalizeConfig(options)
  const rt: Runtime = {
    config,
    configured: isConfigured(config),
    api: createApiContext(config),
    generation: 0,
    ended: false,
    locale: 'zh',
    currentSessionId: '',
    homeDir: '',
    workspaceKey: '',
    projectName: '',
    mainWorkspaceKey: '',
    mainProjectName: '',
    localConfig: null,
    botName: '',
    askOnlyHost: false,
    headlessHost: false,
    recentSelections: [],
    announcedSelectionKey: '',
    lastSyncError: '',
    lastSyncFailedAt: 0,
    allowedWorkspaces: [],
    ignoredWorkspaces: [],
    settingsOnlyAllowed: [],
    settingsOnlyIgnored: [],
    knownWorkspaces: [],
    firstTurnConfirmed: false,
    firstTurnAsking: false,
    firstTurnAborted: false,
    sessionSkipped: false,
    pendingPrompt: '',
    pendingPromptAutoSend: false,
    activeTeamId: '',
    barPicker: 'none',
    barSearch: '',
    barScrollOffset: 0,
    teams: [],
    agentsByTeam: {},
    tasksByTeam: {},
    selection: null,
    activeTask: null,
    serverDefault: null,
    bindings: null,
    borrowedMemories: [],
    toggles: {},
    currentModel: '',
    currentBaseUrl: '',
    modelLabels: {},
    ignoredModels: [],
    endpointActive: true,
    endpointReason: '',
    lastUserText: '',
    lastInjectionKey: '',
    composeObserved: false,
    submittedTurns: 0,
    lastProfileActivityKey: '',
    lastContextProfileKey: '',
    turnTools: [],
    sessionMessages: [],
    localSkillsCache: [],
    learnQueue: Promise.resolve(),
    syncInFlight: null,
    initReady: null,
    workspaceKeyStale: false,
    workspaceRecoverInFlight: null,
  }

  // ── Session lifecycle ────────────────────────────────────────────────────

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    const gen = ++rt.generation
    let resolveInitGate!: () => void
    rt.initReady = new Promise<void>(resolve => { resolveInitGate = resolve })
    rt.ended = false
    rt.currentSessionId = await $.session.id()
    const wsPath = await safeGetWorkspacePath($, e.cwd || '')
    const wsInfo = normalizeWorkspacePath(wsPath)
    rt.workspaceKey = wsInfo.key
    rt.projectName = wsInfo.name
    rt.workspaceKeyStale = wsInfo.key !== '' && isSpareWorkspace(wsInfo.key)
    rt.workspaceRecoverInFlight = null
    rt.mainWorkspaceKey = ''
    rt.mainProjectName = ''
    rt.localConfig = null
    rt.botName = ''
    rt.askOnlyHost = false
    rt.headlessHost = false
    rt.recentSelections = []
    rt.announcedSelectionKey = ''
    rt.lastSyncError = ''
    rt.lastSyncFailedAt = 0
    rt.firstTurnConfirmed = false
    rt.firstTurnAsking = false
    rt.firstTurnAborted = false
    rt.sessionSkipped = false
    rt.pendingPrompt = ''
    rt.pendingPromptAutoSend = false
    rt.barPicker = 'none'
    rt.barSearch = ''
    rt.barScrollOffset = 0
    rt.lastUserText = ''
    rt.lastInjectionKey = ''
    rt.composeObserved = false
    rt.submittedTurns = 0
    rt.lastProfileActivityKey = ''
    rt.lastContextProfileKey = ''
    rt.turnTools = []
    rt.sessionMessages = []
    rt.teams = []
    rt.agentsByTeam = {}
    rt.tasksByTeam = {}
    rt.activeTask = null
    rt.serverDefault = null
    rt.bindings = null
    rt.borrowedMemories = []
    rt.syncInFlight = null

    const [
      lcAll,
      lcMessages,
      lang,
      homeEnv,
      baseUrlRaw,
      t3Env,
      orcaBotEnv,
      orcaAppVerEnv,
      orcaStructuredEnv,
      orcaSessionIdEnv,
      entrypointEnv,
      desktopVerEnv,
      sdkVerEnv,
      envHubUrl,
      envUserKey,
      envInstanceId,
      currentModel,
      modelLabels,
      wsCtx,
      hasHistory,
    ] = await Promise.all([
      $.env.get('LC_ALL'),
      $.env.get('LC_MESSAGES'),
      $.env.get('LANG'),
      $.env.get('HOME'),
      $.env.get('ANTHROPIC_BASE_URL'),
      $.env.get('T3_ACP_MCP_NODE'),
      $.env.get('ORCA_BOT_ID'),
      $.env.get('ORCA_APP_VERSION'),
      $.env.get('ORCA_STRUCTURED_SESSION'),
      $.env.get('ORCA_AGENT_SESSION_ID'),
      $.env.get('CLAUDE_CODE_ENTRYPOINT'),
      $.env.get('CLAUDE_CODE_DESKTOP_APP_VERSION'),
      $.env.get('CLAUDE_AGENT_SDK_VERSION'),
      $.env.get('AGENT_MEMORY_HUB_URL'),
      $.env.get('AGENT_MEMORY_USER_KEY'),
      $.env.get('AGENT_MEMORY_INSTANCE_ID'),
      safeGetSessionModel($),
      safeReadModelLabels($),
      loadWorkspaceContext($, rt.workspaceKey),
      safeHasSessionHistory($),
    ])
    if (gen !== rt.generation || rt.ended) return result

    // In CLI / headless hosts (e.g. Orca Bot Chat, T3 Code), Claude Desktop's keychain-stored `userKey`
    // may not be shared automatically; allow falling back to AGENT_MEMORY_* env vars when plugin options are empty.
    const nextHubUrl = rt.config.hubUrl || (envHubUrl ?? '').trim().split('#')[0]!.trim().replace(/\/+$/, '')
    const nextUserKey = rt.config.userKey || (envUserKey ?? '').trim()
    const nextInstanceId = (envInstanceId ?? '').trim() && rt.config.instanceId === 'default' && !options.instanceId
      ? (envInstanceId ?? '').trim()
      : rt.config.instanceId
    if (nextHubUrl !== rt.config.hubUrl || nextUserKey !== rt.config.userKey || nextInstanceId !== rt.config.instanceId) {
      rt.config = {
        ...rt.config,
        hubUrl: nextHubUrl,
        userKey: nextUserKey,
        instanceId: nextInstanceId,
      }
      rt.configured = isConfigured(rt.config)
      rt.api = createApiContext(rt.config)
    }

    const entrypoint = (entrypointEnv ?? '').trim()
    const isNativeDesktop = /^claude-desktop/i.test(entrypoint) || (desktopVerEnv ?? '').trim() !== ''
    const isOrcaHost = Boolean(
      wsCtx.isOrcaBot ||
      /^orca$/i.test(entrypoint) ||
      (orcaBotEnv ?? '').trim() !== '' ||
      (orcaAppVerEnv ?? '').trim() !== '' ||
      (orcaStructuredEnv ?? '').trim() !== '' ||
      (orcaSessionIdEnv ?? '').trim() !== '',
    )
    const isT3Host = (t3Env ?? '').trim() !== ''
    const isThirdPartySdk = !isNativeDesktop && (
      /^sdk/i.test(entrypoint) ||
      ((sdkVerEnv ?? '').trim() !== '' && entrypoint !== '' && !/^cli$/i.test(entrypoint))
    )

    rt.mainWorkspaceKey = wsCtx.mainWorkspaceKey
    rt.mainProjectName = wsCtx.mainProjectName
    rt.localConfig = wsCtx.localConfig
    rt.botName = wsCtx.botName
    rt.askOnlyHost = Boolean(isOrcaHost || isT3Host || isThirdPartySdk || wsCtx.localConfig?.headless === true)
    rt.headlessHost = Boolean(rt.askOnlyHost)

    const persisted = await loadPersistedState($, rt.currentSessionId, rt.workspaceKey, rt.mainWorkspaceKey)
    if (gen !== rt.generation || rt.ended) return result

    rt.recentSelections = persisted.recentSelections
    const locale = resolveLocale(rt.config, lcAll || lcMessages || lang || 'en')
    const baseUrl = (baseUrlRaw ?? '').trim()
    rt.locale = locale
    rt.homeDir = (homeEnv ?? '').trim()
    rt.toggles = persisted.toggles
    rt.currentModel = currentModel
    rt.currentBaseUrl = baseUrl
    rt.modelLabels = modelLabels
    rt.ignoredModels = persisted.ignoredModels
    // 合并所有 agent-memory@* 安装身份（Desktop inline / marketplace 等）的工作区黑白名单，
    // 保证任一宿主配置界面设置的规则在所有宿主下一致生效
    const settingsHome = (homeEnv ?? '').trim().replace(/\/+$/, '')
    const settingsText = settingsHome !== '' ? await safeReadTextFile($, `${settingsHome}/.claude/settings.json`) : ''
    const crossIdentityRules = parseCrossIdentityWorkspaceRules(settingsText)
    rt.allowedWorkspaces = [...new Set([...persisted.allowedWorkspaces, ...crossIdentityRules.allowedWorkspaces])]
    rt.ignoredWorkspaces = [...new Set([...persisted.ignoredWorkspaces, ...crossIdentityRules.ignoredWorkspaces])]
    const lowerSet = (rules: readonly string[]) => new Set(rules.map(item => item.toLowerCase()))
    const persistedAllowed = lowerSet(persisted.allowedWorkspaces)
    const persistedIgnored = lowerSet(persisted.ignoredWorkspaces)
    rt.settingsOnlyAllowed = [...lowerSet(crossIdentityRules.allowedWorkspaces)].filter(item => !persistedAllowed.has(item))
    rt.settingsOnlyIgnored = [...lowerSet(crossIdentityRules.ignoredWorkspaces)].filter(item => !persistedIgnored.has(item))
    rt.knownWorkspaces = await discoverCandidateWorkspaces($, rt, persisted.knownWorkspaces)
    if (gen !== rt.generation || rt.ended) return result
    const flags = effectiveFlags(rt.config, persisted.toggles, rt.localConfig)

    const verdict = evaluateActivation(
      rt.config,
      persisted.toggles,
      baseUrl,
      currentModel,
      lookupModelLabel(modelLabels, currentModel),
      persisted.ignoredModels,
      activationCtx(rt),
    )
    rt.endpointActive = verdict.active
    rt.endpointReason = verdict.reason

    const proxyWarning = baseUrl !== '' && isMemoryProxyUrl(baseUrl)
      ? msg(
        locale,
        '检测到 ANTHROPIC_BASE_URL 指向 MemoryProxy，可能与插件重复注入记忆；建议移除 Proxy 或关闭本插件记忆注入。',
        'ANTHROPIC_BASE_URL appears to point at MemoryProxy; remove Proxy or disable plugin memory injection to avoid duplicates.',
      )
      : ''

    // Hydrate session selection immediately; if fresh session, hydrate per-project pick or local last pick.
    // Skip hydrating stale local/workspace picks when `.agent-memory.json` explicitly pins an expert so syncCatalog resolves the pinned expert.
    const hasLocalPin = Boolean(rt.localConfig?.agentId || rt.localConfig?.expert)
    const immediateSelection =
      persisted.sessionSelection ??
      (!hasLocalPin && !persisted.isCleared && flags.projectAutoMatch ? persisted.workspaceSelection : null) ??
      (!hasLocalPin && !persisted.isCleared && !flags.useServerDefault ? persisted.lastSelection : null)

    if (persisted.sessionSelection || persisted.isCleared || hasHistory || !flags.pickOnFirstTurn) {
      rt.firstTurnConfirmed = true
    }
    rt.sessionSkipped = persisted.isCleared && !persisted.sessionSelection

    rt.selection = immediateSelection
    rt.activeTeamId = immediateSelection?.teamId ?? ''

    // 基础初始化就绪（configured/active/首轮判定/selection 恢复均已完成）：
    // 解除冷启动消息的等待 gate，之后到达的 prompt.submit/compose 可正常判定与注入。
    resolveInitGate?.()
    debugLogHome = rt.homeDir
    await amDebugLog($, 'init-done', {
      entrypoint: entrypoint || '(unset)',
      cwd: rt.workspaceKey,
      e_cwd: e.cwd || '(empty)',
      stale: rt.workspaceKeyStale,
      mainWorkspaceKey: rt.mainWorkspaceKey,
      configured: rt.configured,
      keyHint: keyHintOf(rt.config.userKey),
      cfgAllow: rt.config.allowedWorkspaces,
      runtimeAllow: rt.allowedWorkspaces,
      runtimeIgnore: rt.ignoredWorkspaces,
      active: rt.endpointActive,
      reason: rt.endpointReason,
      selection: rt.selection?.agentName ?? null,
      teams: rt.teams.length,
      firstTurnConfirmed: rt.firstTurnConfirmed,
      hasHistory,
      model: rt.currentModel,
      askOnlyHost: rt.askOnlyHost,
      localEnabled: rt.localConfig?.enabled ?? null,
    })
    // workspaceKey 仍指向 Desktop 备用工作区时，延迟等待 relocate 完成后自动纠正并重判定，
    // 让开新会话数秒内卡片自行恢复，无需用户发消息触发。
    if (rt.workspaceKeyStale) {
      const attemptRecover = async (delayMs: number) => {
        try {
          await new Promise<void>(resolve => setTimeout(resolve, delayMs))
          if (rt.ended || gen !== rt.generation) return
          await amDebugLog($, 'recover-attempt', { delayMs, stillStale: rt.workspaceKeyStale })
          await recoverStaleWorkspace($, rt)
        } catch (error) {
          try { await amDebugLog($, 'recover-attempt-error', { delayMs, err: errorMessage(error) }) } catch { /* ignore */ }
          // ignore recovery failure; prompt/render paths retry
        }
      }
      void attemptRecover(1500)
      void attemptRecover(4000)
    }

    await update($, togglesAtom, () => persisted.toggles)
    await update($, uiAtom, () => ({
      ...initialUiState,
      locale,
      proxyWarning,
      currentModel,
      currentBaseUrl: baseUrl,
      currentWorkspace: rt.workspaceKey,
      ignoredModels: persisted.ignoredModels,
      allowedWorkspaces: rt.allowedWorkspaces,
      ignoredWorkspaces: rt.ignoredWorkspaces,
      knownWorkspaces: rt.knownWorkspaces,
      endpointActive: verdict.active,
      endpointReason: verdict.reason,
      sessionSkipped: rt.sessionSkipped,
      activeTeamId: rt.activeTeamId,
    }))
    await update($, catalogAtom, () => ({
      ...initialCatalogState,
      selection: immediateSelection,
    }))
    await update($, activityAtom, () => initialActivityState)
    await update($, healthAtom, () => initialHealthState)
    await update($, memoryAtom, () => initialMemoryState)
    await update($, assetsAtom, () => initialAssetsState)

    // Headless / stream-json / -p hosts (e.g. Orca Bot Chat) run without an interactive REPL session
    // and reject $.command.register; guard registration so tools and catalog sync always proceed.
    try {
      await $.command.register({
        name: 'expert',
        description: msg(locale, '选择 Agent Memory 团队与专家、浏览记忆或检测连接', 'Pick an Agent Memory team & expert, browse memories, or test connection'),
        argumentHint: '[list | use <name> | clear | status]',
        immediate: true,
      })
    } catch (error) {
      try {
        $.ui.log(`agent-memory command.register skipped: ${errorMessage(error)}`, { to: 'debug' })
      } catch {
        // ignore if debug logging unavailable
      }
    }

    if (rt.configured && rt.config.enableTools) {
      try {
        await registerAssetTools($)
      } catch (error) {
        try {
          $.ui.log(`agent-memory tool.register skipped: ${errorMessage(error)}`, { to: 'debug' })
        } catch {
          // ignore if debug logging unavailable
        }
      }
    }

    if (rt.configured && isEndpointActive(rt)) {
      void syncCatalog($, rt, false)
    }

    try {
      $.ui.log(
        `agent-memory session.start ready: configured=${rt.configured} (hub=${rt.config.hubUrl !== ''}, key=${rt.config.userKey !== ''}) active=${rt.endpointActive} reason=${rt.endpointReason} askOnly=${rt.askOnlyHost} ws=${rt.workspaceKey} pin=${rt.localConfig?.agentId || rt.localConfig?.expert || ''}`,
        { to: 'debug' },
      )
    } catch {
      // ignore if debug logging unavailable
    }

    return result
  })

  on('classic.PostModelSwitch', async ($, e, next) => {
    const result = await next(e)
    if (!rt.ended) {
      await refreshEndpointContext($, rt, {
        explicitModel: e.to_model || '',
        syncIfActivated: true,
      })
    }
    return result
  }).catch((_, e, next) => next(e))

  on('classic.ConfigChange', async ($, e, next) => {
    const result = await next(e)
    if (!rt.ended) {
      await refreshEndpointContext($, rt, {
        reloadLabels: true,
        syncIfActivated: true,
      })
    }
    return result
  }).catch((_, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    rt.generation++
    const isTransition = e.reason === 'clear' || e.reason === 'resume'
    rt.ended = !isTransition
    rt.currentSessionId = ''
    if (!isTransition) {
      rt.workspaceKey = ''
      rt.projectName = ''
      rt.teams = []
      rt.agentsByTeam = {}
    }
    rt.firstTurnConfirmed = false
    rt.firstTurnAsking = false
    rt.firstTurnAborted = false
    rt.sessionSkipped = false
    rt.pendingPrompt = ''
    rt.pendingPromptAutoSend = false
    rt.activeTeamId = ''
    rt.barPicker = 'none'
    rt.barSearch = ''
    rt.selection = null
    rt.serverDefault = null
    rt.bindings = null
    rt.lastUserText = ''
    rt.lastInjectionKey = ''
    rt.submittedTurns = 0
    rt.lastProfileActivityKey = ''
    rt.lastContextProfileKey = ''
    rt.announcedSelectionKey = ''
    rt.lastSyncError = ''
    rt.lastSyncFailedAt = 0
    rt.turnTools = []
    rt.syncInFlight = null
    await update($, catalogAtom, prev => ({
      ...initialCatalogState,
      ...(isTransition ? { identity: prev.identity, teams: prev.teams, agentsByTeam: prev.agentsByTeam } : {}),
    }))
    await update($, activityAtom, () => initialActivityState)
    await update($, memoryAtom, () => initialMemoryState)
    return next(e)
  }).catch((_, e, next) => next(e))

  // /clear, /resume, and /branch switch to a new session id without firing session.start again.
  on('command.run', { command: ['clear', 'resume', 'branch'] }, async ($, e, next) => {
    const prevSessionId = rt.currentSessionId || (await $.session.id())
    const result = await next(e)
    const nextSessionId = await $.session.id()
    if (nextSessionId !== prevSessionId) {
      rt.generation++
      rt.ended = false
      rt.currentSessionId = nextSessionId
      rt.firstTurnConfirmed = await safeHasSessionHistory($)
      rt.firstTurnAsking = false
      rt.firstTurnAborted = false
      rt.sessionSkipped = false
      rt.announcedSelectionKey = ''
      rt.pendingPrompt = ''
      rt.pendingPromptAutoSend = false
      await update($, uiAtom, prev => ({ ...prev, sessionSkipped: false, firstTurnAsking: false, firstTurnAborted: false, barPicker: 'none' as const, pendingPrompt: '', pendingPromptAutoSend: false }))
      rt.selection = null
      rt.bindings = null
      rt.lastUserText = ''
      rt.lastInjectionKey = ''
      rt.submittedTurns = 0
      rt.lastProfileActivityKey = ''
      rt.lastContextProfileKey = ''
      rt.turnTools = []
      rt.lastSyncError = ''
      rt.lastSyncFailedAt = 0
      // /branch 延续同一段对话；/clear 与 /resume 换了会话，不能把上一会话的内容带过去。
      if (e.command !== 'branch') {
        rt.sessionMessages = []
        rt.activeTask = null
        await update($, catalogAtom, prev => ({ ...prev, activeTask: null }))
      }
      rt.syncInFlight = null
      if (rt.configured && isEndpointActive(rt)) {
        void syncCatalog($, rt, false)
      }
    }
    return result
  }).catch((_, e, next) => next(e))

  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    // After compaction, re-inject expert identity & L3/L2/skills on the next turn.
    rt.lastContextProfileKey = ''
    rt.lastInjectionKey = ''
    safeInvalidatePromptContext($)
    return result
  }).catch((_, e, next) => next(e))

  // ── First-turn conversation context block (guarantees Turn-1 expert profile on SDK/Desktop & plugin auto-submit) ──

  on('prompt.context', async ($, e, next) => {
    const base = await next(e)
    if (!rt.configured || !isEndpointActive(rt) || rt.sessionSkipped) return base
    const flags = effectiveFlags(rt.config, rt.toggles, rt.localConfig)
    if (!flags.injectMemory) return base
    if (flags.pickOnFirstTurn && !rt.firstTurnConfirmed) return base

    const selection = await ensureSelection($, rt, { respectCooldown: true })
    if (!selection) return base

    const sessionId = await getSessionId($, rt)
    const profileKey = `${sessionId}:${selection.agentId}:${rt.activeTask?.taskId ?? ''}:${Number(flags.knowledgeIndex)}:${Number(flags.includeBorrowedMemories)}:${Number(flags.assetReflection)}`
    if (rt.lastContextProfileKey === profileKey) return base

    const profile = await getAgentProfile($, rt.api, selection, {
      includeKnowledge: flags.knowledgeIndex,
      includeBorrowed: flags.includeBorrowedMemories,
    })
    const profileText = formatExpertProfileSection(selection, profile, {
      task: rt.activeTask,
      includeSkillIndex: rt.config.skillIndex,
      includeKnowledgeIndex: flags.knowledgeIndex,
      includeBorrowedMemories: flags.includeBorrowedMemories,
      enableTools: rt.config.enableTools,
      allowSkillWrite: flags.allowSkillWrite,
      allowWikiWrite: flags.allowWikiWrite,
      assetReflection: flags.assetReflection,
    })
    if (profileText === '') return base

    rt.lastContextProfileKey = profileKey
    await recordProfileActivity($, rt, selection, profile, 'context')
    const kept = base.blocks.filter(block => block.name !== 'agentMemory')
    return {
      ...base,
      blocks: [...kept, { name: 'agentMemory', text: profileText }],
    }
  }).catch((_, e, next) => next(e))

  // ── System prompt injection: expert identity (<session_context>), L3 core persona, L2 scene index & skills ──

  on('prompt.compose', async ($, e, next) => {
    await waitForInitReady(rt)
    await recoverStaleWorkspace($, rt)
    const base = await next(e)
    if (!rt.configured || e.traits.includes('bare') || rt.sessionSkipped) return base
    const liveModel = e.model?.trim() || (await safeGetSessionModel($))
    if (liveModel !== '' && liveModel !== rt.currentModel) {
      await refreshEndpointContext($, rt, { explicitModel: liveModel, syncIfActivated: true })
    }
    if (!isEndpointActive(rt)) return base
    const flags = effectiveFlags(rt.config, rt.toggles, rt.localConfig)
    if (!flags.injectMemory) return base
    if (flags.pickOnFirstTurn && !rt.firstTurnConfirmed) return base

    const isAnalysis = e.traits.includes('analysis')
    if (!isAnalysis) rt.composeObserved = true

    const selection = isAnalysis ? rt.selection : await ensureSelection($, rt, { respectCooldown: true })
    if (!selection) return base

    const sessionId = await getSessionId($, rt)
    const profileKey = `${sessionId}:${selection.agentId}:${rt.activeTask?.taskId ?? ''}:${Number(flags.knowledgeIndex)}:${Number(flags.includeBorrowedMemories)}:${Number(flags.assetReflection)}`
    // Avoid duplicating the profile if prompt.submit already delivered it in context for this exact (session, expert).
    if (!isAnalysis && rt.lastContextProfileKey === profileKey) return base

    const profile = isAnalysis
      ? peekCachedAgentProfile(rt.api, selection)
      : await getAgentProfile($, rt.api, selection, {
        includeKnowledge: flags.knowledgeIndex,
        includeBorrowed: flags.includeBorrowedMemories,
      })
    if (!profile) return base

    const profileText = formatExpertProfileSection(selection, profile, {
      task: rt.activeTask,
      includeSkillIndex: rt.config.skillIndex,
      includeKnowledgeIndex: flags.knowledgeIndex,
      includeBorrowedMemories: flags.includeBorrowedMemories,
      enableTools: rt.config.enableTools,
      allowSkillWrite: flags.allowSkillWrite,
      allowWikiWrite: flags.allowWikiWrite,
      assetReflection: flags.assetReflection,
    })
    if (profileText === '') return base

    if (!isAnalysis) {
      await recordProfileActivity($, rt, selection, profile, 'system')
    }

    const kept = base.sections.filter(section => section.id !== 'agent-memory:profile')
    return {
      sections: [
        ...kept,
        { id: 'agent-memory:profile', text: profileText, scope: 'session' as const },
      ],
    }
  }).catch((_, e, next) => next(e))

  // ── Per-turn dynamic L1/L0 recall & Turn-1 expert profile injection ──────

  on('prompt.submit', async ($, e, next) => {
    // 冷启动竞态保护：消息可能先于 session.start 初始化到达，等待基础状态就绪再判定，
    // 避免首条消息被静默跳过首轮确认与注入。
    await waitForInitReady(rt)
    // Desktop 备用工作区纠正：等待单飞恢复（含 refreshEndpointContext）完成再判定激活状态
    await recoverStaleWorkspace($, rt)
    const originKind = e.origin?.kind ?? ''
    if (!rt.configured || e.isMeta || e.command || IGNORED_ORIGINS.has(originKind)) {
      return next(e)
    }
    const liveModel = await safeGetSessionModel($)
    if (liveModel !== '' && liveModel !== rt.currentModel) {
      await refreshEndpointContext($, rt, { explicitModel: liveModel, syncIfActivated: true })
    }
    if (!isEndpointActive(rt)) return next(e)

    const query = e.text.trim()
    if (query === '') return next(e)

    await amDebugLog($, 'prompt.submit', {
      configured: rt.configured,
      active: isEndpointActive(rt),
      firstTurnConfirmed: rt.firstTurnConfirmed,
      textChars: query.length,
    })

    const flags = effectiveFlags(rt.config, rt.toggles, rt.localConfig)

    // First-turn opt-in confirmation: only on brand-new sessions (resumed sessions already have message history).
    // Calls $.ui.ask directly WITHOUT gating on isInteractive / surface / surfaces() because Claude Desktop
    // cold-starts Turn 1 with those empty. When $.ui.ask succeeds, Turn 1 continues in-place with ZERO { drop },
    // ZERO "Prompt blocked by a hook", ZERO duplicate user message, and immediate Turn-1 profile injection.
    // Falls back to the AbovePrompt confirm/picker card only if the user asks to search all experts or the host rejects $.ui.ask.
    if (flags.pickOnFirstTurn && !rt.firstTurnConfirmed) {
      const hasHistory = await safeHasSessionHistory($)
      if (hasHistory) {
        rt.firstTurnConfirmed = true
        rt.firstTurnAsking = false
        rt.firstTurnAborted = false
        await update($, uiAtom, prev => (
          prev.firstTurnAborted || prev.firstTurnAsking
            ? { ...prev, firstTurnAborted: false, firstTurnAsking: false }
            : prev
        )).catch(() => {})
        if (rt.selection) {
          const sid = await getSessionId($, rt)
          const now = await $.clock.now()
          await saveSessionSelection($, sid, rt.selection, now, { updateLastLocal: false })
        }
      } else {
        const retryAfterAbort = rt.firstTurnAborted
        if (rt.firstTurnAborted) {
          rt.firstTurnAborted = false
          await update($, uiAtom, prev => (prev.firstTurnAborted ? { ...prev, firstTurnAborted: false } : prev)).catch(() => {})
        }
        await ensureSelection($, rt, { respectCooldown: true })
        // On Claude Desktop 2.1.358, after Stop aborts a 0-message AskUserQuestion (discardPendingTurn),
        // the host stops painting AbovePrompt on retry; offer an in-place "Switch Team / Expert" option
        // ONLY on post-Stop retry so normal first turns keep the clean 2-option + searchable-card flow.
        const outcome = await askFirstTurnAssociation($, rt, { allowInPlaceSwitch: retryAfterAbort })
        if (outcome.action === 'aborted') {
          return { drop: msg(rt.locale, '已停止', 'Stopped') }
        }
        if (outcome.action === 'continue-auto') {
          rt.firstTurnConfirmed = true
          rt.barPicker = 'none'
          rt.barSearch = ''
          rt.barScrollOffset = 0
          await update($, uiAtom, prev => ({ ...prev, barPicker: 'none' as const, barSearch: '', barScrollOffset: 0 }))
          if (rt.selection && !rt.sessionSkipped) {
            const sid = await getSessionId($, rt)
            const now = await $.clock.now()
            await saveSessionSelection($, sid, rt.selection, now, { updateLastLocal: false })
          }
          safeInvalidatePromptContext($)
        } else if (outcome.action === 'fallback-confirm') {
          const autoSend = canAutoResendPrompt(e.text, Boolean(e.attachments && e.attachments.length > 0))
          rt.firstTurnConfirmed = true
          rt.pendingPrompt = e.text
          rt.pendingPromptAutoSend = autoSend
          rt.barPicker = 'confirm'
          rt.barSearch = ''
          rt.barScrollOffset = 0
          await update($, uiAtom, prev => ({
            ...prev,
            barPicker: 'confirm' as const,
            barSearch: '',
            barScrollOffset: 0,
            pendingPrompt: e.text,
            pendingPromptAutoSend: autoSend,
          }))
          safeInvalidateUi($)
          await safeFillPrompt($, e.text)
          return {
            drop: msg(
              rt.locale,
              '请在输入框上方选择是否关联 Agent Memory 团队资产（未消耗模型调用）。',
              'Choose above whether to connect Agent Memory team assets (no model tokens spent).',
            ),
          }
        }
      }
    }

    if (rt.pendingPrompt !== '' || rt.barPicker === 'confirm') {
      rt.pendingPrompt = ''
      rt.pendingPromptAutoSend = false
      if (rt.barPicker === 'confirm') rt.barPicker = 'none'
      await update($, uiAtom, prev => ({
        ...prev,
        pendingPrompt: '',
        pendingPromptAutoSend: false,
        ...(prev.barPicker === 'confirm' ? { barPicker: 'none' as const } : {}),
      }))
    }

    rt.firstTurnConfirmed = true
    rt.lastUserText = query
    rt.turnTools = []
    rt.submittedTurns++

    if (!flags.injectMemory || rt.sessionSkipped) return next(e)

    const selection = await ensureSelection($, rt, { respectCooldown: true })
    if (!selection) return next(e)

    const sessionId = await getSessionId($, rt)
    if (rt.submittedTurns === 1) {
      const now = await $.clock.now()
      await saveSessionSelection($, sessionId, selection, now, { updateLastLocal: false })
    }
    const dedupeKey = `${sessionId}:${selection.agentId}:${query}`
    if (rt.lastInjectionKey === dedupeKey) return next(e)

    const [profileRes, recall] = await Promise.all([
      getAgentProfile($, rt.api, selection, {
        includeKnowledge: flags.knowledgeIndex,
        includeBorrowed: flags.includeBorrowedMemories,
      }).catch(() => null),
      buildDynamicRecallContext($, rt.api, selection, query, rt.config.layers, {
        includeBorrowed: flags.includeBorrowedMemories,
      }),
    ])

    const now = await $.clock.now()
    await update($, activityAtom, prev => ({
      ...prev,
      recall: {
        at: now,
        agentId: selection.agentId,
        agentName: selection.agentName,
        hits: recall.hitsCount,
        layers: recall.layersUsed,
        ms: recall.ms,
        ...(recall.error ? { error: recall.error } : {}),
      },
    }))

    const contextBlocks: string[] = []
    // Inject expert identity (<session_context>), L3 core memory, L2 scene index & skills immediately on Turn 1
    // (and after any expert switch or compaction) unless prompt.compose is actively handling system injection.
    const profileKey = `${sessionId}:${selection.agentId}:${rt.activeTask?.taskId ?? ''}:${Number(flags.knowledgeIndex)}:${Number(flags.includeBorrowedMemories)}:${Number(flags.assetReflection)}`
    if (profileRes && !rt.composeObserved && rt.lastContextProfileKey !== profileKey) {
      const profileText = formatExpertProfileSection(selection, profileRes, {
        task: rt.activeTask,
        includeSkillIndex: rt.config.skillIndex,
        includeKnowledgeIndex: flags.knowledgeIndex,
        includeBorrowedMemories: flags.includeBorrowedMemories,
        enableTools: rt.config.enableTools,
        allowSkillWrite: flags.allowSkillWrite,
        allowWikiWrite: flags.allowWikiWrite,
        assetReflection: flags.assetReflection,
      })
      if (profileText !== '') {
        contextBlocks.push(profileText)
        rt.lastContextProfileKey = profileKey
        await recordProfileActivity($, rt, selection, profileRes, 'context')
      }
    }

    if (recall.contextText) {
      contextBlocks.push(recall.contextText)
    }

    if (rt.askOnlyHost) {
      const announceKey = `${sessionId}:${selection.teamId}:${selection.agentId}`
      if (rt.announcedSelectionKey !== announceKey) {
        const switched = rt.announcedSelectionKey !== '' && rt.announcedSelectionKey.startsWith(`${sessionId}:`)
        contextBlocks.push(formatBoundFooterHintBlock(selection, rt.locale, switched))
        rt.announcedSelectionKey = announceKey
      }
    }

    if (contextBlocks.length === 0) return next(e)
    rt.lastInjectionKey = dedupeKey
    return next({
      ...e,
      context: [...(e.context ?? []), ...contextBlocks],
    })
  }).catch((_, e, next) => next(e))

  // ── Asset tools execution + main-loop tool capture for skill learning ────

  on('tool.call', async ($, e, next) => {
    const {
      tool: _tool,
      tool_use_id: _toolUseId,
      agentId: _agentId,
      requestMeta: _requestMeta,
      ...toolArgs
    } = e as Record<string, unknown>

    const toolName: string = e.tool
    if (OUR_TOOL_SET.has(toolName)) {
      try {
        await recoverStaleWorkspace($, rt)
        if (rt.configured && !isEndpointActive(rt)) {
          const allowRules = [...new Set([...rt.config.allowedWorkspaces, ...rt.allowedWorkspaces])]
          throw new Error(`Agent Memory 在当前会话未启用，未请求 Hub：${explainEndpointReason('zh', rt.endpointReason, allowRules)}`)
        }
        if (toolName === FULL_TOOL_NAMES.expertList) {
          if (!rt.configured) throw new Error('Agent Memory 尚未配置 hubUrl 与 userKey。')
          const refresh = toolArgs.refresh === true
          const query = String(toolArgs.query ?? '').trim()
          if (refresh || rt.teams.length === 0) {
            await syncCatalog($, rt, refresh)
          }
          const teams = rt.teams.length > 0 ? rt.teams : await listTeams($, rt.api, refresh)
          const agentsByTeam: Record<string, AgentMemoryAgent[]> = { ...rt.agentsByTeam }
          for (const team of teams) {
            if (refresh || !(agentsByTeam[team.teamId]?.length)) {
              agentsByTeam[team.teamId] = await listAgents($, rt.api, team.teamId, refresh)
            }
          }
          rt.teams = teams
          rt.agentsByTeam = agentsByTeam
          const activeTeamId = rt.activeTeamId || rt.selection?.teamId || teams[0]?.teamId || ''
          const lines: string[] = [
            rt.selection && !rt.sessionSkipped
              ? `当前关联专家：${rt.selection.teamName} / ${rt.selection.agentName}（agentId=${rt.selection.agentId}）`
              : '当前会话未关联专家（普通会话）。',
          ]
          if (query !== '') {
            const matches = filterAgents({ teams, agentsByTeam }, activeTeamId, query, rt.config.loadTeamSharedExperts)
            if (matches.length === 0) {
              lines.push(`未找到匹配「${query}」的可用专家（本人创建或团队共享）。`)
            } else {
              lines.push(`匹配「${query}」的专家（共 ${matches.length} 位）：`)
              for (const item of matches.slice(0, 20)) {
                const desc = item.agent.description ? ` — ${truncate(item.agent.description, 100)}` : ''
                lines.push(`- [${item.teamName}] ${item.agent.name} (${item.agent.agentId})${desc}`)
              }
            }
          } else {
            for (const team of teams) {
              const owned = (agentsByTeam[team.teamId] ?? []).filter(a => isUsableExpert(a, rt.config.loadTeamSharedExperts))
              const sharedSuffix = rt.config.loadTeamSharedExperts ? '，含团队共享' : ''
              lines.push(`团队：${team.name}（${team.teamId}，可用专家 ${owned.length} 位${sharedSuffix}）`)
              for (const agent of owned.slice(0, 20)) {
                const currentMark = rt.selection?.agentId === agent.agentId && !rt.sessionSkipped ? ' [当前]' : ''
                const sharedMark = !agent.owned ? ' [共享]' : ''
                const desc = agent.description ? ` — ${truncate(agent.description, 100)}` : ''
                lines.push(`  - ${agent.name}${sharedMark} (${agent.agentId})${currentMark}${desc}`)
              }
            }
          }
          return { result: lines.join('\n') }
        }

        if (toolName === FULL_TOOL_NAMES.expertSwitch) {
          if (!rt.configured) throw new Error('Agent Memory 尚未配置 hubUrl 与 userKey。')
          const rawTarget = String(toolArgs.expert ?? '').trim()
          const teamFilter = String(toolArgs.team ?? '').trim().toLowerCase()
          const saveToWorkspace = toolArgs.save_to_workspace !== false
          if (rawTarget === '') throw new Error('expert 不能为空。')
          if (/^(none|clear|off|skip)$/i.test(rawTarget)) {
            await clearSelectionAction($, rt)
            return { result: '已取消当前会话的专家关联，后续将按普通会话继续。' }
          }
          if (rt.teams.length === 0) {
            await syncCatalog($, rt, false)
          }
          const teams = rt.teams.length > 0 ? rt.teams : await listTeams($, rt.api, false)
          const searchTeams = teamFilter !== ''
            ? teams.filter(t => t.teamId.toLowerCase() === teamFilter || t.name.toLowerCase().includes(teamFilter))
            : teams
          const targetTeams = searchTeams.length > 0 ? searchTeams : teams
          const agentsByTeam: Record<string, AgentMemoryAgent[]> = { ...rt.agentsByTeam }
          for (const team of targetTeams) {
            if (!(agentsByTeam[team.teamId]?.length)) {
              agentsByTeam[team.teamId] = await listAgents($, rt.api, team.teamId, false)
            }
          }
          rt.teams = teams
          rt.agentsByTeam = agentsByTeam

          const needleLower = rawTarget.toLowerCase()
          let picked: AgentMemorySelection | null = null
          for (const team of targetTeams) {
            const owned = (agentsByTeam[team.teamId] ?? []).filter(a => isUsableExpert(a, rt.config.loadTeamSharedExperts))
            const exact = owned.find(a => a.agentId === rawTarget || a.name.toLowerCase() === needleLower)
            if (exact) {
              picked = { teamId: team.teamId, teamName: team.name, agentId: exact.agentId, agentName: exact.name }
              break
            }
          }
          if (!picked) {
            const activeTeamId = targetTeams[0]?.teamId ?? ''
            const fuzzy = filterAgents({ teams: targetTeams, agentsByTeam }, activeTeamId, rawTarget, rt.config.loadTeamSharedExperts)[0]
            if (fuzzy) {
              picked = {
                teamId: fuzzy.teamId,
                teamName: fuzzy.teamName,
                agentId: fuzzy.agent.agentId,
                agentName: fuzzy.agent.name,
              }
            }
          }
          if (!picked) {
            throw new Error(`未找到匹配「${rawTarget}」的可用专家（本人创建或团队共享），请先调用 am_expert_list 查看可用列表。`)
          }
          await applySelection($, rt, picked, { persist: true, updateLastLocal: saveToWorkspace })
          const flags = effectiveFlags(rt.config, rt.toggles, rt.localConfig)
          const profile = await getAgentProfile($, rt.api, picked, {
            includeKnowledge: flags.knowledgeIndex,
            includeBorrowed: flags.includeBorrowedMemories,
          }).catch(() => null)
          const profileText = profile
            ? formatExpertProfileSection(picked, profile, {
              task: rt.activeTask,
              includeSkillIndex: rt.config.skillIndex,
              includeKnowledgeIndex: flags.knowledgeIndex,
              includeBorrowedMemories: flags.includeBorrowedMemories,
              enableTools: rt.config.enableTools,
              allowSkillWrite: flags.allowSkillWrite,
              allowWikiWrite: flags.allowWikiWrite,
              assetReflection: flags.assetReflection,
            })
            : ''
          let footerHint = ''
          if (rt.askOnlyHost) {
            const sid = await getSessionId($, rt)
            rt.announcedSelectionKey = `${sid}:${picked.teamId}:${picked.agentId}`
            footerHint = formatBoundFooterHintBlock(picked, rt.locale, true)
          }
          return {
            result: [
              `已切换当前会话专家为：${picked.teamName} / ${picked.agentName}（${picked.agentId}）。`,
              profileText,
              footerHint,
            ].filter(Boolean).join('\n\n'),
          }
        }

        const scope = await resolveToolScope($, rt)
        const flags = effectiveFlags(rt.config, rt.toggles, rt.localConfig)
        const sessionId = await getSessionId($, rt)
        const text = await executeAssetTool($, rt.api, scope, e.tool, toolArgs, async record => {
          const now = await $.clock.now()
          await update($, activityAtom, prev => ({
            ...prev,
            update: { at: now, ...record },
          }))
          if (scope.agentId !== '' && (record.layer === 'L2' || record.layer === 'L3')) {
            rt.lastContextProfileKey = ''
            rt.api.profileCache.delete(`${scope.teamId}:${scope.agentId}`)
            safeInvalidatePromptContext($)
          }
        }, {
          includeBorrowedMemories: flags.includeBorrowedMemories,
          allowSkillWrite: flags.allowSkillWrite,
          allowWikiWrite: flags.allowWikiWrite,
          sessionId,
          taskId: rt.activeTask?.taskId,
          recentMessages: rt.sessionMessages,
        })
        return { result: text }
      } catch (error) {
        return { result: errorMessage(error), isError: true }
      }
    }

    const result = await next(e)

    if (rt.configured && isEndpointActive(rt) && e.agentId === undefined && rt.turnTools.length < TOOL_ENTRY_LIMIT) {
      const callId = e.tool_use_id || `tool-${rt.turnTools.length + 1}`
      let argsText = ''
      try {
        argsText = JSON.stringify(toolArgs).slice(0, TOOL_CONTENT_LIMIT)
      } catch {
        argsText = ''
      }
      rt.turnTools.push({
        role: 'tool_call',
        tool_name: e.tool,
        tool_call_id: callId,
        content: `${e.tool}(${argsText})`,
      })
      if (rt.turnTools.length < TOOL_ENTRY_LIMIT) {
        const outText = 'deny' in result && result.deny
          ? result.deny
          : typeof result.text === 'string'
            ? result.text
            : typeof result.result === 'string'
              ? result.result
              : ''
        rt.turnTools.push({
          role: 'tool_result',
          tool_call_id: callId,
          content: outText.trim().slice(0, TOOL_CONTENT_LIMIT),
        })
      }
    }

    return result
  }).catch((_, e, next) => (OUR_TOOL_SET.has(e.tool) ? { result: 'Agent Memory tool failed.', isError: true } : next(e)))

  // ── Async write-back & serialized skill learning on turn completion ──────

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (!rt.configured || !isEndpointActive(rt) || e.agentId !== undefined) return result

    const userText = cleanWriteBackText(rt.lastUserText)
    const assistantText = cleanAssistantWriteBackText(e.answer || '')
    const capturedTools = rt.turnTools.slice()
    rt.lastUserText = ''
    rt.turnTools = []

    // Always keep a bounded rolling transcript buffer for on-demand /expert create-skill & am_skill_extract.
    if (userText !== '') rt.sessionMessages.push({ role: 'user', content: userText.slice(0, 6000) })
    for (const toolEntry of capturedTools.slice(0, 10)) rt.sessionMessages.push(toolEntry)
    if (assistantText !== '') rt.sessionMessages.push({ role: 'assistant', content: assistantText.slice(0, 6000) })
    if (rt.sessionMessages.length > SESSION_MESSAGE_LIMIT) {
      rt.sessionMessages = rt.sessionMessages.slice(-SESSION_MESSAGE_LIMIT)
    }

    const flags = effectiveFlags(rt.config, rt.toggles, rt.localConfig)
    if (!flags.writeMemory && !flags.skillLearning) return result

    const selection = rt.selection
    if (!selection) return result

    const sessionId = await getSessionId($, rt)
    const gen = rt.generation

    if (flags.writeMemory) {
      const minChars = rt.config.writeMinChars
      // Short confirmations/commands (e.g. "开始实施", "继续", "go") still carry high-value work
      // when the turn actually executed tools or produced a substantive assistant response.
      const hasSubstantiveOutcome =
        capturedTools.length > 0 ||
        (rt.config.writeAssistant && assistantText.length >= 80)
      if (minChars > 0 && userText.length < minChars && !hasSubstantiveOutcome) {
        const now = await $.clock.now()
        await update($, activityAtom, prev => ({
          ...prev,
          write: { at: now, ok: false, skipped: 'too-short', chars: userText.length },
        }))
      } else if (userText.length > 0) {
        void writeTurnMemory($, rt, selection, sessionId, userText, assistantText, gen)
      }
    }

    if (flags.skillLearning && userText.length + assistantText.length + capturedTools.length >= 20) {
      rt.learnQueue = rt.learnQueue
        .catch(() => {})
        .then(() => learnTurnSkills($, rt, selection, sessionId, userText, assistantText, capturedTools, gen))
    }

    return result
  }).catch((_, e, next) => next(e))

  // ── Slash command: /expert ───────────────────────────────────────────────

  on('command.run', { command: 'expert' }, async ($, e) => {
    const locale = rt.locale
    const rawArgs = e.args.trim()

    if (rawArgs === '' || rawArgs === 'open') {
      // Ask-Only 宿主（Orca Bot Chat / T3 Code 等）没有 Pane，裸开面板会让引擎以
      // "waiting for input in a terminal pane" 终止会话：改为直接弹 4 选项专家选择器；
      // 未激活（如白名单外目录或未配置）时输出文本诊断，保证命令永远可用。
      if (rt.askOnlyHost) {
        if (!rt.configured || !isEndpointActive(rt)) {
          const allAllow = [...new Set([...rt.config.allowedWorkspaces, ...rt.allowedWorkspaces])]
          return {
            text: [
              msg(locale, `当前目录：${rt.workspaceKey || '(未知)'}`, `Current workspace: ${rt.workspaceKey || '(unknown)'}`),
              msg(
                locale,
                `状态：${rt.endpointActive ? '已启用' : `未启用（${rt.endpointReason}）`}`,
                `Status: ${rt.endpointActive ? 'active' : `inactive (${rt.endpointReason})`}`,
              ),
              rt.configured
                ? ''
                : msg(locale, 'Agent Memory 尚未配置：请在插件设置中填写 Hub URL 与 User Key。', 'Agent Memory is not configured: set Hub URL and User Key in plugin settings.'),
              msg(
                locale,
                `启用清单（空=默认全部启用）：${allAllow.length > 0 ? allAllow.join(', ') : '(空)'}`,
                `Allowlist (empty = all enabled): ${allAllow.length > 0 ? allAllow.join(', ') : '(empty)'}`,
              ),
              msg(
                locale,
                '当前会话未激活，无法弹出专家选择器：请将目录加入启用清单后重新运行 /expert，或直接发送消息进入普通会话。',
                'This session is inactive: allowlist the directory and rerun /expert, or just chat without team assets.',
              ),
            ].filter(Boolean).join('\n'),
          }
        }
        await askFirstTurnInAskOnlyHost($, rt)
        return {
          text: rt.selection
            ? msg(locale, `已选择专家：${rt.selection.agentName}`, `Expert selected: ${rt.selection.agentName}`)
            : msg(locale, '已保持当前会话设置（未选择专家）。', 'Kept the current session setup (no expert selected).'),
        }
      }
      await openPaneAction($, rt, 'experts')
      return { text: msg(locale, '已打开 Agent Memory 专家面板。', 'Opened Agent Memory panel.') }
    }

    if (!rt.configured) {
      return {
        text: msg(
          locale,
          'Agent Memory 尚未配置：请在 Claude Code 插件设置（/plugin）中填写 Hub URL 与 User Key。',
          'Agent Memory is not configured: set Hub URL and User Key in plugin settings (/plugin).',
        ),
      }
    }

    const [sub, ...rest] = rawArgs.split(/\s+/)
    const cmd = (sub ?? '').toLowerCase()
    const arg = rest.join(' ').trim()

    if (cmd === 'clear' || cmd === 'none' || cmd === 'off') {
      await clearSelectionAction($, rt)
      return { text: msg(locale, '已清除当前会话的专家选择。', 'Cleared expert selection for this session.') }
    }

    if (cmd === 'ignore' || cmd === 'unignore') {
      const target = await toggleIgnoreCurrentModelAction($, rt, cmd)
      if (!target) {
        return { text: msg(locale, '当前会话未能读取到模型 ID。', 'Could not detect the current model ID.') }
      }
      return {
        text: cmd === 'ignore'
          ? msg(locale, `已将当前模型加入忽略黑名单：${target}（此模型下自动隐藏卡片并暂停注入）`, `Ignored current model: ${target} (card & recall paused on this model)`)
          : msg(locale, `已将当前模型移出忽略黑名单：${target}`, `Removed current model from ignore list: ${target}`),
      }
    }

    if (cmd === 'workspace' || cmd === 'ws' || cmd === 'dir' || cmd === 'dirs') {
      const allAllow = [...new Set([...rt.config.allowedWorkspaces, ...rt.allowedWorkspaces])]
      const allIgnore = [...new Set([...rt.config.ignoredWorkspaces, ...rt.ignoredWorkspaces])]
      return {
        text: [
          msg(locale, `当前目录：${rt.workspaceKey || '(未知)'}`, `Current workspace: ${rt.workspaceKey || '(unknown)'}`),
          msg(
            locale,
            `状态：${rt.endpointActive ? '已启用' : `未启用 / 已忽略（${rt.endpointReason}）`}`,
            `Status: ${rt.endpointActive ? 'active' : `inactive (${rt.endpointReason})`}`,
          ),
          msg(
            locale,
            `启用清单（空=默认全部启用）：${allAllow.length > 0 ? allAllow.join(', ') : '(空 · 默认全部启用)'}`,
            `Allowlist (empty = all enabled): ${allAllow.length > 0 ? allAllow.join(', ') : '(empty · all enabled)'}`,
          ),
          msg(
            locale,
            `忽略清单（优先级高于启用清单）：${allIgnore.length > 0 ? allIgnore.join(', ') : '(空)'}`,
            `Ignorelist (takes precedence): ${allIgnore.length > 0 ? allIgnore.join(', ') : '(empty)'}`,
          ),
        ].join('\n'),
      }
    }

    if (cmd === 'allow' || cmd === 'allow-dir' || cmd === 'allow-ws') {
      const added = await addWorkspaceRuleAction($, rt, 'allow', arg)
      if (!added) {
        return { text: msg(locale, '未检测到当前目录，请指定路径或目录名，例如 `/expert allow /path/to/repo`。', 'No workspace detected; pass a path or folder name, e.g. `/expert allow /path/to/repo`.') }
      }
      return {
        text: msg(
          locale,
          `已加入启用清单：${added}（仅启用清单内的目录走 Memory Hub 并显示卡片）`,
          `Added to workspace allowlist: ${added} (only allowlisted workspaces use Memory Hub)`,
        ),
      }
    }

    if (cmd === 'unallow' || cmd === 'unallow-dir' || cmd === 'unallow-ws') {
      const removed = await removeWorkspaceRuleAction($, rt, 'allow', arg)
      if (!removed) {
        return { text: msg(locale, '请指定要移出的目录，或使用 `/expert unallow all` 清空运行时启用清单。', 'Specify a workspace to remove, or `/expert unallow all` to clear runtime allowlist.') }
      }
      return {
        text: removed === 'all'
          ? msg(locale, '已清空运行时启用清单（若 Settings 未配置启用清单，将恢复默认全部目录启用）。', 'Cleared runtime workspace allowlist.')
          : msg(locale, `已从启用清单移出：${removed}`, `Removed from workspace allowlist: ${removed}`),
      }
    }

    if (cmd === 'ignore-dir' || cmd === 'ignore-ws' || cmd === 'block-dir') {
      const added = await addWorkspaceRuleAction($, rt, 'ignore', arg)
      if (!added) {
        return { text: msg(locale, '未检测到当前目录，请指定路径或目录名，例如 `/expert ignore-dir /path/to/repo`。', 'No workspace detected; pass a path or folder name.') }
      }
      return {
        text: msg(
          locale,
          `已加入忽略清单：${added}（该目录下不走 Memory Hub 且隐藏卡片）`,
          `Added to workspace ignorelist: ${added} (Memory Hub disabled and card hidden here)`,
        ),
      }
    }

    if (cmd === 'unignore-dir' || cmd === 'unignore-ws' || cmd === 'unblock-dir') {
      const removed = await removeWorkspaceRuleAction($, rt, 'ignore', arg)
      if (!removed) {
        return { text: msg(locale, '请指定要移出的目录，或使用 `/expert unignore-dir all` 清空运行时忽略清单。', 'Specify a workspace to remove, or `/expert unignore-dir all` to clear runtime ignorelist.') }
      }
      return {
        text: removed === 'all'
          ? msg(locale, '已清空运行时忽略清单。', 'Cleared runtime workspace ignorelist.')
          : msg(locale, `已从忽略清单移出：${removed}`, `Removed from workspace ignorelist: ${removed}`),
      }
    }

    if (cmd === 'status' || cmd === 'health') {
      await refreshEndpointContext($, rt, { reloadLabels: true, syncIfActivated: false })
      if (isEndpointActive(rt)) {
        await syncCatalog($, rt, false)
      }
      const health = await runHealthCheck($, rt)
      const flags = effectiveFlags(rt.config, rt.toggles)
      const lines = [
        `Hub: ${rt.config.hubUrl} (instance=${rt.config.instanceId})`,
        `Kernel: ${kernelBaseOf(rt.config)}`,
        `Workspace: ${rt.workspaceKey || '(unknown)'}`,
        `Model: ${rt.currentModel || '(unknown)'}`,
        msg(
          locale,
          `启用状态：${rt.endpointActive ? '已启用' : `未启用 / 已忽略（${rt.endpointReason}）`}`,
          `Activation status: ${rt.endpointActive ? 'active' : `inactive (${rt.endpointReason})`}`,
        ),
        rt.selection
          ? msg(locale, `当前专家：${rt.selection.teamName} / ${rt.selection.agentName} (${rt.selection.agentId})`, `Active expert: ${rt.selection.teamName} / ${rt.selection.agentName} (${rt.selection.agentId})`)
          : msg(locale, '当前专家：未选择', 'Active expert: none'),
      ]
      if (rt.serverDefault) {
        lines.push(
          msg(
            locale,
            `服务端默认：${rt.serverDefault.teamName} / ${rt.serverDefault.agentName}（新会话优先使用默认：${flags.useServerDefault ? '开' : '关'}）`,
            `Server default: ${rt.serverDefault.teamName} / ${rt.serverDefault.agentName} (auto-use on new session: ${flags.useServerDefault ? 'on' : 'off'})`,
          ),
        )
      }
      for (const service of health.services) {
        lines.push(`${service.ok ? '✓' : '✗'} ${service.name}: ${service.detail}`)
      }
      if (health.error) lines.push(`Error: ${health.error}`)
      return { text: lines.join('\n') }
    }

    if (cmd === 'sync') {
      try {
        const text = await syncSessionAssetsAction($, rt)
        return { text }
      } catch (error) {
        return { text: msg(locale, `同步失败：${errorMessage(error)}`, `Sync failed: ${errorMessage(error)}`) }
      }
    }

    if (cmd === 'create-skill' || cmd === 'skill') {
      try {
        const text = await createSkillFromSessionAction($, rt, arg)
        return { text }
      } catch (error) {
        return { text: msg(locale, `技能提炼失败：${errorMessage(error)}`, `Skill extraction failed: ${errorMessage(error)}`) }
      }
    }

    if (cmd === 'lock' || cmd === 'config-lock') {
      try {
        const text = await lockServerDefaultAction($, rt)
        return { text }
      } catch (error) {
        return { text: msg(locale, `保存默认失败：${errorMessage(error)}`, `Failed to lock default: ${errorMessage(error)}`) }
      }
    }

    if (cmd === 'unlock' || cmd === 'config-unlock') {
      try {
        const text = await unlockServerDefaultAction($, rt)
        return { text }
      } catch (error) {
        return { text: msg(locale, `解除默认失败：${errorMessage(error)}`, `Failed to unlock default: ${errorMessage(error)}`) }
      }
    }

    if (cmd === 'reflect' || cmd === 'reflection') {
      const mode = arg.toLowerCase()
      const current = effectiveFlags(rt.config, rt.toggles).assetReflection
      const nextVal = mode === 'on' || mode === 'true' ? true : mode === 'off' || mode === 'false' ? false : !current
      if (nextVal !== current) {
        await toggleFlagAction($, rt, 'assetReflection')
      }
      return {
        text: nextVal
          ? msg(locale, '已开启资产效果反思模式（<asset_reflection>），回答末尾将附带简短资产复盘。', 'Asset reflection mode enabled (<asset_reflection>).')
          : msg(locale, '已关闭资产效果反思模式。', 'Asset reflection mode disabled.'),
      }
    }

    if (cmd === 'task') {
      const [taskSub, ...taskRest] = arg.split(/\s+/).filter(Boolean)
      const subCmd = (taskSub ?? 'list').toLowerCase()
      const subArg = taskRest.join(' ').trim()
      const teamId = rt.selection?.teamId || rt.activeTeamId || rt.teams[0]?.teamId || ''

      if (subCmd === 'clear' || subCmd === 'none' || subCmd === 'off') {
        await selectTaskAction($, rt, null)
        return { text: msg(locale, '已取消当前会话的 Task 绑定。', 'Cleared active task binding.') }
      }

      if (subCmd === 'create' || subCmd === 'new') {
        if (subArg === '') {
          return { text: msg(locale, '用法：/expert task create <标题> [| 描述]', 'Usage: /expert task create <title> [| description]') }
        }
        const [rawTitle, ...descParts] = subArg.split('|')
        try {
          const created = await createTaskAction($, rt, rawTitle ?? '', descParts.join('|'))
          return {
            text: msg(
              locale,
              `已创建并绑定 Task：「${created.title}」（${created.taskId}）`,
              `Created & bound task: "${created.title}" (${created.taskId})`,
            ),
          }
        } catch (error) {
          return { text: msg(locale, `创建 Task 失败：${errorMessage(error)}`, `Create task failed: ${errorMessage(error)}`) }
        }
      }

      if (subCmd === 'update') {
        if (subArg === '') {
          return { text: msg(locale, '用法：/expert task update <新描述>', 'Usage: /expert task update <new description>') }
        }
        try {
          const updated = await updateTaskAction($, rt, subArg)
          return {
            text: msg(
              locale,
              `已更新 Task「${updated.title}」描述。`,
              `Updated task "${updated.title}" description.`,
            ),
          }
        } catch (error) {
          return { text: msg(locale, `更新 Task 失败：${errorMessage(error)}`, `Update task failed: ${errorMessage(error)}`) }
        }
      }

      await syncCatalog($, rt, false)
      const effectiveTeamId = teamId || rt.selection?.teamId || rt.teams[0]?.teamId || ''
      const tasks = effectiveTeamId ? await loadTasksForTeam($, rt, effectiveTeamId, true) : []

      if (subCmd === 'use' || subCmd === 'pick' || subCmd === 'select') {
        if (subArg === '') {
          return { text: msg(locale, '用法：/expert task use <任务名或ID>', 'Usage: /expert task use <task title or id>') }
        }
        const needle = subArg.toLowerCase()
        const exact = tasks.find(t => t.taskId.toLowerCase() === needle || t.title.toLowerCase() === needle)
        const match = exact ?? tasks.find(t => `${t.title} ${t.description} ${t.taskId}`.toLowerCase().includes(needle))
        if (!match) {
          return { text: msg(locale, `未找到匹配「${subArg}」的 Task。`, `No task matching "${subArg}".`) }
        }
        await selectTaskAction($, rt, match)
        return {
          text: msg(
            locale,
            `已绑定 Task：「${match.title}」（${match.taskId}）`,
            `Bound task: "${match.title}" (${match.taskId})`,
          ),
        }
      }

      if (tasks.length === 0) {
        return { text: msg(locale, '当前团队暂无活跃 Task，可用 `/expert task create <标题>` 新建。', 'No active tasks in this team.') }
      }
      const lines = tasks.slice(0, 20).map(task => {
        const mark = rt.activeTask?.taskId === task.taskId ? '*' : '-'
        const desc = task.description ? ` — ${task.description.replace(/\s+/g, ' ').slice(0, 80)}` : ''
        return `${mark} ${task.title} (${task.taskId}, ${task.status})${desc}`
      })
      return { text: lines.join('\n') }
    }

    if (cmd === 'prompt') {
      const selection = await ensureSelection($, rt)
      if (!selection) {
        return { text: msg(locale, '请先选择一个专家。', 'Select an expert first.') }
      }
      const [pSub, ...pRest] = arg.split(/\s+/).filter(Boolean)
      const pCmd = (pSub ?? 'show').toLowerCase()
      const pVal = pRest.join(' ').trim()
      if (pCmd === 'set') {
        if (pVal === '') return { text: msg(locale, '用法：/expert prompt set <新提示词>', 'Usage: /expert prompt set <new prompt>') }
        try {
          const text = await updateAgentPromptAction($, rt, { prompt: pVal })
          return { text }
        } catch (error) {
          return { text: msg(locale, `更新失败：${errorMessage(error)}`, `Update failed: ${errorMessage(error)}`) }
        }
      }
      if (pCmd === 'desc' || pCmd === 'description') {
        if (pVal === '') return { text: msg(locale, '用法：/expert prompt desc <新简介>', 'Usage: /expert prompt desc <new description>') }
        try {
          const text = await updateAgentPromptAction($, rt, { description: pVal })
          return { text }
        } catch (error) {
          return { text: msg(locale, `更新失败：${errorMessage(error)}`, `Update failed: ${errorMessage(error)}`) }
        }
      }
      const detail = await getAgentDetail($, rt.api, selection, true)
      return {
        text: [
          `${selection.teamName} / ${detail.name} (${selection.agentId})`,
          `description: ${detail.description || '(空)'}`,
          `prompt:\n${detail.prompt || '(空)'}`,
        ].join('\n'),
      }
    }

    if (cmd === 'import-local' || cmd === 'import') {
      const modeRaw = (arg.split(/\s+/)[0] ?? 'list').toLowerCase()
      if (modeRaw === 'list' || modeRaw === 'scan' || modeRaw === '') {
        const [skills, sessions] = await Promise.all([
          scanLocalSkills($, rt.workspaceKey),
          scanRecentLocalSessions($, 5),
        ])
        rt.localSkillsCache = skills
        const lines: string[] = [
          msg(
            locale,
            `扫描到 ${skills.length} 个本地 Skill、${sessions.length} 个近期本地会话：`,
            `Found ${skills.length} local skills and ${sessions.length} recent local sessions:`,
          ),
        ]
        for (const s of skills.slice(0, 15)) {
          lines.push(`- [skill/${s.scope}] ${s.name}${s.description ? ` — ${s.description.slice(0, 60)}` : ''}${s.resourceCount ? ` (+${s.resourceCount} files)` : ''}`)
        }
        for (const sess of sessions.slice(0, 5)) {
          lines.push(`- [session] ${sess.sessionId} (${sess.messages.length} msgs)`)
        }
        lines.push(msg(locale, '执行 `/expert import-local skills`、`/expert import-local sessions` 或 `/expert import-local all` 导入到当前专家。', 'Run `/expert import-local skills|sessions|all` to import into the active expert.'))
        return { text: lines.join('\n') }
      }
      if (modeRaw !== 'skills' && modeRaw !== 'sessions' && modeRaw !== 'all') {
        return { text: msg(locale, `未知参数「${modeRaw}」，未执行导入。用法：/expert import-local [list | skills | sessions | all]`, `Unknown argument "${modeRaw}"; nothing was imported. Usage: /expert import-local [list | skills | sessions | all]`) }
      }
      const mode: 'skills' | 'sessions' | 'all' = modeRaw
      try {
        const summary = await importLocalAssetsAction($, rt, mode)
        return { text: summary }
      } catch (error) {
        return { text: msg(locale, `导入失败：${errorMessage(error)}`, `Import failed: ${errorMessage(error)}`) }
      }
    }

    if (cmd === 'help' || cmd === '?') {
      return {
        text: msg(
          locale,
          [
            'Agent Memory /expert 命令列表：',
            '- /expert                 打开 Agent Memory 侧栏面板',
            '- /expert list            列出可见团队与本人专家',
            '- /expert use <名/ID>     切换当前专家',
            '- /expert clear           取消当前会话专家关联（普通会话）',
            '- /expert sync            刷新专家配置/L3/L2/技能/知识/借入记忆并重注',
            '- /expert create-skill [说明]  将当前会话归档并异步提炼为云端 Skill',
            '- /expert lock / unlock   保存或解除服务端账户级默认配置',
            '- /expert task [list | use <名> | create <标题> [| 描述] | update <描述> | clear]',
            '- /expert prompt [show | set <提示词> | desc <简介>]  查看或修改专家设定',
            '- /expert import-local [list | skills | sessions | all]  导入本机 Skill/会话',
            '- /expert reflect [on|off] 开关资产效果反思模式',
            '- /expert workspace        查看当前目录与启用/忽略清单',
            '- /expert allow [目录]     加入启用清单（非空时仅清单内目录启用）',
            '- /expert unallow [目录|all] 从启用清单移出',
            '- /expert ignore-dir [目录] 加入忽略清单（该目录不走 Hub 不显示卡片）',
            '- /expert unignore-dir [目录|all] 从忽略清单移出',
            '- /expert ignore / unignore 忽略或恢复当前模型',
            '- /expert status          查看服务连通性、专家、任务与默认配置状态',
          ].join('\n'),
          [
            'Agent Memory /expert commands:',
            '- /expert                 Open side pane',
            '- /expert list | use <name/id> | clear | status',
            '- /expert sync            Refresh profile/L3/L2/skills/knowledge/borrowed memory',
            '- /expert create-skill [hint]  Extract a cloud skill from this session',
            '- /expert lock / unlock   Save or clear account-level server default',
            '- /expert task [list | use <name> | create <title> [| desc] | update <desc> | clear]',
            '- /expert prompt [show | set <prompt> | desc <desc>]',
            '- /expert import-local [list | skills | sessions | all]',
            '- /expert reflect [on|off]',
            '- /expert workspace | allow [dir] | unallow [dir|all] | ignore-dir [dir] | unignore-dir [dir|all]',
          ].join('\n'),
        ),
      }
    }

    if (cmd === 'list' || cmd === 'ls') {
      await syncCatalog($, rt, true)
      if (rt.teams.length === 0) {
        return { text: msg(locale, '未获取到任何可见团队。', 'No teams returned.') }
      }
      const lines: string[] = []
      for (const team of rt.teams) {
        const agents = await loadAgentsForTeam($, rt, team.teamId, false)
        const owned = agents.filter(agent => isUsableExpert(agent, rt.config.loadTeamSharedExperts))
        lines.push(`• ${team.name} (${team.teamId})`)
        if (owned.length === 0) {
          lines.push(msg(locale, '  (无可用专家)', '  (no usable experts)'))
        } else {
          for (const agent of owned) {
            const mark = rt.selection?.agentId === agent.agentId ? '*' : '-'
            const defTag = rt.serverDefault?.agentId === agent.agentId ? msg(locale, ' [默认]', ' [default]') : ''
            const sharedTag = agent.owned ? '' : msg(locale, ' [共享]', ' [shared]')
            lines.push(`  ${mark} ${agent.name}${sharedTag}${defTag} (${agent.agentId})${agent.description ? ` — ${agent.description}` : ''}`)
          }
        }
      }
      return { text: lines.join('\n') }
    }

    if (cmd === 'use' || cmd === 'pick' || cmd === 'select') {
      if (arg === '') {
        return { text: msg(locale, '用法：/expert use <专家名或ID>', 'Usage: /expert use <expert name or id>') }
      }
      await syncCatalog($, rt, false)
      const needle = arg.toLowerCase()
      const matches: AgentMemorySelection[] = []
      for (const team of rt.teams) {
        const agents = await loadAgentsForTeam($, rt, team.teamId, false)
        for (const agent of agents) {
          if (!isUsableExpert(agent, rt.config.loadTeamSharedExperts)) continue
          const exact = agent.agentId.toLowerCase() === needle || agent.name.toLowerCase() === needle
          const partial = `${team.name}/${agent.name} ${agent.agentId}`.toLowerCase().includes(needle)
          if (exact) {
            await applySelection($, rt, {
              teamId: team.teamId,
              teamName: team.name,
              agentId: agent.agentId,
              agentName: agent.name,
            })
            return {
              text: msg(locale, `已切换专家：${team.name} / ${agent.name}`, `Switched expert: ${team.name} / ${agent.name}`),
            }
          }
          if (partial) {
            matches.push({ teamId: team.teamId, teamName: team.name, agentId: agent.agentId, agentName: agent.name })
          }
        }
      }
      if (matches.length === 1 && matches[0]) {
        const picked = matches[0]
        await applySelection($, rt, picked)
        return {
          text: msg(locale, `已切换专家：${picked.teamName} / ${picked.agentName}`, `Switched expert: ${picked.teamName} / ${picked.agentName}`),
        }
      }
      if (matches.length > 1) {
        const list = matches.slice(0, 8).map(item => `- ${item.teamName} / ${item.agentName} (${item.agentId})`).join('\n')
        return { text: msg(locale, `匹配到多个专家，请更精确指定：\n${list}`, `Multiple matches found; please be more specific:\n${list}`) }
      }
      return { text: msg(locale, `未找到匹配「${arg}」的可用专家（本人创建或团队共享）。`, `No usable expert matching "${arg}".`) }
    }

    return {
      text: msg(
        locale,
        '用法：/expert [list | use <名称/ID> | clear | sync | create-skill | lock | unlock | task | prompt | import-local | reflect | status | help]',
        'Usage: /expert [list | use <name/id> | clear | sync | create-skill | lock | unlock | task | prompt | import-local | reflect | status | help]',
      ),
    }
  })

  // ── UI rendering hooks: AbovePrompt, SessionMode, Pane ───────────────────

  on('session.attach', async ($, e, next) => {
    await amDebugLog($, 'session.attach', {
      surface: String((e as { surface?: unknown }).surface ?? ''),
      firstTurnAsking: rt.firstTurnAsking,
      firstTurnAborted: rt.firstTurnAborted,
      firstTurnConfirmed: rt.firstTurnConfirmed,
      barPicker: rt.barPicker,
      stale: rt.workspaceKeyStale,
    })
    await recoverStaleWorkspace($, rt)
    if (rt.firstTurnConfirmed && !rt.sessionSkipped && !rt.firstTurnAborted && !rt.firstTurnAsking && isEndpointActive(rt)) {
      safeInvalidateUi($)
    }
    return next(e)
  }).catch((_err, e, next) => next(e))

  on('prompt.change', async ($, _e, next) => {
    await recoverStaleWorkspace($, rt)
    return next(_e)
  }).catch((_err, e, next) => next(e))

  on('ui.scroll', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.origin.kind === 'person' && (rt.barPicker === 'team' || rt.barPicker === 'agent')) {
      const wheelStep = e.by > 0 ? 1 : e.by < 0 ? -1 : 0
      if (wheelStep !== 0) {
        await scrollBarListAction($, rt, wheelStep)
      }
      return {}
    }
    return next(e)
  }).catch((_, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const renderSupport = supportsAbovePrompt(e.surface)
    if (e.props.hasSurvey || !renderSupport) {
      await amDebugLog($, 'render:AbovePrompt', {
        stage: 'early-exit',
        surface: String((e as { surface?: unknown }).surface),
        hasSurvey: Boolean(e.props.hasSurvey),
        supports: renderSupport,
      })
      return next(e)
    }
    const [ui, catalog, health, activity, toggles] = await Promise.all([
      read($, uiAtom),
      read($, catalogAtom),
      read($, healthAtom),
      read($, activityAtom),
      read($, togglesAtom),
    ])
    const flags = effectiveFlags(rt.config, toggles, rt.localConfig)
    if (!flags.showSelectorBar || ui.sessionSkipped || ui.firstTurnAborted) {
      await amDebugLog($, 'render:AbovePrompt', {
        stage: 'skipped',
        showSelectorBar: flags.showSelectorBar,
        sessionSkipped: ui.sessionSkipped,
        firstTurnAborted: Boolean(ui.firstTurnAborted),
        configured: rt.configured,
        barPicker: ui.barPicker,
      })
      return next(e)
    }

    const liveModel = await safeGetSessionModel($)
    const effectiveModel = liveModel || ui.currentModel
    // ui.render 钩子内禁止调用 $.state.set（引擎会拒绝写入），spare 恢复由 session.attach /
    // prompt.submit / prompt.compose / 定时器负责；渲染层只做纯只读判定，避免污染恢复状态。
    const effectiveWorkspace = rt.workspaceKey || ui.currentWorkspace
    const verdict = evaluateActivation(
      rt.config,
      toggles,
      ui.currentBaseUrl,
      effectiveModel,
      lookupModelLabel(rt.modelLabels, effectiveModel),
      ui.ignoredModels,
      {
        workspacePath: effectiveWorkspace,
        fallbackWorkspacePath: rt.mainWorkspaceKey,
        homeDir: rt.homeDir,
        allowedWorkspaces: ui.allowedWorkspaces,
        ignoredWorkspaces: ui.ignoredWorkspaces,
        localEnabled: rt.localConfig?.enabled,
      },
    )
    await amDebugLog($, 'render:AbovePrompt', {
      stage: 'verdict',
      surface: String((e as { surface?: unknown }).surface),
      hasSurvey: Boolean(e.props.hasSurvey),
      supports: supportsAbovePrompt(e.surface),
      active: verdict.active,
      reason: verdict.reason,
      configured: rt.configured,
      barPicker: ui.barPicker,
      workspace: effectiveWorkspace,
      selection: catalog.selection?.agentName ?? null,
    })
    if (rt.configured && !verdict.active) {
      return next(e)
    }

    const narrowed = e as Extract<typeof e, { surface: 'desktop' | 'terminal' }>
    const elements = $.ui.resolve(narrowed)
    const below = await next(e).catch(() => undefined)
    const mine = renderAbovePromptBar({
      elements,
      e: narrowed,
      config: rt.config,
      ui,
      catalog,
      health,
      activity,
      toggles,
      actions: {
        togglePicker: picker => toggleBarPickerAction($, rt, picker),
        closePicker: () => closeBarPickerAction($, rt),
        confirmAndSend: () => confirmAttachAction($, rt),
        skipAndSend: () => skipAttachAction($, rt),
        setBarSearch: query => setBarSearchAction($, rt, query),
        scrollList: delta => scrollBarListAction($, rt, delta),
        selectTeam: teamId => selectTeamAction($, rt, teamId, 'agent'),
        selectAgent: (teamId, agentId) => selectAgentAction($, rt, teamId, agentId),
        useServerDefaultNow: () => useServerDefaultAction($, rt),
        clearSelection: () => clearSelectionAction($, rt),
        refresh: () => syncCatalog($, rt, true),
        openPane: tab => openPaneAction($, rt, tab),
      },
    })
    if (below && (below as { type?: string }).type !== 'engine') {
      const { Box } = elements
      return (
        <Box flexDirection="column" gap="xs">
          {mine}
          {below}
        </Box>
      )
    }
    return mine
  })

  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const [ui, catalog] = await Promise.all([read($, uiAtom), read($, catalogAtom)])
    if (rt.configured && !ui.endpointActive) return next(e)
    const label = sessionModeLabel(catalog.selection, ui.locale)
    if (!label) return next(e)
    return next({
      ...e,
      props: {
        ...e.props,
        modes: [...e.props.modes, label],
      },
    })
  })

  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE_ID) return next(e)
    const [ui, catalog, health, activity, memory, assets, toggles] = await Promise.all([
      read($, uiAtom),
      read($, catalogAtom),
      read($, healthAtom),
      read($, activityAtom),
      read($, memoryAtom),
      read($, assetsAtom),
      read($, togglesAtom),
    ])

    return renderAgentMemoryPane({
      elements: $.ui.resolve(e),
      e,
      config: rt.config,
      ui,
      catalog,
      health,
      activity,
      memory,
      assets,
      toggles,
      actions: {
        setTab: async tab => {
          await update($, uiAtom, prev => ({ ...prev, tab }))
          if (tab === 'memory') {
            const mem = await read($, memoryAtom)
            void loadMemoryLayer($, rt, mem.layer, mem.query, 0)
          } else if (tab === 'assets') {
            void loadAssetsTabAction($, rt, false)
          } else if (tab === 'diagnostics') {
            void runHealthCheck($, rt)
          }
        },
        setSearch: async query => {
          await update($, uiAtom, prev => ({ ...prev, search: query }))
        },
        setTaskDraft: async value => {
          await update($, uiAtom, prev => ({ ...prev, taskDraft: value }))
        },
        selectTask: task => selectTaskAction($, rt, task),
        createTask: async title => {
          try {
            const [rawTitle, ...descParts] = title.split('|')
            await createTaskAction($, rt, rawTitle ?? '', descParts.join('|'))
          } catch (error) {
            await update($, uiAtom, prev => ({ ...prev, error: errorMessage(error) }))
          }
        },
        toggleEditPrompt: async () => {
          const prev = await read($, uiAtom)
          if (prev.editingPrompt) {
            await update($, uiAtom, state => ({ ...state, editingPrompt: false }))
            return
          }
          let currentPrompt = ''
          if (rt.selection) {
            const detail = await getAgentDetail($, rt.api, rt.selection, false).catch(() => null)
            currentPrompt = detail?.prompt ?? ''
          }
          await update($, uiAtom, state => ({ ...state, editingPrompt: true, promptDraft: currentPrompt }))
        },
        setPromptDraft: async value => {
          await update($, uiAtom, prev => ({ ...prev, promptDraft: value }))
        },
        savePromptDraft: async value => {
          try {
            await updateAgentPromptAction($, rt, { prompt: value })
          } catch (error) {
            await update($, uiAtom, prev => ({ ...prev, error: errorMessage(error) }))
          }
        },
        syncNow: async () => {
          try {
            await syncSessionAssetsAction($, rt)
          } catch (error) {
            await update($, uiAtom, prev => ({ ...prev, error: errorMessage(error) }))
          }
        },
        createSkillNow: async () => {
          try {
            await createSkillFromSessionAction($, rt)
          } catch (error) {
            await update($, uiAtom, prev => ({ ...prev, error: errorMessage(error) }))
          }
        },
        lockDefault: async () => {
          try {
            await lockServerDefaultAction($, rt)
          } catch (error) {
            await update($, uiAtom, prev => ({ ...prev, error: errorMessage(error) }))
          }
        },
        unlockDefault: async () => {
          try {
            await unlockServerDefaultAction($, rt)
          } catch (error) {
            await update($, uiAtom, prev => ({ ...prev, error: errorMessage(error) }))
          }
        },
        selectTeam: teamId => selectTeamAction($, rt, teamId),
        selectAgent: (teamId, agentId) => selectAgentAction($, rt, teamId, agentId),
        useServerDefaultNow: () => useServerDefaultAction($, rt),
        clearSelection: () => clearSelectionAction($, rt),
        refresh: () => syncCatalog($, rt, true),
        checkHealth: async () => { await runHealthCheck($, rt) },
        loadMemory: (layer, query, offset) => loadMemoryLayer($, rt, layer, query, offset),
        setMemoryQuery: async query => {
          await update($, memoryAtom, prev => ({ ...prev, query }))
        },
        setMemoryTimeRange: async timeRange => {
          const mem = await read($, memoryAtom)
          await loadMemoryLayer($, rt, mem.layer, mem.query, 0, { timeRange })
        },
        setMemorySource: async (blockId, sourceName) => {
          const mem = await read($, memoryAtom)
          await loadMemoryLayer($, rt, mem.layer, mem.query, 0, { sourceBlockId: blockId, sourceName })
        },
        toggleMemoryExpand: itemKey => toggleMemoryExpandAction($, rt, itemKey),
        deleteMemoryItem: (layer, itemId) => deleteMemoryRowAction($, rt, layer, itemId),
        startEditMemory: async (itemId, initialBody) => {
          await update($, memoryAtom, prev => ({ ...prev, editingItemId: itemId, editDraft: initialBody, confirmDeleteId: '' }))
        },
        setMemoryEditDraft: async value => {
          await update($, memoryAtom, prev => ({ ...prev, editDraft: value }))
        },
        saveEditMemory: (layer, itemId, content) => saveMemoryEditAction($, rt, layer, itemId, content),
        cancelEditMemory: async () => {
          await update($, memoryAtom, prev => ({ ...prev, editingItemId: '', editDraft: '' }))
        },
        refreshAssets: () => loadAssetsTabAction($, rt, true),
        toggleKnowledgeBind: (knowledgeId, bound) => toggleKnowledgeBindAction($, rt, knowledgeId, bound),
        syncCodeGraph: codeGraphId => syncCodeGraphAction($, rt, codeGraphId),
        toggleBorrowMemory: (blockId, borrowed) => toggleBorrowMemoryAction($, rt, blockId, borrowed),
        scanLocalSkills: async () => { await scanLocalSkillsAction($, rt) },
        importLocalSkills: async () => {
          try {
            await importLocalAssetsAction($, rt, 'skills')
          } catch {
            // error recorded in assetsAtom
          }
        },
        importLocalSessions: async () => {
          try {
            await importLocalAssetsAction($, rt, 'sessions')
          } catch {
            // error recorded in assetsAtom
          }
        },
        toggleFlag: key => toggleFlagAction($, rt, key),
        toggleIgnoreCurrentModel: () => toggleIgnoreCurrentModelAction($, rt, 'toggle').then(() => undefined),
        setWorkspaceDraft: async value => {
          await update($, uiAtom, prev => ({ ...prev, workspaceDraft: value }))
        },
        addWorkspaceRule: (list, entry) => addWorkspaceRuleAction($, rt, list, entry).then(() => undefined),
        removeWorkspaceRule: (list, entry) => removeWorkspaceRuleAction($, rt, list, entry).then(() => undefined),
        closePane: () => $.ui.close({ id: PANE_ID }),
      },
    })
  })
}
