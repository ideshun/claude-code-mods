import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import type {
  AgentMemoryAgent,
  AgentMemoryBarPicker,
  AgentMemoryBindings,
  AgentMemoryLayer,
  AgentMemoryRuntimeToggles,
  AgentMemorySelection,
  AgentMemoryServerDefault,
  AgentMemoryTeam,
} from '../types'
import {
  addSkillConversation,
  browseMemories,
  checkHealth,
  clearApiCaches,
  createApiContext,
  findFirstOwnedAgent,
  findOwnedAgent,
  findOwnedAgentByProject,
  getAgentBindings,
  getAgentProfile,
  getIdentity,
  getUserSessionDefault,
  importMemories,
  listAgents,
  listTeams,
  peekCachedAgentProfile,
  readL2Scene,
} from './api'
import type { AgentMemoryApiContext, AgentProfileBundle, ConversationEntry } from './api'
import {
  effectiveFlags,
  evaluateActivation,
  isConfigured,
  kernelBaseOf,
  normalizeConfig,
  normalizeModelId,
  resolveLocale,
} from './config'
import type { AgentMemoryConfig } from './config'
import { msg } from './i18n'
import {
  buildDynamicRecallContext,
  cleanWriteBackText,
  formatExpertProfileSection,
  trimSkillIndex,
} from './prompt'
import {
  clearSessionSelection,
  initialActivityState,
  initialCatalogState,
  initialHealthState,
  initialMemoryState,
  initialTogglesState,
  initialUiState,
  loadPersistedState,
  saveIgnoredModels,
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

const uiAtom = atom({ plugin: 'agent-memory', key: 'ui' } as const, initialUiState, { shape: 'am-v7' })
const catalogAtom = atom({ plugin: 'agent-memory', key: 'catalog' } as const, initialCatalogState, { shape: 'am-v7' })
const healthAtom = atom({ plugin: 'agent-memory', key: 'health' } as const, initialHealthState, { shape: 'am-v7' })
const activityAtom = atom({ plugin: 'agent-memory', key: 'activity' } as const, initialActivityState, { shape: 'am-v7' })
const memoryAtom = atom({ plugin: 'agent-memory', key: 'memory' } as const, initialMemoryState, { shape: 'am-v7' })
const togglesAtom = atom({ plugin: 'agent-memory', key: 'toggles' } as const, initialTogglesState, { shape: 'am-v7' })

const PANE_ID = 'agent-memory'
const TOOL_ENTRY_LIMIT = 30
const TOOL_CONTENT_LIMIT = 2000

const IGNORED_ORIGINS = new Set(['task-notification', 'scheduled-trigger', 'peer'])
const OUR_TOOL_SET = new Set<string>(Object.values(FULL_TOOL_NAMES))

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
  workspaceKey: string
  projectName: string
  firstTurnConfirmed: boolean
  sessionSkipped: boolean
  pendingPrompt: string
  pendingPromptAutoSend: boolean
  activeTeamId: string
  barPicker: AgentMemoryBarPicker
  barSearch: string
  barScrollOffset: number
  teams: AgentMemoryTeam[]
  agentsByTeam: Record<string, AgentMemoryAgent[]>
  selection: AgentMemorySelection | null
  serverDefault: AgentMemoryServerDefault | null
  bindings: AgentMemoryBindings | null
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
  learnQueue: Promise<void>
  syncInFlight: Promise<void> | null
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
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

async function safeGetWorkspacePath($: EngineInterface, fallbackCwd: string): Promise<string> {
  try {
    const root = await $.session.root()
    if (typeof root === 'string' && root.trim() !== '') return root.trim()
  } catch {
    // fallback to session.start e.cwd
  }
  return fallbackCwd.trim()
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
    await $.prompt.submit({ text: clean, asUser: true })
    return true
  } catch {
    return false
  }
}

