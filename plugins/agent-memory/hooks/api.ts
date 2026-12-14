import type { CoreEngineInterface, HttpInit } from 'claude-code'
import type {
  AgentMemoryAgent,
  AgentMemoryBindings,
  AgentMemoryHealth,
  AgentMemoryHit,
  AgentMemoryLayer,
  AgentMemoryLayerCounts,
  AgentMemorySelection,
  AgentMemoryServerDefault,
  AgentMemoryServiceHealth,
  AgentMemoryTeam,
} from '../types'
import { isConfigured, kernelBaseOf, parseLayers } from './config'
import type { AgentMemoryConfig } from './config'

export type ApiHost = Pick<CoreEngineInterface, 'http' | 'clock'>

export type KnowledgeResource = {
  knowledge_id: string
  name: string
  type: string
  service_url: string
  summary?: string
  repo_url?: string
  branch?: string
  updated_at?: string
  created_at?: string
}

export type SkillSummary = {
  skill_id: string
  name: string
  description: string
  version?: string | number
}

export type SkillDetail = {
  skill_id: string
  name: string
  version?: string | number
  content: string
}

export type KnowledgeToolEntry = {
  name: string
  description?: string
  params?: unknown
}

export type ConversationEntry = {
  role: 'user' | 'assistant' | 'tool_call' | 'tool_result'
  content: string
  tool_name?: string
  tool_call_id?: string
}

export type AgentDetailInfo = {
  agentId: string
  teamId: string
  name: string
  description: string
  prompt: string
}

export type L2SceneEntry = {
  path: string
  summary?: string
  updatedAt?: string
}

export type AgentProfileBundle = {
  detail: AgentDetailInfo
  l3Content: string
  l2Scenes: L2SceneEntry[]
  skillListing: string | null
  ms: number
  error?: string
}

type Envelope = {
  code?: number
  message?: string
  data?: unknown
}

type TimedCache<T> = { at: number; value: T }

export type AgentMemoryApiContext = {
  config: AgentMemoryConfig
  identityCache: { userId: string; username: string } | null
  teamsCache: TimedCache<AgentMemoryTeam[]> | null
  serverDefaultCache: TimedCache<AgentMemoryServerDefault | null> | null
  agentsCache: Map<string, TimedCache<AgentMemoryAgent[]>>
  agentDetailCache: Map<string, TimedCache<AgentDetailInfo>>
  profileCache: Map<string, TimedCache<AgentProfileBundle>>
  blocksCache: Map<string, { blockId: string; counts: AgentMemoryLayerCounts | null }>
  knowledgeCache: Map<string, TimedCache<KnowledgeResource[]>>
  bindingsCache: Map<string, TimedCache<AgentMemoryBindings | null>>
  skillIndexCache: Map<string, TimedCache<string | null>>
}

export function createApiContext(config: AgentMemoryConfig): AgentMemoryApiContext {
  return {
    config,
    identityCache: null,
    teamsCache: null,
    serverDefaultCache: null,
    agentsCache: new Map(),
    agentDetailCache: new Map(),
    profileCache: new Map(),
    blocksCache: new Map(),
    knowledgeCache: new Map(),
    bindingsCache: new Map(),
    skillIndexCache: new Map(),
  }
}

export function clearApiCaches(api: AgentMemoryApiContext): void {
  api.identityCache = null
  api.teamsCache = null
  api.serverDefaultCache = null
  api.agentsCache.clear()
  api.agentDetailCache.clear()
  api.profileCache.clear()
  api.blocksCache.clear()
  api.knowledgeCache.clear()
  api.bindingsCache.clear()
  api.skillIndexCache.clear()
}

function asObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function authHeaders(config: AgentMemoryConfig): Record<string, string> {
  if (config.userKey === '') throw new Error('Memory Hub userKey is not configured.')
  return {
    'X-Tdai-Service-Id': config.instanceId,
    'X-Tdai-User-Key': config.userKey,
    'Content-Type': 'application/json',
  }
}

async function fetchJson($: ApiHost, url: string, init: HttpInit, timeoutMs: number, label: string): Promise<Envelope> {
  const timer = new AbortController()
  const request = $.http.fetch(url, init).finally(() => timer.abort())
  const timeout = $.clock.sleep(timeoutMs, { signal: timer.signal }).then(
    () => {
      throw new Error(`${label}: request timed out after ${timeoutMs}ms`)
    },
    () => new Promise<never>(() => {}),
  )
  const response = await Promise.race([request, timeout])
  let payload: unknown = null
  try {
    payload = JSON.parse(response.text)
  } catch {
    payload = null
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(`${label}: unreadable response (HTTP ${response.status})`)
  }
  return payload as Envelope
}

