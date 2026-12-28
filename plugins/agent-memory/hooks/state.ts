import type { CoreEngineInterface } from 'claude-code'
import type {
  AgentMemoryActivity,
  AgentMemoryAssetsState,
  AgentMemoryBrowseState,
  AgentMemoryCatalogState,
  AgentMemoryHealth,
  AgentMemoryRuntimeToggles,
  AgentMemorySelection,
  AgentMemoryUiState,
} from '../types'

const SELECTIONS_LIMIT = 200

const STORE_SELECTIONS = 'selections-v1'
const STORE_WORKSPACE_SELECTIONS = 'workspace-selections-v1'
const STORE_LAST_SELECTION = 'last-selection-v1'
const STORE_CLEARED_SESSIONS = 'cleared-sessions-v1'
const STORE_TOGGLES = 'toggles-v1'
const STORE_IGNORED_MODELS = 'ignored-models-v1'
const STORE_ALLOWED_WORKSPACES = 'allowed-workspaces-v1'
const STORE_IGNORED_WORKSPACES = 'ignored-workspaces-v1'

export const initialUiState: AgentMemoryUiState = {
  activeTeamId: '',
  tab: 'experts',
  search: '',
  taskDraft: '',
  promptDraft: '',
  editingPrompt: false,
  barPicker: 'none',
  barSearch: '',
  barScrollOffset: 0,
  pendingPrompt: '',
  pendingPromptAutoSend: false,
  currentModel: '',
  currentBaseUrl: '',
  currentWorkspace: '',
  ignoredModels: [],
  allowedWorkspaces: [],
  ignoredWorkspaces: [],
  knownWorkspaces: [],
  workspaceDraft: '',
  endpointActive: true,
  endpointReason: '',
  sessionSkipped: false,
  firstTurnAsking: false,
  firstTurnAborted: false,
  loading: false,
  error: '',
  proxyWarning: '',
  locale: 'zh',
}

export const initialCatalogState: AgentMemoryCatalogState = {
  teams: [],
  agentsByTeam: {},
  tasksByTeam: {},
  selection: null,
  activeTask: null,
  serverDefault: null,
  bindings: null,
  borrowedMemories: [],
  identity: null,
}

export const initialHealthState: AgentMemoryHealth = {
  state: 'idle',
  services: [],
}

export const initialActivityState: AgentMemoryActivity = {}

export const initialMemoryState: AgentMemoryBrowseState = {
  layer: 'L0',
  query: '',
  timeRange: 'all',
  sourceBlockId: '',
  sourceName: '',
  items: [],
  counts: null,
  total: null,
  offset: 0,
  expandedIds: [],
  confirmDeleteId: '',
  editingItemId: '',
  editDraft: '',
  generationLogs: [],
  loading: false,
  error: '',
}

export const initialAssetsState: AgentMemoryAssetsState = {
  knowledge: [],
  skills: [],
  sharedMemories: [],
  localSkills: [],
  loading: false,
  busyKey: '',
  notice: '',
  error: '',
}

export const initialTogglesState: AgentMemoryRuntimeToggles = {}

type StoreHost = Pick<CoreEngineInterface, 'store'>

function isSelection(value: unknown): value is AgentMemorySelection {
  if (!value || typeof value !== 'object') return false
  const record = value as Partial<AgentMemorySelection>
  return typeof record.teamId === 'string' && record.teamId !== '' &&
    typeof record.agentId === 'string' && record.agentId !== '' &&
    typeof record.teamName === 'string' &&
    typeof record.agentName === 'string'
}