function canAutoResendPrompt(text: string, hasAttachments: boolean): boolean {
  if (hasAttachments) return false
  if (text.trim() === '') return false
  // Plugin-submitted prompts do not expand @file mentions; keep draft for manual Enter in that case.
  return !/(?:^|\s)@\S/.test(text)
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
  const verdict = evaluateActivation(rt.config, rt.toggles, baseUrl, model, modelLabel, rt.ignoredModels)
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
    ignoredModels: rt.ignoredModels,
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
  rt.selection = stamped
  rt.bindings = null
  rt.activeTeamId = stamped.teamId
  rt.firstTurnConfirmed = true
  rt.sessionSkipped = false
  rt.barPicker = 'none'
  rt.barSearch = ''
  rt.barScrollOffset = 0
  rt.lastInjectionKey = ''
  rt.lastProfileActivityKey = ''
  rt.lastContextProfileKey = ''
  await update($, catalogAtom, prev => ({ ...prev, selection: stamped, bindings: null }))
  await update($, uiAtom, prev => ({
    ...prev,
    activeTeamId: stamped.teamId,
    barPicker: 'none' as const,
    barSearch: '',
    error: '',
  }))
  await update($, memoryAtom, () => initialMemoryState)
  void refreshBindings($, rt, stamped, gen)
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
  const key = `${selection.teamId}:${selection.agentId}:${via}:${profile.detail.prompt.length}:${profile.l3Content.length}:${profile.l2Scenes.length}:${skillsCount}`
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
  const flags = effectiveFlags(rt.config, rt.toggles)
  if (!flags.injectMemory) return
  try {
    await getAgentProfile($, rt.api, selection)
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
  const match = agents.find(agent => agent.agentId === candidate.agentId && agent.owned)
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
        loadPersistedState($, sessionId, rt.workspaceKey),
      ])
      if (gen !== rt.generation || rt.ended) return
      const teams = await listTeams($, rt.api, force)
      if (gen !== rt.generation || rt.ended) return
      const serverDefault = await getUserSessionDefault($, rt.api, teams, force)
      if (gen !== rt.generation || rt.ended) return

      rt.serverDefault = serverDefault
      const flags = effectiveFlags(rt.config, rt.toggles)
      let selection = rt.selection ?? persisted.sessionSelection

      if (!selection && !persisted.isCleared) {
        let pickedAutomatically = false
        // 1. Project-directory binding & auto-matching (remembers per-repo pick, or matches repo name).
        if (flags.projectAutoMatch) {
          selection = await resolveLocalCandidate($, rt, persisted.workspaceSelection, teams, force)
          if (!selection && rt.projectName !== '') {
            selection = await findOwnedAgentByProject($, rt.api, teams, rt.projectName, force)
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
      void warmExpertProfile($, rt, selection, gen)
    } catch (error) {
      if (gen !== rt.generation || rt.ended) return
      try {
        await update($, uiAtom, prev => ({
          ...prev,
          loading: false,
          error: errorMessage(error),
        }))
      } catch {
        // Environment unloaded before error state could be written.
      }
    }
  })()
  rt.syncInFlight = run.finally(() => {
    if (rt.syncInFlight === run) rt.syncInFlight = null
  })
  return rt.syncInFlight
}

async function ensureSelection($: EngineInterface, rt: Runtime): Promise<AgentMemorySelection | null> {
  if (rt.sessionSkipped) return null
  if (rt.selection) return rt.selection
  if (!rt.configured) return null
  await syncCatalog($, rt, false)
  return rt.sessionSkipped ? null : rt.selection
}

async function resolveToolScope($: EngineInterface, rt: Runtime): Promise<ToolScope> {
  const selection = await ensureSelection($, rt)
  if (selection) return selection
  const teams = await listTeams($, rt.api)
  const first = teams[0]
  if (!first) throw new Error('当前 userKey 下没有可见团队')
  return { teamId: first.teamId, teamName: first.name, agentId: '', agentName: '' }
}