async function hub(
  $: ApiHost,
  api: AgentMemoryApiContext,
  rpc: string,
  body: Record<string, unknown>,
  requireKey = true,
): Promise<Record<string, unknown>> {
  if (api.config.hubUrl === '') throw new Error('Memory Hub URL is not configured.')
  const headers: Record<string, string> = requireKey
    ? authHeaders(api.config)
    : { 'X-Tdai-Service-Id': api.config.instanceId, 'Content-Type': 'application/json' }
  const payload = await fetchJson(
    $,
    `${api.config.hubUrl}/api/v1/meta/${rpc}`,
    { method: 'POST', headers, body: JSON.stringify(body) },
    api.config.timeoutMs,
    `hub ${rpc}`,
  )
  if (payload.code !== 0) {
    throw new Error(`hub ${rpc}: ${payload.message ?? `code ${payload.code}`}`)
  }
  return asObject(payload.data)
}

async function chatMemory(
  $: ApiHost,
  api: AgentMemoryApiContext,
  method: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (api.config.hubUrl === '') throw new Error('Memory Hub URL is not configured.')
  const payload = await fetchJson(
    $,
    `${api.config.hubUrl}/api/v1/chat-memory/${method}`,
    { method: 'POST', headers: authHeaders(api.config), body: JSON.stringify(body) },
    api.config.timeoutMs,
    `chat-memory ${method}`,
  )
  if (payload.code !== 0) {
    throw new Error(`chat-memory ${method}: ${payload.message ?? `code ${payload.code}`}`)
  }
  return asObject(payload.data)
}

async function kernel(
  $: ApiHost,
  api: AgentMemoryApiContext,
  path: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  const base = kernelBaseOf(api.config)
  if (base === '') throw new Error('Kernel API URL is not configured.')
  const headers = {
    ...authHeaders(api.config),
    Authorization: `Bearer ${api.config.userKey}`,
  }
  const payload = await fetchJson(
    $,
    `${base}${path}`,
    { method: 'POST', headers, body: JSON.stringify(body) },
    Math.min(8500, Math.round(api.config.timeoutMs * 1.4)),
    `kernel ${path}`,
  )
  if (payload.code !== 0) {
    throw new Error(`kernel ${path}: ${payload.message ?? `code ${payload.code}`}`)
  }
  return payload.data ?? {}
}

function rewriteDockerHost(serviceUrl: string, hubUrl: string): string | null {
  try {
    const target = new URL(serviceUrl)
    const hub = new URL(hubUrl)
    if (target.hostname === hub.hostname) return null
    target.hostname = hub.hostname
    return target.toString().replace(/\/+$/, '')
  } catch {
    return null
  }
}