async function readSelectionsMap($: StoreHost): Promise<Record<string, AgentMemorySelection>> {
  const raw = await $.store.get(STORE_SELECTIONS)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const result: Record<string, AgentMemorySelection> = {}
  for (const [sessionId, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (sessionId !== '' && isSelection(entry)) result[sessionId] = entry
  }
  return result
}

async function readWorkspaceSelectionsMap($: StoreHost): Promise<Record<string, AgentMemorySelection>> {
  const raw = await $.store.get(STORE_WORKSPACE_SELECTIONS)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const result: Record<string, AgentMemorySelection> = {}
  for (const [workspaceKey, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (workspaceKey !== '' && isSelection(entry)) result[workspaceKey] = entry
  }
  return result
}

async function readClearedList($: StoreHost): Promise<string[]> {
  const raw = await $.store.get(STORE_CLEARED_SESSIONS)
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is string => typeof item === 'string' && item !== '')
}

async function readToggles($: StoreHost): Promise<AgentMemoryRuntimeToggles> {
  const raw = await $.store.get(STORE_TOGGLES)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const record = raw as Record<string, unknown>
  const out: AgentMemoryRuntimeToggles = {}
  if (typeof record.useServerDefault === 'boolean') out.useServerDefault = record.useServerDefault
  if (typeof record.projectAutoMatch === 'boolean') out.projectAutoMatch = record.projectAutoMatch
  if (typeof record.pickOnFirstTurn === 'boolean') out.pickOnFirstTurn = record.pickOnFirstTurn
  if (typeof record.requireMatchingBaseUrl === 'boolean') out.requireMatchingBaseUrl = record.requireMatchingBaseUrl
  if (typeof record.injectMemory === 'boolean') out.injectMemory = record.injectMemory
  if (typeof record.knowledgeIndex === 'boolean') out.knowledgeIndex = record.knowledgeIndex
  if (typeof record.includeBorrowedMemories === 'boolean') out.includeBorrowedMemories = record.includeBorrowedMemories
  if (typeof record.writeMemory === 'boolean') out.writeMemory = record.writeMemory
  if (typeof record.skillLearning === 'boolean') out.skillLearning = record.skillLearning
  if (typeof record.allowSkillWrite === 'boolean') out.allowSkillWrite = record.allowSkillWrite
  if (typeof record.allowWikiWrite === 'boolean') out.allowWikiWrite = record.allowWikiWrite
  if (typeof record.assetReflection === 'boolean') out.assetReflection = record.assetReflection
  if (typeof record.showSelectorBar === 'boolean') out.showSelectorBar = record.showSelectorBar
  return out
}

async function readStringList($: StoreHost, key: string): Promise<string[]> {
  const raw = await $.store.get(key)
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
}

export type PersistedSnapshot = {
  sessionSelection: AgentMemorySelection | null
  workspaceSelection: AgentMemorySelection | null
  lastSelection: AgentMemorySelection | null
  recentSelections: AgentMemorySelection[]
  isCleared: boolean
  toggles: AgentMemoryRuntimeToggles
  ignoredModels: string[]
  allowedWorkspaces: string[]
  ignoredWorkspaces: string[]
  knownWorkspaces: string[]
}

export async function loadPersistedState(
  $: StoreHost,
  sessionId: string,
  workspaceKey = '',
  fallbackWorkspaceKey = '',
): Promise<PersistedSnapshot> {
  const [map, workspaceMap, rawLast, cleared, toggles, ignoredModels, allowedWorkspaces, ignoredWorkspaces] = await Promise.all([
    readSelectionsMap($),
    readWorkspaceSelectionsMap($),
    $.store.get(STORE_LAST_SELECTION),
    readClearedList($),
    readToggles($),
    readStringList($, STORE_IGNORED_MODELS),
    readStringList($, STORE_ALLOWED_WORKSPACES),
    readStringList($, STORE_IGNORED_WORKSPACES),
  ])
  const lastSelection = isSelection(rawLast) ? rawLast : null
  const recentCandidates: AgentMemorySelection[] = [
    ...(lastSelection ? [lastSelection] : []),
    ...Object.values(workspaceMap),
    ...Object.values(map),
  ].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  const seenAgentIds = new Set<string>()
  const recentSelections: AgentMemorySelection[] = []
  for (const item of recentCandidates) {
    if (seenAgentIds.has(item.agentId)) continue
    seenAgentIds.add(item.agentId)
    recentSelections.push(item)
    if (recentSelections.length >= 10) break
  }
  return {
    sessionSelection: sessionId ? (map[sessionId] ?? null) : null,
    workspaceSelection: (workspaceKey ? workspaceMap[workspaceKey] : undefined) ??
      (fallbackWorkspaceKey ? workspaceMap[fallbackWorkspaceKey] : undefined) ??
      null,
    lastSelection,
    recentSelections,
    isCleared: sessionId !== '' && cleared.includes(sessionId),
    toggles,
    ignoredModels,
    allowedWorkspaces,
    ignoredWorkspaces,
    knownWorkspaces: Object.keys(workspaceMap),
  }
}

export async function saveSessionSelection(
  $: StoreHost,
  sessionId: string,
  selection: AgentMemorySelection,
  now: number,
  options?: { updateLastLocal?: boolean; workspaceKey?: string },
): Promise<AgentMemorySelection> {
  const stamped: AgentMemorySelection = { ...selection, updatedAt: now }
  const map = await readSelectionsMap($)
  if (sessionId !== '') {
    delete map[sessionId]
    map[sessionId] = stamped
    const keys = Object.keys(map)
    if (keys.length > SELECTIONS_LIMIT) {
      for (const stale of keys.slice(0, keys.length - SELECTIONS_LIMIT)) delete map[stale]
    }
    await $.store.set(STORE_SELECTIONS, map)
    const cleared = (await readClearedList($)).filter(id => id !== sessionId)
    await $.store.set(STORE_CLEARED_SESSIONS, cleared)
  }
  if (options?.updateLastLocal !== false) {
    await $.store.set(STORE_LAST_SELECTION, stamped)
    const wsKey = (options?.workspaceKey ?? '').trim()
    if (wsKey !== '') {
      const wsMap = await readWorkspaceSelectionsMap($)
      delete wsMap[wsKey]
      wsMap[wsKey] = stamped
      const wsKeys = Object.keys(wsMap)
      if (wsKeys.length > SELECTIONS_LIMIT) {
        for (const stale of wsKeys.slice(0, wsKeys.length - SELECTIONS_LIMIT)) delete wsMap[stale]
      }
      await $.store.set(STORE_WORKSPACE_SELECTIONS, wsMap)
    }
  }
  return stamped
}

export async function clearSessionSelection($: StoreHost, sessionId: string): Promise<void> {
  if (sessionId === '') return
  const map = await readSelectionsMap($)
  if (sessionId in map) {
    delete map[sessionId]
    await $.store.set(STORE_SELECTIONS, map)
  }
  const cleared = [...(await readClearedList($)).filter(id => id !== sessionId), sessionId].slice(-SELECTIONS_LIMIT)
  await $.store.set(STORE_CLEARED_SESSIONS, cleared)
}

export async function saveRuntimeToggles($: StoreHost, toggles: AgentMemoryRuntimeToggles): Promise<void> {
  await $.store.set(STORE_TOGGLES, toggles)
}

export async function saveIgnoredModels($: StoreHost, models: readonly string[]): Promise<void> {
  await $.store.set(STORE_IGNORED_MODELS, [...new Set(models.filter(item => item.trim() !== ''))])
}

export async function saveAllowedWorkspaces($: StoreHost, rules: readonly string[]): Promise<void> {
  await $.store.set(STORE_ALLOWED_WORKSPACES, [...new Set(rules.map(item => item.trim()).filter(Boolean))])
}

export async function saveIgnoredWorkspaces($: StoreHost, rules: readonly string[]): Promise<void> {
  await $.store.set(STORE_IGNORED_WORKSPACES, [...new Set(rules.map(item => item.trim()).filter(Boolean))])
}