async function loadMemoryLayer($: EngineInterface, rt: Runtime, layer: AgentMemoryLayer, query: string, offset = 0) {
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
    await update($, memoryAtom, prev => ({ ...prev, layer, query, loading: true, error: '' }))
    const result = await browseMemories($, rt.api, selection, layer, query, offset, 20)
    if (gen !== rt.generation || rt.ended) return
    await update($, memoryAtom, prev => ({
      layer,
      query,
      offset,
      items: offset === 0 ? result.items : [...prev.items, ...result.items],
      counts: result.counts ?? prev.counts,
      total: result.total,
      expandedIds: offset === 0 ? [] : prev.expandedIds,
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
    await safeFillPrompt($, '')
    await safeSubmitPrompt($, pending)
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
  rt.sessionSkipped = false
  rt.barPicker = 'none'
  rt.barSearch = ''
  rt.barScrollOffset = 0
  await update($, uiAtom, prev => ({ ...prev, barPicker: 'none' as const, barSearch: '', barScrollOffset: 0 }))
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
    return filterAgents({ teams: rt.teams, agentsByTeam: rt.agentsByTeam }, activeTeamId, rt.barSearch).length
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
  if (!agent.owned) {
    await update($, uiAtom, prev => ({
      ...prev,
      error: msg(prev.locale, '只能选择当前 User Key 名下拥有的专家', 'Only experts owned by your user key can be selected'),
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
  rt.bindings = null
  rt.firstTurnConfirmed = true
  rt.sessionSkipped = true
  rt.barPicker = 'none'
  rt.barSearch = ''
  rt.barScrollOffset = 0
  rt.lastInjectionKey = ''
  rt.lastProfileActivityKey = ''
  rt.lastContextProfileKey = ''
  await update($, catalogAtom, prev => ({ ...prev, selection: null, bindings: null }))
  await update($, uiAtom, prev => ({ ...prev, barPicker: 'none' as const, barSearch: '', barScrollOffset: 0 }))
  await update($, memoryAtom, () => initialMemoryState)
}

async function openPaneAction($: EngineInterface, rt: Runtime, tab: 'experts' | 'memory' | 'diagnostics') {
  rt.barPicker = 'none'
  rt.barSearch = ''
  rt.barScrollOffset = 0
  await update($, uiAtom, prev => ({ ...prev, tab, barPicker: 'none' as const, barSearch: '', barScrollOffset: 0 }))
  await $.ui.open({ id: PANE_ID, title: 'Agent Memory', focus: true, closeOnEscape: true })
  if (tab === 'memory') {
    const mem = await read($, memoryAtom)
    void loadMemoryLayer($, rt, mem.layer, mem.query, 0)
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
        const scene = await readL2Scene($, rt.api, selection, path)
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
    workspaceKey: '',
    projectName: '',
    firstTurnConfirmed: false,
    sessionSkipped: false,
    pendingPrompt: '',
    pendingPromptAutoSend: false,
    activeTeamId: '',
    barPicker: 'none',
    barSearch: '',
    barScrollOffset: 0,
    teams: [],
    agentsByTeam: {},
    selection: null,
    serverDefault: null,
    bindings: null,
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
    learnQueue: Promise.resolve(),
    syncInFlight: null,
  }

  // ── Session lifecycle ────────────────────────────────────────────────────

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    const gen = ++rt.generation
    rt.ended = false
    rt.currentSessionId = await $.session.id()
    const wsPath = await safeGetWorkspacePath($, e.cwd || '')
    const wsInfo = normalizeWorkspacePath(wsPath)
    rt.workspaceKey = wsInfo.key
    rt.projectName = wsInfo.name
    rt.firstTurnConfirmed = false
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
    rt.teams = []
    rt.agentsByTeam = {}
    rt.serverDefault = null
    rt.bindings = null
    rt.syncInFlight = null

    const [lcAll, lcMessages, lang, baseUrlRaw, currentModel, modelLabels, persisted] = await Promise.all([
      $.env.get('LC_ALL'),
      $.env.get('LC_MESSAGES'),
      $.env.get('LANG'),
      $.env.get('ANTHROPIC_BASE_URL'),
      safeGetSessionModel($),
      safeReadModelLabels($),
      loadPersistedState($, rt.currentSessionId, rt.workspaceKey),
    ])
    if (gen !== rt.generation || rt.ended) return result

    const locale = resolveLocale(rt.config, lcAll || lcMessages || lang || 'en')
    const baseUrl = (baseUrlRaw ?? '').trim()
    rt.locale = locale
    rt.toggles = persisted.toggles
    rt.currentModel = currentModel
    rt.currentBaseUrl = baseUrl
    rt.modelLabels = modelLabels
    rt.ignoredModels = persisted.ignoredModels
    const flags = effectiveFlags(rt.config, persisted.toggles)

    const verdict = evaluateActivation(
      rt.config,
      persisted.toggles,
      baseUrl,
      currentModel,
      lookupModelLabel(modelLabels, currentModel),
      persisted.ignoredModels,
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
    const immediateSelection =
      persisted.sessionSelection ??
      (!persisted.isCleared && flags.projectAutoMatch ? persisted.workspaceSelection : null) ??
      (!persisted.isCleared && !flags.useServerDefault ? persisted.lastSelection : null)

    if (persisted.sessionSelection || persisted.isCleared) {
      rt.firstTurnConfirmed = true
    }
    rt.sessionSkipped = persisted.isCleared && !persisted.sessionSelection

    rt.selection = immediateSelection
    rt.activeTeamId = immediateSelection?.teamId ?? ''

    await update($, togglesAtom, () => persisted.toggles)
    await update($, uiAtom, () => ({
      ...initialUiState,
      locale,
      proxyWarning,
      currentModel,
      currentBaseUrl: baseUrl,
      ignoredModels: persisted.ignoredModels,
      endpointActive: verdict.active,
      endpointReason: verdict.reason,
      activeTeamId: rt.activeTeamId,
    }))
    await update($, catalogAtom, () => ({
      ...initialCatalogState,
      selection: immediateSelection,
    }))
    await update($, activityAtom, () => initialActivityState)
    await update($, healthAtom, () => initialHealthState)
    await update($, memoryAtom, () => initialMemoryState)

    await $.command.register({
      name: 'expert',
      description: msg(locale, '选择 Agent Memory 团队与专家、浏览记忆或检测连接', 'Pick an Agent Memory team & expert, browse memories, or test connection'),
      argumentHint: '[list | use <name> | clear | status]',
      immediate: true,
    })

    if (rt.configured && rt.config.enableTools) {
      await registerAssetTools($)
    }

    if (rt.configured && isEndpointActive(rt)) {
      void syncCatalog($, rt, false)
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
      rt.firstTurnConfirmed = false
      rt.sessionSkipped = false
      rt.pendingPrompt = ''
      rt.pendingPromptAutoSend = false
      rt.selection = null
      rt.bindings = null
      rt.lastUserText = ''
      rt.lastInjectionKey = ''
      rt.submittedTurns = 0
      rt.lastProfileActivityKey = ''
      rt.lastContextProfileKey = ''
      rt.turnTools = []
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
    const flags = effectiveFlags(rt.config, rt.toggles)
    if (!flags.injectMemory) return base
    if (flags.pickOnFirstTurn && !rt.firstTurnConfirmed) return base

    const selection = await ensureSelection($, rt)
    if (!selection) return base

    const sessionId = await getSessionId($, rt)
    const profileKey = `${sessionId}:${selection.agentId}`
    if (rt.lastContextProfileKey === profileKey) return base

    const profile = await getAgentProfile($, rt.api, selection)
    const profileText = formatExpertProfileSection(selection, profile, {
      includeSkillIndex: rt.config.skillIndex,
      enableTools: rt.config.enableTools,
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
    const base = await next(e)
    if (!rt.configured || e.traits.includes('bare') || rt.sessionSkipped) return base
    const liveModel = e.model?.trim() || (await safeGetSessionModel($))
    if (liveModel !== '' && liveModel !== rt.currentModel) {
      await refreshEndpointContext($, rt, { explicitModel: liveModel, syncIfActivated: true })
    }
    if (!isEndpointActive(rt)) return base
    const flags = effectiveFlags(rt.config, rt.toggles)
    if (!flags.injectMemory) return base
    if (flags.pickOnFirstTurn && !rt.firstTurnConfirmed) return base

    const isAnalysis = e.traits.includes('analysis')
    if (!isAnalysis) rt.composeObserved = true

    const selection = isAnalysis ? rt.selection : await ensureSelection($, rt)
    if (!selection) return base

    const sessionId = await getSessionId($, rt)
    const profileKey = `${sessionId}:${selection.agentId}`
    // Avoid duplicating the profile if prompt.submit already delivered it in context for this exact (session, expert).
    if (!isAnalysis && rt.lastContextProfileKey === profileKey) return base

    const profile = isAnalysis
      ? peekCachedAgentProfile(rt.api, selection)
      : await getAgentProfile($, rt.api, selection)
    if (!profile) return base

    const profileText = formatExpertProfileSection(selection, profile, {
      includeSkillIndex: rt.config.skillIndex,
      enableTools: rt.config.enableTools,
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

    const flags = effectiveFlags(rt.config, rt.toggles)

    // First-turn opt-in confirmation: ask whether to connect team assets (recommended expert / switch / skip) at 0 token cost.
    if (flags.pickOnFirstTurn && !rt.firstTurnConfirmed) {
      await ensureSelection($, rt)
      const autoSend = canAutoResendPrompt(e.text, Boolean(e.attachments && e.attachments.length > 0))
      rt.firstTurnConfirmed = true
      rt.pendingPrompt = e.text
      rt.pendingPromptAutoSend = autoSend
      rt.barPicker = 'confirm'
      rt.barSearch = ''
      await update($, uiAtom, prev => ({
        ...prev,
        barPicker: 'confirm' as const,
        barSearch: '',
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

    const selection = await ensureSelection($, rt)
    if (!selection) return next(e)

    const sessionId = await getSessionId($, rt)
    const dedupeKey = `${sessionId}:${selection.agentId}:${query}`
    if (rt.lastInjectionKey === dedupeKey) return next(e)

    const [profileRes, recall] = await Promise.all([
      getAgentProfile($, rt.api, selection).catch(() => null),
      buildDynamicRecallContext($, rt.api, selection, query, rt.config.layers),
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
    const profileKey = `${sessionId}:${selection.agentId}`
    if (profileRes && !rt.composeObserved && rt.lastContextProfileKey !== profileKey) {
      const profileText = formatExpertProfileSection(selection, profileRes, {
        includeSkillIndex: rt.config.skillIndex,
        enableTools: rt.config.enableTools,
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

    if (OUR_TOOL_SET.has(e.tool)) {
      try {
        const scope = await resolveToolScope($, rt)
        const text = await executeAssetTool($, rt.api, scope, e.tool, toolArgs, async record => {
          const now = await $.clock.now()
          await update($, activityAtom, prev => ({
            ...prev,
            update: { at: now, ...record },
          }))
        })
        return { result: text }
      } catch (error) {
        return { result: errorMessage(error), isError: true }
      }
    }

    const result = await next(e)

    if (rt.configured && isEndpointActive(rt) && e.agentId === undefined && rt.turnTools.length < TOOL_ENTRY_LIMIT) {
      const flags = effectiveFlags(rt.config, rt.toggles)
      if (flags.skillLearning) {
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
    }

    return result
  }).catch((_, e, next) => (OUR_TOOL_SET.has(e.tool) ? { result: 'Agent Memory tool failed.', isError: true } : next(e)))

  // ── Async write-back & serialized skill learning on turn completion ──────

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (!rt.configured || !isEndpointActive(rt) || e.agentId !== undefined) return result

    const userText = cleanWriteBackText(rt.lastUserText)
    const assistantText = (e.answer || '').trim()
    const capturedTools = rt.turnTools.slice()
    rt.lastUserText = ''
    rt.turnTools = []

    const flags = effectiveFlags(rt.config, rt.toggles)
    if (!flags.writeMemory && !flags.skillLearning) return result

    const selection = rt.selection
    if (!selection) return result

    const sessionId = await getSessionId($, rt)
    const gen = rt.generation

    if (flags.writeMemory) {
      const minChars = rt.config.writeMinChars
      if (minChars > 0 && userText.length < minChars) {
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

    if (cmd === 'status' || cmd === 'health') {
      await refreshEndpointContext($, rt, { reloadLabels: true, syncIfActivated: false })
      await syncCatalog($, rt, false)
      const health = await runHealthCheck($, rt)
      const flags = effectiveFlags(rt.config, rt.toggles)
      const lines = [
        `Hub: ${rt.config.hubUrl} (instance=${rt.config.instanceId})`,
        `Kernel: ${kernelBaseOf(rt.config)}`,
        `Model: ${rt.currentModel || '(unknown)'}`,
        msg(
          locale,
          `模型状态：${rt.endpointActive ? '已启用' : `已忽略（${rt.endpointReason}）`}`,
          `Model status: ${rt.endpointActive ? 'active' : `ignored (${rt.endpointReason})`}`,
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

    if (cmd === 'list' || cmd === 'ls') {
      await syncCatalog($, rt, true)
      if (rt.teams.length === 0) {
        return { text: msg(locale, '未获取到任何可见团队。', 'No teams returned.') }
      }
      const lines: string[] = []
      for (const team of rt.teams) {
        const agents = await loadAgentsForTeam($, rt, team.teamId, false)
        const owned = agents.filter(agent => agent.owned)
        lines.push(`• ${team.name} (${team.teamId})`)
        if (owned.length === 0) {
          lines.push(msg(locale, '  (无本人名下专家)', '  (no owned experts)'))
        } else {
          for (const agent of owned) {
            const mark = rt.selection?.agentId === agent.agentId ? '*' : '-'
            const defTag = rt.serverDefault?.agentId === agent.agentId ? msg(locale, ' [默认]', ' [default]') : ''
            lines.push(`  ${mark} ${agent.name}${defTag} (${agent.agentId})${agent.description ? ` — ${agent.description}` : ''}`)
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
          if (!agent.owned) continue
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
      return { text: msg(locale, `未找到匹配「${arg}」的本人名下专家。`, `No owned expert matching "${arg}".`) }
    }

    return {
      text: msg(
        locale,
        '用法：/expert [list | use <名称/ID> | clear | status]',
        'Usage: /expert [list | use <name/id> | clear | status]',
      ),
    }
  })

  // ── UI rendering hooks: AbovePrompt, SessionMode, Pane ───────────────────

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
    if (e.props.hasSurvey || !supportsAbovePrompt(e.surface)) return next(e)
    const [ui, catalog, health, activity, toggles] = await Promise.all([
      read($, uiAtom),
      read($, catalogAtom),
      read($, healthAtom),
      read($, activityAtom),
      read($, togglesAtom),
    ])
    const flags = effectiveFlags(rt.config, toggles)
    if (!flags.showSelectorBar) return next(e)

    const liveModel = await safeGetSessionModel($)
    const effectiveModel = liveModel || ui.currentModel
    const verdict = evaluateActivation(
      rt.config,
      toggles,
      ui.currentBaseUrl,
      effectiveModel,
      lookupModelLabel(rt.modelLabels, effectiveModel),
      ui.ignoredModels,
    )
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
    const [ui, catalog, health, activity, memory, toggles] = await Promise.all([
      read($, uiAtom),
      read($, catalogAtom),
      read($, healthAtom),
      read($, activityAtom),
      read($, memoryAtom),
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
      toggles,
      actions: {
        setTab: async tab => {
          await update($, uiAtom, prev => ({ ...prev, tab }))
          if (tab === 'memory') {
            const mem = await read($, memoryAtom)
            void loadMemoryLayer($, rt, mem.layer, mem.query, 0)
          } else if (tab === 'diagnostics') {
            void runHealthCheck($, rt)
          }
        },
        setSearch: async query => {
          await update($, uiAtom, prev => ({ ...prev, search: query }))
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
        toggleMemoryExpand: itemKey => toggleMemoryExpandAction($, rt, itemKey),
        toggleFlag: key => toggleFlagAction($, rt, key),
        toggleIgnoreCurrentModel: () => toggleIgnoreCurrentModelAction($, rt, 'toggle').then(() => undefined),
        closePane: () => $.ui.close({ id: PANE_ID }),
      },
    })
  })
}