/** Knowledge service routes tenants by X-Tdai-Service-Id only; userKey never leaves for it. */
async function knowledgeService(
  $: ApiHost,
  api: AgentMemoryApiContext,
  serviceUrl: string,
  path: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const base = serviceUrl.trim().replace(/\/+$/, '')
  const init: HttpInit = {
    method: 'POST',
    headers: { 'X-Tdai-Service-Id': api.config.instanceId, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }
  const timeout = Math.min(8500, Math.round(api.config.timeoutMs * 1.5))
  let payload: Envelope
  try {
    payload = await fetchJson($, `${base}${path}`, init, timeout, `knowledge ${path}`)
  } catch (primaryError) {
    // Docker deployments often advertise internal service hostnames (e.g. http://memory-knowledge:8424).
    const fallbackBase = rewriteDockerHost(base, api.config.hubUrl)
    if (!fallbackBase) throw primaryError
    payload = await fetchJson($, `${fallbackBase}${path}`, init, timeout, `knowledge ${path}`)
  }
  if (payload.code !== undefined && payload.code !== 0) {
    throw new Error(`knowledge ${path}: ${payload.message ?? `code ${payload.code}`}`)
  }
  return asObject(payload.data)
}

export async function getIdentity($: ApiHost, api: AgentMemoryApiContext, force = false): Promise<{ userId: string; username: string }> {
  if (!force && api.identityCache) return api.identityCache
  const data = await hub($, api, 'auth/verify', { user_key: api.config.userKey }, false)
  const user = asObject(data.user)
  const userId = typeof user.user_id === 'string' ? user.user_id : ''
  if (userId === '') throw new Error('auth/verify returned no user_id')
  api.identityCache = { userId, username: typeof user.username === 'string' ? user.username : '' }
  return api.identityCache
}

export async function listTeams($: ApiHost, api: AgentMemoryApiContext, force = false): Promise<AgentMemoryTeam[]> {
  const now = await $.clock.now()
  if (!force && api.teamsCache && now - api.teamsCache.at < api.config.refreshMs) {
    return api.teamsCache.value
  }
  const me = await getIdentity($, api, force)
  const data = await hub($, api, 'team/list', { user_id: me.userId })
  const rawItems = Array.isArray(data.items) ? data.items : []
  const items: AgentMemoryTeam[] = rawItems
    .map(asObject)
    .filter(item => typeof item.team_id === 'string' && item.team_id !== '')
    .map(item => ({
      teamId: String(item.team_id),
      name: String(item.name ?? item.team_id),
    }))
  api.teamsCache = { at: now, value: items }
  return items
}

export async function listAgents($: ApiHost, api: AgentMemoryApiContext, teamId: string, force = false): Promise<AgentMemoryAgent[]> {
  if (teamId === '') return []
  const now = await $.clock.now()
  const cached = api.agentsCache.get(teamId)
  if (!force && cached && now - cached.at < api.config.refreshMs) {
    return cached.value
  }
  const me = await getIdentity($, api)
  const data = await hub($, api, 'agent/list', { team_id: teamId, limit: 100 })
  const rawItems = Array.isArray(data.items) ? data.items : []
  const items: AgentMemoryAgent[] = rawItems
    .map(asObject)
    .filter(item => typeof item.agent_id === 'string' && item.agent_id !== '')
    .map(item => ({
      agentId: String(item.agent_id),
      name: String(item.name ?? item.agent_id),
      description: String(item.description ?? ''),
      prompt: typeof item.prompt === 'string' ? item.prompt : '',
      status: String(item.status ?? 'active'),
      owned: item.owner_user_id === me.userId,
    }))
  api.agentsCache.set(teamId, { at: now, value: items })
  return items
}

export async function getAgentDetail(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: Pick<AgentMemorySelection, 'teamId' | 'agentId' | 'agentName'>,
  force = false,
): Promise<AgentDetailInfo> {
  const now = await $.clock.now()
  const cached = api.agentDetailCache.get(selection.agentId)
  if (!force && cached && now - cached.at < api.config.refreshMs * 6) {
    return cached.value
  }
  const fallbackFromList = (): AgentDetailInfo => {
    const listed = api.agentsCache.get(selection.teamId)?.value.find(item => item.agentId === selection.agentId)
    return {
      agentId: selection.agentId,
      teamId: selection.teamId,
      name: listed?.name || selection.agentName || selection.agentId,
      description: listed?.description ?? '',
      prompt: listed?.prompt ?? '',
    }
  }
  try {
    const data = await hub($, api, 'agent/get', { agent_id: selection.agentId })
    const fallback = fallbackFromList()
    const detail: AgentDetailInfo = {
      agentId: typeof data.agent_id === 'string' && data.agent_id !== '' ? data.agent_id : selection.agentId,
      teamId: typeof data.team_id === 'string' && data.team_id !== '' ? data.team_id : selection.teamId,
      name: typeof data.name === 'string' && data.name.trim() !== '' ? data.name.trim() : fallback.name,
      description: typeof data.description === 'string' ? data.description.trim() : fallback.description,
      prompt: typeof data.prompt === 'string' ? data.prompt.trim() : fallback.prompt,
    }
    api.agentDetailCache.set(selection.agentId, { at: now, value: detail })
    return detail
  } catch {
    const fallback = fallbackFromList()
    api.agentDetailCache.set(selection.agentId, { at: now, value: fallback })
    return fallback
  }
}

export function stripSceneNavigation(content: string): string {
  const idx = content.indexOf('## 🗺️ Scene Navigation')
  if (idx === -1) return content.trim()
  return content.slice(0, idx).replace(/\s*-{3,}\s*$/, '').trim()
}

export async function getL3CoreMemory(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  force = false,
): Promise<string> {
  const { blockId } = await getBlockInfo($, api, selection.teamId, selection.agentId, force)
  const data = await chatMemory($, api, 'layer', { block_id: blockId, layer: 'L3', limit: 1, offset: 0 })
  const items = Array.isArray(data.items) ? data.items.map(asObject) : []
  const body = typeof items[0]?.body === 'string' ? items[0].body : ''
  return stripSceneNavigation(body)
}

export async function listL2Scenes(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  force = false,
): Promise<L2SceneEntry[]> {
  const { blockId } = await getBlockInfo($, api, selection.teamId, selection.agentId, force)
  const data = await chatMemory($, api, 'layer', { block_id: blockId, layer: 'L2', limit: 100, offset: 0 })
  const items = Array.isArray(data.items) ? data.items.map(asObject) : []
  return items
    .map(item => {
      const path = typeof item.title === 'string' && item.title.trim() !== ''
        ? item.title.trim()
        : typeof item.id === 'string'
          ? item.id.trim()
          : ''
      if (path === '') return null
      const summary = typeof item.body === 'string' && item.body.trim() !== '' ? item.body.trim() : undefined
      const updatedAt = typeof item.created_at === 'string' && item.created_at !== '' ? item.created_at : undefined
      return { path, ...(summary ? { summary } : {}), ...(updatedAt ? { updatedAt } : {}) }
    })
    .filter((entry): entry is L2SceneEntry => entry !== null)
}

export async function readL2Scene(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  path: string,
): Promise<{ path: string; body: string; updatedAt?: string }> {
  const cleanPath = path.trim()
  if (cleanPath === '') throw new Error('L2 scene path is required.')
  const { blockId } = await getBlockInfo($, api, selection.teamId, selection.agentId)
  const data = await chatMemory($, api, 'layer', { block_id: blockId, layer: 'L2', path: cleanPath })
  const items = Array.isArray(data.items) ? data.items.map(asObject) : []
  const first = items[0]
  return {
    path: cleanPath,
    body: typeof first?.body === 'string' ? first.body.trim() : '',
    updatedAt: typeof first?.created_at === 'string' ? first.created_at : undefined,
  }
}

export function peekCachedAgentProfile(
  api: AgentMemoryApiContext,
  selection: Pick<AgentMemorySelection, 'teamId' | 'agentId'>,
): AgentProfileBundle | null {
  return api.profileCache.get(`${selection.teamId}:${selection.agentId}`)?.value ?? null
}

export async function getAgentProfile(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  options?: { force?: boolean; includeL3?: boolean; includeL2?: boolean; includeSkills?: boolean },
): Promise<AgentProfileBundle> {
  const key = `${selection.teamId}:${selection.agentId}`
  const now = await $.clock.now()
  const cached = api.profileCache.get(key)
  if (!options?.force && cached && now - cached.at < api.config.refreshMs * 6) {
    return cached.value
  }
  const startedAt = now
  const includeL3 = options?.includeL3 ?? api.config.layers.includes('L3')
  const includeL2 = options?.includeL2 ?? api.config.layers.includes('L2')
  const includeSkills = options?.includeSkills ?? api.config.skillIndex

  const [detailRes, l3Res, l2Res, skillsRes] = await Promise.allSettled([
    getAgentDetail($, api, selection, Boolean(options?.force)),
    includeL3 ? getL3CoreMemory($, api, selection, Boolean(options?.force)) : Promise.resolve(''),
    includeL2 ? listL2Scenes($, api, selection, Boolean(options?.force)) : Promise.resolve([] as L2SceneEntry[]),
    includeSkills ? getSkillIndex($, api, selection.teamId, selection.agentId) : Promise.resolve(null),
  ])

  const finishedAt = await $.clock.now()
  const errors: string[] = []
  const detail: AgentDetailInfo = detailRes.status === 'fulfilled'
    ? detailRes.value
    : {
      agentId: selection.agentId,
      teamId: selection.teamId,
      name: selection.agentName,
      description: '',
      prompt: '',
    }
  if (detailRes.status === 'rejected') {
    errors.push(detailRes.reason instanceof Error ? detailRes.reason.message : String(detailRes.reason))
  }
  const l3Content = l3Res.status === 'fulfilled' ? l3Res.value : ''
  if (l3Res.status === 'rejected') {
    errors.push(l3Res.reason instanceof Error ? l3Res.reason.message : String(l3Res.reason))
  }
  const l2Scenes = l2Res.status === 'fulfilled' ? l2Res.value : []
  if (l2Res.status === 'rejected') {
    errors.push(l2Res.reason instanceof Error ? l2Res.reason.message : String(l2Res.reason))
  }
  const skillListing = skillsRes.status === 'fulfilled' ? skillsRes.value : null

  const bundle: AgentProfileBundle = {
    detail,
    l3Content,
    l2Scenes,
    skillListing,
    ms: Math.max(0, finishedAt - startedAt),
    ...(errors.length > 0 ? { error: errors[0] } : {}),
  }
  api.profileCache.set(key, { at: finishedAt, value: bundle })
  return bundle
}

export async function getUserSessionDefault(
  $: ApiHost,
  api: AgentMemoryApiContext,
  teams: readonly AgentMemoryTeam[],
  force = false,
): Promise<AgentMemoryServerDefault | null> {
  const now = await $.clock.now()
  if (!force && api.serverDefaultCache && now - api.serverDefaultCache.at < api.config.refreshMs) {
    return api.serverDefaultCache.value
  }
  try {
    const me = await getIdentity($, api, force)
    const data = await hub($, api, 'user-session-default/get', { user_id: me.userId })
    const teamId = typeof data.team_id === 'string' ? data.team_id.trim() : ''
    const agentId = typeof data.agent_id === 'string' ? data.agent_id.trim() : ''
    const taskId = typeof data.task_id === 'string' ? data.task_id.trim() : 'default'
    if (teamId === '' || agentId === '') {
      api.serverDefaultCache = { at: now, value: null }
      return null
    }
    const team = teams.find(item => item.teamId === teamId)
    if (!team) {
      api.serverDefaultCache = { at: now, value: null }
      return null
    }
    const agents = await listAgents($, api, teamId, force)
    const agent = agents.find(item => item.agentId === agentId && item.owned)
    if (!agent) {
      api.serverDefaultCache = { at: now, value: null }
      return null
    }
    const resolved: AgentMemoryServerDefault = {
      teamId: team.teamId,
      teamName: team.name,
      agentId: agent.agentId,
      agentName: agent.name,
      taskId: taskId || 'default',
    }
    api.serverDefaultCache = { at: now, value: resolved }
    return resolved
  } catch {
    // Older Agent Memory servers without user-session-default/get degrade cleanly to null.
    api.serverDefaultCache = { at: now, value: null }
    return null
  }
}

export async function findOwnedAgent($: ApiHost, api: AgentMemoryApiContext, agentId: string): Promise<AgentMemorySelection | null> {
  if (agentId === '') return null
  const teams = await listTeams($, api)
  for (const team of teams) {
    const agents = await listAgents($, api, team.teamId)
    const match = agents.find(agent => agent.agentId === agentId && agent.owned)
    if (match) {
      return {
        teamId: team.teamId,
        teamName: team.name,
        agentId: match.agentId,
        agentName: match.name,
      }
    }
  }
  return null
}

export async function findFirstOwnedAgent($: ApiHost, api: AgentMemoryApiContext): Promise<AgentMemorySelection | null> {
  const teams = await listTeams($, api)
  for (const team of teams) {
    const agents = await listAgents($, api, team.teamId)
    const owned = agents.find(agent => agent.owned)
    if (owned) {
      return {
        teamId: team.teamId,
        teamName: team.name,
        agentId: owned.agentId,
        agentName: owned.name,
      }
    }
  }
  return null
}

const GENERIC_PROJECT_NAMES = new Set([
  'home', 'users', 'user', 'desktop', 'documents', 'downloads',
  'tmp', 'temp', 'work', 'project', 'projects', 'code', 'dev',
  'src', 'app', 'workspace', 'repos', 'git', 'root', 'var', 'opt',
])

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function projectMatchScore(projectName: string, agent: AgentMemoryAgent): number | null {
  const proj = projectName.trim().toLowerCase()
  if (proj.length < 3 || GENERIC_PROJECT_NAMES.has(proj)) return null
  const name = agent.name.trim().toLowerCase()
  const desc = agent.description.trim().toLowerCase()
  if (name === proj) return 0
  const boundaryRe = new RegExp(`(?:^|[^a-z0-9_-])${escapeRegExp(proj)}(?:$|[^a-z0-9_-])`, 'i')
  if (boundaryRe.test(name)) return 1
  if (boundaryRe.test(desc)) return 2
  if (proj.length >= 6 && (name.includes(proj) || desc.includes(proj))) return 3
  return null
}

export async function findOwnedAgentByProject(
  $: ApiHost,
  api: AgentMemoryApiContext,
  teams: readonly AgentMemoryTeam[],
  projectName: string,
  force = false,
): Promise<AgentMemorySelection | null> {
  const clean = projectName.trim().toLowerCase()
  if (clean.length < 3 || GENERIC_PROJECT_NAMES.has(clean)) return null
  let best: { rank: number; selection: AgentMemorySelection } | null = null
  for (const team of teams) {
    const agents = await listAgents($, api, team.teamId, force)
    for (const agent of agents) {
      if (!agent.owned) continue
      const rank = projectMatchScore(clean, agent)
      if (rank === null) continue
      if (!best || rank < best.rank) {
        best = {
          rank,
          selection: {
            teamId: team.teamId,
            teamName: team.name,
            agentId: agent.agentId,
            agentName: agent.name,
          },
        }
        if (rank === 0) return best.selection
      }
    }
  }
  return best?.selection ?? null
}

export async function getBlockInfo(
  $: ApiHost,
  api: AgentMemoryApiContext,
  teamId: string,
  agentId: string,
  force = false,
): Promise<{ blockId: string; counts: AgentMemoryLayerCounts | null }> {
  const key = `${teamId}:${agentId}`
  if (!force) {
    const cached = api.blocksCache.get(key)
    if (cached) return cached
  }
  const data = await chatMemory($, api, 'agent-fixed', { agent_id: agentId })
  const items = Array.isArray(data.items) ? data.items.map(asObject) : []
  const match = items.find(item => item.agent_id === agentId) ?? items[0]
  const id = match && typeof match.id === 'string' ? match.id : ''
  if (id === '') throw new Error('Agent has no memory block.')
  const rawCounts = match?.layer_counts
  const counts = rawCounts && typeof rawCounts === 'object' && !Array.isArray(rawCounts)
    ? (rawCounts as AgentMemoryLayerCounts)
    : null
  const info = { blockId: id, counts }
  api.blocksCache.set(key, info)
  return info
}

export async function recallMemories(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  query: string,
  overrides?: { layers?: AgentMemoryLayer[]; limit?: number; path?: string },
): Promise<AgentMemoryHit[]> {
  const { blockId } = await getBlockInfo($, api, selection.teamId, selection.agentId)
  const layers = overrides?.layers ?? api.config.layers
  const limit = overrides?.limit ?? api.config.topK
  const cleanQuery = query.trim()
  const cleanPath = (overrides?.path ?? '').trim()
  const collected: AgentMemoryHit[] = []
  const seen = new Set<string>()

  // Direct L2 scene file read when a path is specified.
  if (cleanPath !== '') {
    const scene = await readL2Scene($, api, selection, cleanPath)
    if (scene.body !== '') {
      return [{
        id: scene.path,
        title: scene.path,
        layer: 'L2',
        body: scene.body,
        createdAt: scene.updatedAt,
        score: null,
      }]
    }
    return []
  }

  for (const layer of layers) {
    if (layer === 'L3') {
      try {
        const core = await getL3CoreMemory($, api, selection)
        if (core !== '' && !seen.has(core)) {
          seen.add(core)
          collected.push({ id: 'core', title: 'core memory', layer: 'L3', body: core, score: null })
        }
      } catch {
        continue
      }
      continue
    }

    if (layer === 'L2') {
      try {
        const scenes = await listL2Scenes($, api, selection)
        const tokens = cleanQuery.toLowerCase().split(/\s+/).filter(Boolean)
        const matched = tokens.length === 0
          ? scenes.slice(0, limit)
          : scenes.filter(entry => {
            const hay = `${entry.path} ${entry.summary ?? ''}`.toLowerCase()
            return tokens.some(tok => hay.includes(tok))
          }).slice(0, limit)
        const targets = matched.length > 0 ? matched : (cleanQuery === '' ? scenes.slice(0, limit) : [])
        for (const entry of targets) {
          let body = entry.summary ?? ''
          if (body === '' && targets.length <= 3) {
            try {
              const full = await readL2Scene($, api, selection, entry.path)
              body = full.body
            } catch {
              body = ''
            }
          }
          const display = body !== '' ? body : entry.path
          if (seen.has(display)) continue
          seen.add(display)
          collected.push({
            id: entry.path,
            title: entry.path,
            layer: 'L2',
            body: display,
            createdAt: entry.updatedAt,
            score: null,
          })
          if (collected.length >= limit * 2) break
        }
      } catch {
        continue
      }
      continue
    }

    // L1 & L0 use /api/v1/chat-memory/search when query is present, else /layer.
    let data: Record<string, unknown>
    try {
      data = cleanQuery !== ''
        ? await chatMemory($, api, 'search', { block_id: blockId, layer, query: cleanQuery, limit })
        : await chatMemory($, api, 'layer', { block_id: blockId, layer, limit, offset: 0 })
    } catch {
      continue
    }
    const items = Array.isArray(data.items) ? data.items.map(asObject) : []
    for (const item of items) {
      const body = typeof item.body === 'string' ? item.body.trim() : ''
      if (body === '' || seen.has(body)) continue
      seen.add(body)
      collected.push({
        id: typeof item.id === 'string' ? item.id : '',
        title: typeof item.title === 'string' ? item.title : undefined,
        layer,
        body,
        role: typeof item.role === 'string' ? item.role : undefined,
        createdAt: typeof item.created_at === 'string' ? item.created_at : undefined,
        score: typeof item.score === 'number' ? item.score : null,
      })
      if (collected.length >= limit * 2) break
    }
    if (collected.length >= limit) break
  }
  return collected
}

export async function browseMemories(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  layer: AgentMemoryLayer,
  query: string,
  offset = 0,
  limit = 20,
): Promise<{ items: AgentMemoryHit[]; counts: AgentMemoryLayerCounts | null; total: number | null }> {
  const info = await getBlockInfo($, api, selection.teamId, selection.agentId, true)
  const trimmed = query.trim()
  // Hub /chat-memory/search only supports L0/L1; L2/L3 must use /chat-memory/layer.
  const canServerSearch = trimmed !== '' && (layer === 'L0' || layer === 'L1')
  const data = canServerSearch
    ? await chatMemory($, api, 'search', { block_id: info.blockId, layer, query: trimmed, limit })
    : await chatMemory($, api, 'layer', { block_id: info.blockId, layer, limit, offset })
  const rawItems = Array.isArray(data.items) ? data.items.map(asObject) : []
  let items: AgentMemoryHit[] = rawItems.map(item => ({
    id: typeof item.id === 'string' ? item.id : '',
    layer,
    body: typeof item.body === 'string' ? item.body : '',
    title: typeof item.title === 'string' ? item.title : '',
    role: typeof item.role === 'string' ? item.role : '',
    createdAt: typeof item.created_at === 'string' ? item.created_at : '',
    score: typeof item.score === 'number' ? item.score : null,
  }))
  if (trimmed !== '' && !canServerSearch) {
    const needle = trimmed.toLowerCase()
    items = items.filter(item => `${item.title ?? ''} ${item.id} ${item.body}`.toLowerCase().includes(needle))
  }
  const total = trimmed !== '' && !canServerSearch
    ? items.length
    : (typeof data.total === 'number' && Number.isFinite(data.total) ? data.total : null)
  return { items, counts: info.counts, total }
}

export async function importMemories(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  sessionId: string,
  messages: Array<{ role: 'user' | 'assistant'; content: string }>,
) {
  return chatMemory($, api, 'import', {
    team_id: selection.teamId,
    agent_id: selection.agentId,
    session_id: sessionId,
    messages,
  })
}

export async function updateMemory(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  layer: 'L1' | 'L2',
  id: string,
  content: string,
) {
  const { blockId } = await getBlockInfo($, api, selection.teamId, selection.agentId)
  return chatMemory($, api, 'layer-update', { block_id: blockId, layer, id, content })
}

export async function listKnowledgeResources($: ApiHost, api: AgentMemoryApiContext, teamId: string): Promise<KnowledgeResource[]> {
  const now = await $.clock.now()
  const cached = api.knowledgeCache.get(teamId)
  if (cached && now - cached.at < api.config.refreshMs * 6) return cached.value
  const data = asObject(await kernel($, api, '/v3/knowledge/list', { team_id: teamId, pagination: { limit: 200 } }))
  const rawItems = Array.isArray(data.items) ? data.items.map(asObject) : []
  const items: KnowledgeResource[] = rawItems
    .filter(item => typeof item.knowledge_id === 'string' && typeof item.service_url === 'string' && item.service_url !== '')
    .map(item => ({
      knowledge_id: String(item.knowledge_id),
      name: String(item.name ?? item.knowledge_id),
      type: String(item.type ?? 'wiki'),
      service_url: String(item.service_url),
      summary: typeof item.summary === 'string' ? item.summary : undefined,
      repo_url: typeof item.repo_url === 'string' ? item.repo_url : undefined,
      branch: typeof item.branch === 'string' ? item.branch : undefined,
      updated_at: typeof item.updated_at === 'string' ? item.updated_at : undefined,
      created_at: typeof item.created_at === 'string' ? item.created_at : undefined,
    }))
  api.knowledgeCache.set(teamId, { at: now, value: items })
  return items
}

export async function listAllKnowledgeResources($: ApiHost, api: AgentMemoryApiContext): Promise<KnowledgeResource[]> {
  const teams = await listTeams($, api)
  const merged: KnowledgeResource[] = []
  const seen = new Set<string>()
  for (const team of teams) {
    try {
      const items = await listKnowledgeResources($, api, team.teamId)
      for (const item of items) {
        if (seen.has(item.knowledge_id)) continue
        seen.add(item.knowledge_id)
        merged.push(item)
      }
    } catch {
      // One unreachable team must not hide resources from other teams.
    }
  }
  return merged
}

export async function getAgentBindings(
  $: ApiHost,
  api: AgentMemoryApiContext,
  agentId: string,
  force = false,
): Promise<AgentMemoryBindings | null> {
  if (agentId === '' || !api.config.respectBindings) return null
  const now = await $.clock.now()
  const cached = api.bindingsCache.get(agentId)
  if (!force && cached && now - cached.at < api.config.refreshMs * 6) return cached.value
  try {
    const data = await kernel($, api, '/v3/meta/agent-fixed-asset/list-with-detail', {
      agent_id: agentId,
      apply_visibility_filter: true,
      touch_usage: false,
    })
    const rawItems = Array.isArray(data)
      ? data.map(asObject)
      : Array.isArray(asObject(data).items)
        ? (asObject(data).items as unknown[]).map(asObject)
        : []
    const pick = (types: readonly string[]) =>
      rawItems
        .filter(item => types.includes(String(item.asset_type ?? '')))
        .map(item => String(item.asset_id ?? ''))
        .filter(id => id !== '')
    const value: AgentMemoryBindings = {
      skills: pick(['skill']),
      graphs: pick(['code_graph']),
      wikis: pick(['llm_wiki', 'wiki']),
      memories: pick(['chat_memory']),
    }
    api.bindingsCache.set(agentId, { at: now, value })
    return value
  } catch {
    api.bindingsCache.set(agentId, { at: now, value: null })
    return null
  }
}

export async function getScopedResources(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: { teamId: string; agentId: string },
): Promise<{ items: KnowledgeResource[]; bindings: AgentMemoryBindings | null }> {
  const items = await listAllKnowledgeResources($, api)
  if (selection.agentId === '') return { items, bindings: null }
  const bindings = await getAgentBindings($, api, selection.agentId)
  if (!bindings) return { items, bindings: null }
  const allowed = new Set([...bindings.wikis, ...bindings.graphs])
  return { items: items.filter(item => allowed.has(item.knowledge_id)), bindings }
}

export async function listKnowledgeTools(
  $: ApiHost,
  api: AgentMemoryApiContext,
  serviceUrl: string,
  knowledgeId: string,
): Promise<KnowledgeToolEntry[]> {
  const data = await knowledgeService($, api, serviceUrl, '/tools/list', { knowledge_id: knowledgeId })
  const tools = Array.isArray(data.tools) ? data.tools.map(asObject) : []
  return tools.map(tool => ({
    name: String(tool.name ?? ''),
    description: typeof tool.description === 'string' ? tool.description : '',
    params: tool.params,
  }))
}

export async function callKnowledgeTool(
  $: ApiHost,
  api: AgentMemoryApiContext,
  serviceUrl: string,
  knowledgeId: string,
  toolName: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return knowledgeService($, api, serviceUrl, '/tools/call', {
    knowledge_id: knowledgeId,
    tool_name: toolName,
    params,
  })
}

export async function getSkillIndex(
  $: ApiHost,
  api: AgentMemoryApiContext,
  teamId: string,
  agentId: string,
): Promise<string | null> {
  if (!api.config.skillIndex || agentId === '') return null
  const key = `${teamId}:${agentId}`
  const now = await $.clock.now()
  const cached = api.skillIndexCache.get(key)
  if (cached && now - cached.at < api.config.refreshMs * 6) return cached.value
  try {
    const data = asObject(await kernel($, api, '/v3/skill/listing', { team_id: teamId, agent_id: agentId }))
    const listing = typeof data.listing === 'string' ? data.listing.trim() : ''
    const value = listing === '' ? null : listing
    api.skillIndexCache.set(key, { at: now, value })
    return value
  } catch {
    api.skillIndexCache.set(key, { at: now, value: null })
    return null
  }
}

export async function searchSkills(
  $: ApiHost,
  api: AgentMemoryApiContext,
  teamId: string,
  query: string,
  topK: number,
): Promise<SkillSummary[]> {
  const data = asObject(await kernel($, api, '/v3/skill/search', {
    team_id: teamId,
    query,
    top_k: Math.max(1, Math.min(50, topK)),
    mode: 'hybrid',
  }))
  const rawItems = Array.isArray(data.items) ? data.items.map(asObject) : []
  return rawItems.map(item => ({
    skill_id: String(item.skill_id ?? ''),
    name: String(item.name ?? ''),
    description: String(item.description ?? ''),
    version: typeof item.version === 'string' || typeof item.version === 'number' ? item.version : undefined,
  }))
}

export async function getSkill(
  $: ApiHost,
  api: AgentMemoryApiContext,
  teamId: string,
  skillId: string,
): Promise<SkillDetail> {
  const data = asObject(await kernel($, api, '/v3/skill/get', {
    team_id: teamId,
    skill_id: skillId,
    include_content: true,
  }))
  return {
    skill_id: String(data.skill_id ?? skillId),
    name: String(data.name ?? skillId),
    version: typeof data.version === 'string' || typeof data.version === 'number' ? data.version : undefined,
    content: typeof data.content === 'string' ? data.content : '',
  }
}

export async function addSkillConversation(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  sessionId: string,
  messages: ConversationEntry[],
): Promise<{ status?: string; archivedReason?: string }> {
  const me = await getIdentity($, api)
  const data = asObject(await kernel($, api, '/v3/skill/conversation/add', {
    user_id: me.userId,
    team_id: selection.teamId,
    agent_id: selection.agentId,
    session_id: sessionId,
    messages,
  }))
  const archived = asObject(data.archived)
  return {
    status: typeof data.status === 'string' ? data.status : undefined,
    archivedReason: typeof archived.reason === 'string' ? archived.reason : undefined,
  }
}

export async function checkHealth($: ApiHost, api: AgentMemoryApiContext): Promise<AgentMemoryHealth> {
  const startedAt = await $.clock.now()
  if (!isConfigured(api.config)) {
    return {
      state: 'bad',
      checkedAt: startedAt,
      services: [],
      error: 'Hub URL or userKey is not configured.',
    }
  }
  try {
    const me = await getIdentity($, api, true)
    const teams = await listTeams($, api, true)
    let agentCount = 0
    let ownedCount = 0
    for (const team of teams) {
      const list = await listAgents($, api, team.teamId, true)
      agentCount += list.length
      ownedCount += list.filter(item => item.owned).length
    }
    const services: AgentMemoryServiceHealth[] = [
      { name: 'hub', url: api.config.hubUrl, ok: true, detail: `${me.username || me.userId}` },
    ]
    let sampleKnowledge: KnowledgeResource | null = null
    try {
      const resources = await listAllKnowledgeResources($, api)
      sampleKnowledge = resources[0] ?? null
      services.push({
        name: 'kernel',
        url: kernelBaseOf(api.config),
        ok: true,
        detail: `${resources.length} resources`,
      })
    } catch (error) {
      services.push({
        name: 'kernel',
        url: kernelBaseOf(api.config),
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      })
    }
    if (sampleKnowledge) {
      try {
        await listKnowledgeTools($, api, sampleKnowledge.service_url, sampleKnowledge.knowledge_id)
        services.push({
          name: 'knowledge',
          url: sampleKnowledge.service_url,
          ok: true,
          detail: sampleKnowledge.name,
        })
      } catch (error) {
        services.push({
          name: 'knowledge',
          url: sampleKnowledge.service_url,
          ok: false,
          detail: error instanceof Error ? error.message : String(error),
        })
      }
    }
    const finishedAt = await $.clock.now()
    return {
      state: services.every(service => service.ok) ? 'ok' : 'bad',
      checkedAt: finishedAt,
      latencyMs: Math.max(0, finishedAt - startedAt),
      user: me,
      teamCount: teams.length,
      agentCount,
      ownedCount,
      services,
    }
  } catch (error) {
    const finishedAt = await $.clock.now()
    return {
      state: 'bad',
      checkedAt: finishedAt,
      latencyMs: Math.max(0, finishedAt - startedAt),
      services: [{
        name: 'hub',
        url: api.config.hubUrl,
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      }],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export { parseLayers }
