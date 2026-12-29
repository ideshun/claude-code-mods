import type { CoreEngineInterface, HttpInit } from 'claude-code'
import type {
  AgentMemoryAgent,
  AgentMemoryBindings,
  AgentMemoryBorrowedSource,
  AgentMemoryGenerationLog,
  AgentMemoryHealth,
  AgentMemoryHit,
  AgentMemoryInstanceOption,
  AgentMemoryLayer,
  AgentMemoryLayerCounts,
  AgentMemorySelection,
  AgentMemoryServerDefault,
  AgentMemoryServiceHealth,
  AgentMemorySharedBlock,
  AgentMemorySkillItem,
  AgentMemoryTask,
  AgentMemoryTeam,
  AgentMemoryTimeRange,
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

export type BorrowedProfileBundle = {
  sourceName: string
  blockId: string
  l3Content: string
  l2Scenes: L2SceneEntry[]
}

export type AgentProfileBundle = {
  detail: AgentDetailInfo
  l3Content: string
  l2Scenes: L2SceneEntry[]
  skillListing: string | null
  knowledgeItems: KnowledgeResource[]
  borrowedProfiles: BorrowedProfileBundle[]
  ms: number
  error?: string
}

export type SkillResourceFile = {
  path: string
  content: string
  encoding?: 'utf-8' | 'base64'
  mime_type?: string
  is_executable?: boolean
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
  blocksCache: Map<string, { blockId: string; counts: AgentMemoryLayerCounts | null; borrowed: AgentMemoryBorrowedSource[] }>
  tasksCache: Map<string, TimedCache<AgentMemoryTask[]>>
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
    tasksCache: new Map(),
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
  api.tasksCache.clear()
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

async function hubApi(
  $: ApiHost,
  api: AgentMemoryApiContext,
  path: string,
  body: Record<string, unknown>,
  timeoutScale = 1,
): Promise<Record<string, unknown>> {
  if (api.config.hubUrl === '') throw new Error('Memory Hub URL is not configured.')
  const payload = await fetchJson(
    $,
    `${api.config.hubUrl}/api/v1/${path.replace(/^\/+/, '')}`,
    { method: 'POST', headers: authHeaders(api.config), body: JSON.stringify(body) },
    Math.min(8500, Math.round(api.config.timeoutMs * timeoutScale)),
    `hub ${path}`,
  )
  if (payload.code !== undefined && payload.code !== 0) {
    throw new Error(`hub ${path}: ${payload.message ?? `code ${payload.code}`}`)
  }
  return asObject(payload.data)
}

async function chatMemory(
  $: ApiHost,
  api: AgentMemoryApiContext,
  method: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return hubApi($, api, `chat-memory/${method}`, body)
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
      // kernel 侧已做 ACL 过滤（他人 private 不会出现在团队列表中），缺省按团队共享处理
      visibility: String(item.visibility ?? 'team'),
    }))
  api.agentsCache.set(teamId, { at: now, value: items })
  return items
}

/** 可供本会话选用/匹配的专家：本人创建，或团队共享（visibility=team）的他人专家。 */
export const isUsableExpert = (agent: AgentMemoryAgent, includeShared = false): boolean =>
  agent.owned || (includeShared && agent.visibility === 'team')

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

export async function getL3CoreMemoryByBlock(
  $: ApiHost,
  api: AgentMemoryApiContext,
  blockId: string,
): Promise<string> {
  const data = await chatMemory($, api, 'layer', { block_id: blockId, layer: 'L3', limit: 1, offset: 0 })
  const items = Array.isArray(data.items) ? data.items.map(asObject) : []
  const body = typeof items[0]?.body === 'string' ? items[0].body : ''
  return stripSceneNavigation(body)
}

export async function listL2ScenesByBlock(
  $: ApiHost,
  api: AgentMemoryApiContext,
  blockId: string,
): Promise<L2SceneEntry[]> {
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

/** Own-memory reads and writes must never land on a borrowed block owned by another expert. */
function requireOwnBlockId(info: { blockId: string }): string {
  if (info.blockId === '') throw new Error('Agent has no own memory block.')
  return info.blockId
}

export async function getL3CoreMemory(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  force = false,
): Promise<string> {
  const blockId = requireOwnBlockId(await getBlockInfo($, api, selection.teamId, selection.agentId, force))
  return getL3CoreMemoryByBlock($, api, blockId)
}

export async function listL2Scenes(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  force = false,
): Promise<L2SceneEntry[]> {
  const blockId = requireOwnBlockId(await getBlockInfo($, api, selection.teamId, selection.agentId, force))
  return listL2ScenesByBlock($, api, blockId)
}

export async function readL2Scene(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  path: string,
  blockIdOverride?: string,
): Promise<{ path: string; body: string; updatedAt?: string }> {
  const cleanPath = path.trim()
  if (cleanPath === '') throw new Error('L2 scene path is required.')
  const blockId = blockIdOverride && blockIdOverride.trim() !== ''
    ? blockIdOverride.trim()
    : requireOwnBlockId(await getBlockInfo($, api, selection.teamId, selection.agentId))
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
  options?: {
    force?: boolean
    includeL3?: boolean
    includeL2?: boolean
    includeSkills?: boolean
    includeKnowledge?: boolean
    includeBorrowed?: boolean
  },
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
  const includeKnowledge = options?.includeKnowledge ?? api.config.knowledgeIndex
  const includeBorrowed = options?.includeBorrowed ?? api.config.includeBorrowedMemories

  const [detailRes, l3Res, l2Res, skillsRes, knowledgeRes, blockRes] = await Promise.allSettled([
    getAgentDetail($, api, selection, Boolean(options?.force)),
    includeL3 ? getL3CoreMemory($, api, selection, Boolean(options?.force)) : Promise.resolve(''),
    includeL2 ? listL2Scenes($, api, selection, Boolean(options?.force)) : Promise.resolve([] as L2SceneEntry[]),
    includeSkills ? getSkillIndex($, api, selection.teamId, selection.agentId) : Promise.resolve(null),
    includeKnowledge ? getScopedResources($, api, selection).then(res => (res.bindingsUnavailable ? [] : res.items)) : Promise.resolve([] as KnowledgeResource[]),
    includeBorrowed ? getBlockInfo($, api, selection.teamId, selection.agentId, Boolean(options?.force)) : Promise.resolve(null),
  ])

  const borrowedProfiles: BorrowedProfileBundle[] = []
  if (includeBorrowed && blockRes.status === 'fulfilled' && blockRes.value && blockRes.value.borrowed.length > 0) {
    const borrowedList = blockRes.value.borrowed.slice(0, 2)
    const results = await Promise.allSettled(
      borrowedList.map(async src => {
        const [bL3, bL2] = await Promise.all([
          includeL3 ? getL3CoreMemoryByBlock($, api, src.blockId).catch(() => '') : Promise.resolve(''),
          includeL2 ? listL2ScenesByBlock($, api, src.blockId).catch(() => [] as L2SceneEntry[]) : Promise.resolve([] as L2SceneEntry[]),
        ])
        return {
          sourceName: src.agentName,
          blockId: src.blockId,
          l3Content: bL3,
          l2Scenes: bL2,
        }
      }),
    )
    for (const r of results) {
      if (r.status === 'fulfilled' && (r.value.l3Content !== '' || r.value.l2Scenes.length > 0)) {
        borrowedProfiles.push(r.value)
      }
    }
  }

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
  const knowledgeItems = knowledgeRes.status === 'fulfilled' ? knowledgeRes.value : []

  const bundle: AgentProfileBundle = {
    detail,
    l3Content,
    l2Scenes,
    skillListing,
    knowledgeItems,
    borrowedProfiles,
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
    const agent = agents.find(item => item.agentId === agentId && isUsableExpert(item, api.config.loadTeamSharedExperts))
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
    const match = agents.find(agent => agent.agentId === agentId && isUsableExpert(agent, api.config.loadTeamSharedExperts))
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
    // 本人创建的优先，其次团队共享（visibility=team）
    const usable = agents.find(agent => isUsableExpert(agent, api.config.loadTeamSharedExperts))
    if (usable) {
      return {
        teamId: team.teamId,
        teamName: team.name,
        agentId: usable.agentId,
        agentName: usable.name,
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
      if (!isUsableExpert(agent, api.config.loadTeamSharedExperts)) continue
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

function parseChatMemoryBlockId(blockId: string): { teamId: string; agentId: string } | null {
  if (!blockId.startsWith('chat_memory-')) return null
  const inner = blockId.slice('chat_memory-'.length)
  const idx = inner.lastIndexOf('-agt')
  if (idx < 0) return null
  return { teamId: inner.slice(0, idx), agentId: inner.slice(idx + 1) }
}

/** `blockId` is empty when the expert only has borrowed blocks; own reads/writes must go through `requireOwnBlockId`. */
export async function getBlockInfo(
  $: ApiHost,
  api: AgentMemoryApiContext,
  teamId: string,
  agentId: string,
  force = false,
): Promise<{ blockId: string; counts: AgentMemoryLayerCounts | null; borrowed: AgentMemoryBorrowedSource[] }> {
  const key = `${teamId}:${agentId}`
  if (!force) {
    const cached = api.blocksCache.get(key)
    if (cached) return cached
  }
  const data = await chatMemory($, api, 'agent-fixed', { agent_id: agentId })
  const items = Array.isArray(data.items) ? data.items.map(asObject) : []
  const selfBlockId = `chat_memory-${teamId}-${agentId}`
  const match = items.find(item => item.agent_id === agentId || item.id === selfBlockId)
  const id = match && typeof match.id === 'string' ? match.id : ''
  if (id === '' && items.length === 0) throw new Error('Agent has no memory block.')
  const rawCounts = match?.layer_counts
  const counts = rawCounts && typeof rawCounts === 'object' && !Array.isArray(rawCounts)
    ? (rawCounts as AgentMemoryLayerCounts)
    : null
  const borrowed: AgentMemoryBorrowedSource[] = items
    .filter(item => {
      const itemId = typeof item.id === 'string' ? item.id : ''
      if (itemId === '' || itemId === id || itemId === selfBlockId) return false
      const itemAgentId = typeof item.agent_id === 'string' ? item.agent_id : ''
      return itemAgentId !== agentId
    })
    .slice(0, 2)
    .map(item => {
      const itemId = String(item.id)
      const parsed = parseChatMemoryBlockId(itemId)
      const sourceAgentId = typeof item.agent_id === 'string' && item.agent_id !== ''
        ? item.agent_id
        : (parsed?.agentId ?? '')
      return {
        blockId: itemId,
        teamId: parsed?.teamId ?? teamId,
        agentId: sourceAgentId,
        agentName: typeof item.title === 'string' && item.title.trim() !== ''
          ? item.title.trim()
          : (sourceAgentId || itemId),
        ownerUserId: typeof item.uploaded_by_user_id === 'string' ? item.uploaded_by_user_id : undefined,
        scope: typeof item.scope === 'string' ? item.scope : undefined,
      }
    })
  const info = { blockId: id, counts, borrowed }
  api.blocksCache.set(key, info)
  return info
}

function resolveTimeStart(nowMs: number, range: AgentMemoryTimeRange): string | undefined {
  if (range === '24h') return new Date(nowMs - 24 * 3600 * 1000).toISOString()
  if (range === '7d') return new Date(nowMs - 7 * 24 * 3600 * 1000).toISOString()
  if (range === '30d') return new Date(nowMs - 30 * 24 * 3600 * 1000).toISOString()
  return undefined
}

export async function recallMemories(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  query: string,
  overrides?: {
    layers?: AgentMemoryLayer[]
    limit?: number
    path?: string
    includeBorrowed?: boolean
    /** Receives per-source failures so callers can report partial results instead of hiding them. */
    onError?: (message: string) => void
  },
): Promise<AgentMemoryHit[]> {
  const blockInfo = await getBlockInfo($, api, selection.teamId, selection.agentId)
  const { blockId } = blockInfo
  const layers = overrides?.layers ?? api.config.layers
  const limit = overrides?.limit ?? api.config.topK
  const includeBorrowed = overrides?.includeBorrowed ?? api.config.includeBorrowedMemories
  const cleanQuery = query.trim()
  const cleanPath = (overrides?.path ?? '').trim()
  const collected: AgentMemoryHit[] = []
  const seen = new Set<string>()
  const errors: string[] = []
  const recordError = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    errors.push(message)
    overrides?.onError?.(message)
  }

  // Direct L2 scene file read when a path is specified.
  if (cleanPath !== '') {
    const scene = blockId !== ''
      ? await readL2Scene($, api, selection, cleanPath)
      : { path: cleanPath, body: '', updatedAt: undefined }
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
    if (includeBorrowed) {
      for (const borrowed of blockInfo.borrowed) {
        const bScene = await readL2Scene($, api, selection, cleanPath, borrowed.blockId).catch(() => ({ path: cleanPath, body: '' }))
        if (bScene.body !== '') {
          return [{
            id: bScene.path,
            title: bScene.path,
            layer: 'L2',
            body: bScene.body,
            createdAt: 'updatedAt' in bScene ? bScene.updatedAt : undefined,
            score: null,
            sourceName: borrowed.agentName,
          }]
        }
      }
    }
    return []
  }

  const sources: Array<{ blockId: string; sourceName?: string }> = blockId !== '' ? [{ blockId }] : []
  if (includeBorrowed) {
    for (const borrowed of blockInfo.borrowed.slice(0, 2)) {
      sources.push({ blockId: borrowed.blockId, sourceName: borrowed.agentName })
    }
  }
  if (sources.length === 0) requireOwnBlockId(blockInfo)

  for (const layer of layers) {
    if (layer === 'L3') {
      for (const src of sources) {
        try {
          const core = await getL3CoreMemoryByBlock($, api, src.blockId)
          if (core !== '' && !seen.has(core)) {
            seen.add(core)
            collected.push({
              id: src.sourceName ? `core:${src.blockId}` : 'core',
              title: src.sourceName ? `core (${src.sourceName})` : 'core memory',
              layer: 'L3',
              body: core,
              score: null,
              ...(src.sourceName ? { sourceName: src.sourceName } : {}),
            })
          }
        } catch (error) {
          recordError(error)
        }
      }
      continue
    }

    if (layer === 'L2') {
      for (const src of sources) {
        try {
          const scenes = await listL2ScenesByBlock($, api, src.blockId)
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
                const full = await readL2Scene($, api, selection, entry.path, src.blockId)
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
              ...(src.sourceName ? { sourceName: src.sourceName } : {}),
            })
            if (collected.length >= limit * 2) break
          }
        } catch (error) {
          recordError(error)
        }
      }
      continue
    }

    // L1 & L0 use /api/v1/chat-memory/search when query is present, else /layer.
    for (const src of sources) {
      let data: Record<string, unknown>
      try {
        const perSourceLimit = src.sourceName ? Math.max(2, Math.ceil(limit / 2)) : limit
        data = cleanQuery !== ''
          ? await chatMemory($, api, 'search', { block_id: src.blockId, layer, query: cleanQuery, limit: perSourceLimit })
          : await chatMemory($, api, 'layer', { block_id: src.blockId, layer, limit: perSourceLimit, offset: 0 })
      } catch (error) {
        recordError(error)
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
          ...(src.sourceName ? { sourceName: src.sourceName } : {}),
        })
        if (collected.length >= limit * 2) break
      }
    }
    if (collected.length >= limit * 2) break
  }
  // An outage must not look like "no matching memories".
  if (collected.length === 0 && errors[0]) throw new Error(errors[0])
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
  options?: { timeRange?: AgentMemoryTimeRange; blockIdOverride?: string },
): Promise<{
  items: AgentMemoryHit[]
  counts: AgentMemoryLayerCounts | null
  total: number | null
  borrowed: AgentMemoryBorrowedSource[]
}> {
  const info = await getBlockInfo($, api, selection.teamId, selection.agentId, true)
  const targetBlockId = options?.blockIdOverride && options.blockIdOverride.trim() !== ''
    ? options.blockIdOverride.trim()
    : requireOwnBlockId(info)
  const trimmed = query.trim()
  const range = options?.timeRange ?? 'all'
  const now = await $.clock.now()
  const timeStart = resolveTimeStart(now, range)
  // Hub /chat-memory/search only supports L0/L1 (and has no time_start filter); /layer supports time_start.
  const canServerSearch = trimmed !== '' && (layer === 'L0' || layer === 'L1') && !timeStart
  const data = canServerSearch
    ? await chatMemory($, api, 'search', { block_id: targetBlockId, layer, query: trimmed, limit })
    : await chatMemory($, api, 'layer', {
      block_id: targetBlockId,
      layer,
      limit,
      offset,
      ...(timeStart ? { time_start: timeStart } : {}),
    })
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
  return { items, counts: targetBlockId === info.blockId ? info.counts : null, total, borrowed: info.borrowed }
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
  layer: 'L1' | 'L2' | 'L3',
  id: string,
  content: string,
  summary?: string,
) {
  const blockId = requireOwnBlockId(await getBlockInfo($, api, selection.teamId, selection.agentId))
  const payload: Record<string, unknown> = { block_id: blockId, layer, content }
  if (layer !== 'L3') payload.id = id
  if (layer === 'L2' && summary !== undefined) payload.summary = summary
  return chatMemory($, api, 'layer-update', payload)
}

export async function deleteMemoryItems(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  layer: 'L0' | 'L1',
  ids: readonly string[],
): Promise<{ deletedCount: number | null }> {
  const cleanIds = ids.map(id => id.trim()).filter(Boolean)
  if (cleanIds.length === 0) throw new Error('ids cannot be empty')
  const blockId = requireOwnBlockId(await getBlockInfo($, api, selection.teamId, selection.agentId))
  const payload: Record<string, unknown> = layer === 'L0'
    ? { block_id: blockId, layer: 'L0', message_ids: cleanIds }
    : { block_id: blockId, layer: 'L1', ids: cleanIds }
  const data = await chatMemory($, api, 'layer-delete', payload)
  const deletedCount = typeof data.deleted_count === 'number' && Number.isFinite(data.deleted_count) ? data.deleted_count : null
  if (deletedCount === 0) throw new Error(`Hub deleted no ${layer} entries; check the ids and ownership.`)
  return { deletedCount }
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

const BINDINGS_FAILURE_TTL_MS = 30000

export async function getAgentBindings(
  $: ApiHost,
  api: AgentMemoryApiContext,
  agentId: string,
  force = false,
): Promise<AgentMemoryBindings | null> {
  if (agentId === '' || !api.config.respectBindings) return null
  const now = await $.clock.now()
  const cached = api.bindingsCache.get(agentId)
  const ttlMs = api.config.refreshMs * 6
  if (!force && cached && now - cached.at < ttlMs) return cached.value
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
    // Keep the last known bindings through an outage and retry soon, so a blip does not widen the scope.
    const value = cached?.value ?? null
    api.bindingsCache.set(agentId, { at: now - ttlMs + Math.min(ttlMs, BINDINGS_FAILURE_TTL_MS), value })
    return value
  }
}

export async function getScopedResources(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: { teamId: string; agentId: string },
): Promise<{ items: KnowledgeResource[]; bindings: AgentMemoryBindings | null; bindingsUnavailable: boolean }> {
  const items = await listAllKnowledgeResources($, api)
  if (selection.agentId === '') return { items, bindings: null, bindingsUnavailable: false }
  const bindings = await getAgentBindings($, api, selection.agentId)
  if (!bindings) return { items, bindings: null, bindingsUnavailable: api.config.respectBindings }
  const allowed = new Set([...bindings.wikis, ...bindings.graphs])
  return { items: items.filter(item => allowed.has(item.knowledge_id)), bindings, bindingsUnavailable: false }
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
  options?: { bypassConfig?: boolean },
): Promise<string | null> {
  if ((!options?.bypassConfig && !api.config.skillIndex) || agentId === '') return null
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

export async function listHubInstances(
  $: ApiHost,
  api: AgentMemoryApiContext,
): Promise<AgentMemoryInstanceOption[]> {
  if (api.config.hubUrl === '') return []
  try {
    const payload = await fetchJson(
      $,
      `${api.config.hubUrl}/api/v1/meta/instances`,
      { method: 'GET', headers: { Accept: 'application/json' } },
      api.config.timeoutMs,
      'hub meta/instances',
    )
    const root = asObject(payload.data ?? payload)
    const raw = Array.isArray(root.instances)
      ? root.instances
      : Array.isArray(payload.data)
        ? payload.data
        : []
    return raw
      .map(asObject)
      .filter(item => typeof item.instance_id === 'string' && item.instance_id.trim() !== '')
      .map(item => ({
        instanceId: String(item.instance_id).trim(),
        name: typeof item.name === 'string' && item.name.trim() !== '' ? item.name.trim() : String(item.instance_id).trim(),
      }))
  } catch {
    return []
  }
}

export async function setUserSessionDefault(
  $: ApiHost,
  api: AgentMemoryApiContext,
  input: { teamId: string; agentId: string; taskId?: string },
): Promise<void> {
  const me = await getIdentity($, api)
  await hub($, api, 'user-session-default/set', {
    user_id: me.userId,
    team_id: input.teamId,
    agent_id: input.agentId,
    task_id: input.taskId?.trim() || 'default',
  })
  api.serverDefaultCache = null
}

export async function deleteUserSessionDefault(
  $: ApiHost,
  api: AgentMemoryApiContext,
): Promise<void> {
  const me = await getIdentity($, api)
  await hub($, api, 'user-session-default/delete', { user_id: me.userId })
  api.serverDefaultCache = null
}

export async function updateAgentMeta(
  $: ApiHost,
  api: AgentMemoryApiContext,
  input: { agentId: string; name?: string; description?: string; prompt?: string },
): Promise<void> {
  const body: Record<string, unknown> = { agent_id: input.agentId }
  if (input.name !== undefined) body.name = input.name
  if (input.description !== undefined) body.description = input.description
  if (input.prompt !== undefined) body.prompt = input.prompt
  await hub($, api, 'agent/update', body)
  api.agentDetailCache.delete(input.agentId)
  api.profileCache.clear()
  api.agentsCache.clear()
}

export async function listTasksWithAgents(
  $: ApiHost,
  api: AgentMemoryApiContext,
  teamId: string,
  force = false,
): Promise<AgentMemoryTask[]> {
  if (teamId === '') return []
  const now = await $.clock.now()
  const cached = api.tasksCache.get(teamId)
  if (!force && cached && now - cached.at < api.config.refreshMs) {
    return cached.value
  }
  let rawItems: Record<string, unknown>[] = []
  try {
    const data = await hubApi($, api, 'task/list-with-agents', { team_id: teamId, limit: 100, offset: 0 })
    rawItems = Array.isArray(data.items) ? data.items.map(asObject) : []
  } catch {
    const data = await hub($, api, 'task/list', { team_id: teamId, limit: 100, offset: 0 })
    rawItems = Array.isArray(data.items) ? data.items.map(asObject) : []
  }
  const tasks: AgentMemoryTask[] = rawItems
    .filter(item => typeof item.task_id === 'string' && item.task_id !== '')
    .filter(item => String(item.status ?? 'active') !== 'archived')
    .map(item => {
      const agents = Array.isArray(item.agents)
        ? item.agents.map(asObject).map(a => String(a.agent_id ?? '')).filter(Boolean)
        : undefined
      return {
        taskId: String(item.task_id),
        teamId: String(item.team_id ?? teamId),
        title: String(item.title ?? item.name ?? item.task_id),
        description: typeof item.description === 'string' ? item.description : '',
        status: String(item.status ?? 'active'),
        sourceType: typeof item.source_type === 'string' ? item.source_type : undefined,
        riskLevel: typeof item.risk_level === 'string' ? item.risk_level : undefined,
        ...(agents ? { linkedAgentIds: agents } : {}),
        updatedAt: typeof item.updated_at === 'string' ? item.updated_at : undefined,
      }
    })
  api.tasksCache.set(teamId, { at: now, value: tasks })
  return tasks
}

export async function createTask(
  $: ApiHost,
  api: AgentMemoryApiContext,
  input: { teamId: string; title: string; description?: string; agentId?: string },
): Promise<AgentMemoryTask> {
  const me = await getIdentity($, api)
  const data = await hub($, api, 'task/create', {
    team_id: input.teamId,
    creator_user_id: me.userId,
    title: input.title.trim(),
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
    ...(input.agentId ? { linked_agents: [{ agent_id: input.agentId }] } : {}),
  })
  const taskId = String(data.task_id ?? '')
  if (taskId === '') throw new Error('task/create returned no task_id')
  if (input.agentId) {
    await hub($, api, 'task-agent/link', { task_id: taskId, agent_id: input.agentId }).catch(() => {})
  }
  api.tasksCache.delete(input.teamId)
  return {
    taskId,
    teamId: input.teamId,
    title: String(data.title ?? input.title.trim()),
    description: typeof data.description === 'string' ? data.description : (input.description?.trim() ?? ''),
    status: String(data.status ?? 'active'),
    linkedAgentIds: input.agentId ? [input.agentId] : [],
    updatedAt: typeof data.updated_at === 'string' ? data.updated_at : undefined,
  }
}

export async function updateTask(
  $: ApiHost,
  api: AgentMemoryApiContext,
  input: { taskId: string; teamId?: string; title?: string; description?: string; status?: string },
): Promise<void> {
  const body: Record<string, unknown> = { task_id: input.taskId }
  if (input.title !== undefined) body.title = input.title
  if (input.description !== undefined) body.description = input.description
  if (input.status !== undefined) body.status = input.status
  await hub($, api, 'task/update', body)
  if (input.teamId) api.tasksCache.delete(input.teamId)
  else api.tasksCache.clear()
}

export async function listTeamSharedMemories(
  $: ApiHost,
  api: AgentMemoryApiContext,
  teamId: string,
  borrowedIds: ReadonlySet<string>,
  selfBlockId = '',
): Promise<AgentMemorySharedBlock[]> {
  if (teamId === '') return []
  const data = await chatMemory($, api, 'team-assets', { team_id: teamId })
  const rawItems = Array.isArray(data.items) ? data.items.map(asObject) : []
  return rawItems
    .filter(item => typeof item.id === 'string' && item.id !== '' && item.id !== selfBlockId)
    .map(item => {
      const blockId = String(item.id)
      return {
        blockId,
        title: typeof item.title === 'string' && item.title.trim() !== '' ? item.title.trim() : blockId,
        ownerUserId: typeof item.uploaded_by_user_id === 'string' ? item.uploaded_by_user_id : '',
        scope: typeof item.scope === 'string' ? item.scope : 'team',
        borrowed: borrowedIds.has(blockId),
      }
    })
}

export async function allocateChatMemory(
  $: ApiHost,
  api: AgentMemoryApiContext,
  input: { teamId: string; agentId: string; blockId: string },
): Promise<void> {
  await chatMemory($, api, 'allocate', {
    team_id: input.teamId,
    agent_id: input.agentId,
    block_id: input.blockId,
  })
  api.blocksCache.delete(`${input.teamId}:${input.agentId}`)
  api.bindingsCache.delete(input.agentId)
  api.profileCache.delete(`${input.teamId}:${input.agentId}`)
}

export async function unbindChatMemory(
  $: ApiHost,
  api: AgentMemoryApiContext,
  input: { teamId: string; agentId: string; blockId: string },
): Promise<void> {
  await chatMemory($, api, 'unbind', {
    team_id: input.teamId,
    agent_id: input.agentId,
    block_id: input.blockId,
  })
  api.blocksCache.delete(`${input.teamId}:${input.agentId}`)
  api.bindingsCache.delete(input.agentId)
  api.profileCache.delete(`${input.teamId}:${input.agentId}`)
}

export async function allocateKnowledge(
  $: ApiHost,
  api: AgentMemoryApiContext,
  input: { teamId: string; agentId: string; knowledgeId: string },
): Promise<void> {
  await hubApi($, api, 'knowledge/allocate', {
    team_id: input.teamId,
    agent_id: input.agentId,
    knowledge_id: input.knowledgeId,
  })
  api.bindingsCache.delete(input.agentId)
  api.profileCache.delete(`${input.teamId}:${input.agentId}`)
}

export async function unbindKnowledge(
  $: ApiHost,
  api: AgentMemoryApiContext,
  input: { teamId: string; agentId: string; knowledgeId: string },
): Promise<void> {
  await hubApi($, api, 'knowledge/unbind', {
    agent_id: input.agentId,
    knowledge_id: input.knowledgeId,
  })
  api.bindingsCache.delete(input.agentId)
  api.profileCache.delete(`${input.teamId}:${input.agentId}`)
}

export async function syncCodeGraph(
  $: ApiHost,
  api: AgentMemoryApiContext,
  codeGraphId: string,
): Promise<Record<string, unknown>> {
  const data = await hubApi($, api, 'knowledge/code-graph/sync', { code_graph_id: codeGraphId }, 1.5)
  api.knowledgeCache.clear()
  return data
}

export async function writeWikiMarkdown(
  $: ApiHost,
  api: AgentMemoryApiContext,
  input: { teamId: string; wikiId: string; filename: string; content: string; ingest?: boolean },
): Promise<Record<string, unknown>> {
  const safeName = input.filename.trim().endsWith('.md') ? input.filename.trim() : `${input.filename.trim()}.md`
  const fileEntry = { filename: safeName, content: input.content, encoding: 'utf-8' }
  if (input.ingest !== false) {
    try {
      return await hubApi($, api, 'knowledge/wiki/import-and-ingest', {
        wiki_id: input.wikiId,
        mode: 'markdown',
        files: [fileEntry],
      }, 1.5)
    } catch {
      // Fall back to raw/write on older Hub deployments.
    }
  }
  return hubApi($, api, 'knowledge/wiki/raw/write', {
    team_id: input.teamId,
    wiki_id: input.wikiId,
    files: [fileEntry],
  }, 1.5)
}

export async function listSkills(
  $: ApiHost,
  api: AgentMemoryApiContext,
  teamId: string,
  agentId?: string,
): Promise<AgentMemorySkillItem[]> {
  if (teamId === '') return []
  const data = asObject(await kernel($, api, '/v3/skill/list', {
    team_id: teamId,
    ...(agentId ? { agent_id: agentId } : {}),
    pagination: { limit: 100, offset: 0 },
  }))
  const rawItems = Array.isArray(data.items) ? data.items.map(asObject) : []
  return rawItems
    .filter(item => typeof item.skill_id === 'string' && item.skill_id !== '')
    .map(item => ({
      skillId: String(item.skill_id),
      name: String(item.name ?? item.skill_id),
      description: String(item.description ?? ''),
      version: typeof item.version === 'string' || typeof item.version === 'number' ? item.version : undefined,
      status: typeof item.status === 'string' ? item.status : undefined,
    }))
}

export async function readSkillFile(
  $: ApiHost,
  api: AgentMemoryApiContext,
  input: { teamId: string; skillId: string; path: string; version?: number },
): Promise<{ path: string; content: string; encoding?: string }> {
  const data = asObject(await kernel($, api, '/v3/skill/files/read', {
    team_id: input.teamId,
    skill_id: input.skillId,
    path: input.path,
    ...(input.version !== undefined ? { version: input.version } : {}),
    encoding: 'utf-8',
  }))
  return {
    path: String(data.path ?? input.path),
    content: typeof data.content === 'string' ? data.content : '',
    encoding: typeof data.encoding === 'string' ? data.encoding : 'utf-8',
  }
}

export async function createSkill(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  input: { name: string; content: string; resources?: SkillResourceFile[] },
): Promise<{ skillId: string; name: string; version?: number }> {
  const me = await getIdentity($, api)
  const data = asObject(await kernel($, api, '/v3/skill/create', {
    user_id: me.userId,
    team_id: selection.teamId,
    agent_id: selection.agentId,
    name: input.name.trim(),
    content: input.content,
    ...(input.resources && input.resources.length > 0
      ? {
        resources: input.resources.map(file => ({
          path: file.path,
          content: file.content,
          encoding: file.encoding ?? 'utf-8',
          ...(file.mime_type ? { mime_type: file.mime_type } : {}),
          ...(file.is_executable !== undefined ? { is_executable: file.is_executable } : {}),
        })),
      }
      : {}),
  }))
  api.skillIndexCache.delete(`${selection.teamId}:${selection.agentId}`)
  api.profileCache.delete(`${selection.teamId}:${selection.agentId}`)
  api.bindingsCache.delete(selection.agentId)
  return {
    skillId: String(data.skill_id ?? ''),
    name: String(data.name ?? input.name.trim()),
    version: typeof data.version === 'number' ? data.version : undefined,
  }
}

export async function patchSkill(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  input: { skillId: string; expectedVersion: number; oldString: string; newString: string; replaceAll?: boolean },
): Promise<{ skillId: string; version?: number }> {
  const me = await getIdentity($, api)
  const data = asObject(await kernel($, api, '/v3/skill/patch', {
    user_id: me.userId,
    team_id: selection.teamId,
    agent_id: selection.agentId,
    skill_id: input.skillId,
    expected_version: input.expectedVersion,
    old_string: input.oldString,
    new_string: input.newString,
    ...(input.replaceAll ? { replace_all: true } : {}),
  }))
  api.skillIndexCache.delete(`${selection.teamId}:${selection.agentId}`)
  api.profileCache.delete(`${selection.teamId}:${selection.agentId}`)
  return {
    skillId: String(data.skill_id ?? input.skillId),
    version: typeof data.version === 'number' ? data.version : undefined,
  }
}

export async function writeSkillFiles(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  input: { skillId: string; expectedVersion: number; files: SkillResourceFile[] },
): Promise<{ skillId: string; version?: number }> {
  const me = await getIdentity($, api)
  const data = asObject(await kernel($, api, '/v3/skill/files/write', {
    user_id: me.userId,
    team_id: selection.teamId,
    agent_id: selection.agentId,
    skill_id: input.skillId,
    expected_version: input.expectedVersion,
    files: input.files.map(file => ({
      path: file.path,
      content: file.content,
      encoding: file.encoding ?? 'utf-8',
      ...(file.mime_type ? { mime_type: file.mime_type } : {}),
      ...(file.is_executable !== undefined ? { is_executable: file.is_executable } : {}),
    })),
  }))
  return {
    skillId: String(data.skill_id ?? input.skillId),
    version: typeof data.version === 'number' ? data.version : undefined,
  }
}

export async function extractSkill(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  input: { sessionId?: string; taskId?: string; messages: ConversationEntry[]; reason?: string; strictMode?: boolean },
): Promise<{ status: string; taskId?: string; archiveKey?: string }> {
  const me = await getIdentity($, api)
  const data = asObject(await kernel($, api, '/v3/skill/extract', {
    user_id: me.userId,
    team_id: selection.teamId,
    agent_id: selection.agentId,
    ...(input.sessionId ? { session_id: input.sessionId } : {}),
    ...(input.taskId ? { task_id: input.taskId } : {}),
    messages: input.messages,
    ...(input.reason ? { reason: input.reason } : {}),
    ...(input.strictMode ? { strict_mode: true } : {}),
  }))
  return {
    status: String(data.status ?? 'queued'),
    taskId: typeof data.task_id === 'string' ? data.task_id : undefined,
    archiveKey: typeof data.archive_key === 'string' ? data.archive_key : undefined,
  }
}

export async function forceArchiveSkillConversation(
  $: ApiHost,
  api: AgentMemoryApiContext,
  selection: AgentMemorySelection,
  input: { sessionId: string; reason?: string },
): Promise<{ status: string }> {
  const me = await getIdentity($, api)
  const data = asObject(await kernel($, api, '/v3/skill/conversation/force-archive', {
    user_id: me.userId,
    team_id: selection.teamId,
    agent_id: selection.agentId,
    session_id: input.sessionId,
    ...(input.reason ? { reason: input.reason } : {}),
  }))
  return { status: String(data.status ?? 'archived') }
}

export async function listMemoryGenerationLogs(
  $: ApiHost,
  api: AgentMemoryApiContext,
  options?: { limit?: number; layer?: string },
): Promise<AgentMemoryGenerationLog[]> {
  try {
    const data = asObject(await kernel($, api, '/v3/memory-generation-log/list', {
      limit: options?.limit ?? 10,
      ...(options?.layer ? { layer: options.layer } : {}),
    }))
    const rawItems = Array.isArray(data.items) ? data.items.map(asObject) : []
    return rawItems.map(item => ({
      logId: String(item.log_id ?? item.id ?? ''),
      layer: String(item.layer ?? '?'),
      status: String(item.status ?? 'unknown'),
      createdAt: typeof item.created_at === 'string' ? item.created_at : (typeof item.started_at === 'string' ? item.started_at : undefined),
      summary: typeof item.summary === 'string' ? item.summary : undefined,
      error: typeof item.error === 'string' ? item.error : undefined,
    }))
  } catch {
    return []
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
    const instances = await listHubInstances($, api)
    const finishedAt = await $.clock.now()
    return {
      state: services.every(service => service.ok) ? 'ok' : 'bad',
      checkedAt: finishedAt,
      latencyMs: Math.max(0, finishedAt - startedAt),
      user: me,
      teamCount: teams.length,
      agentCount,
      ownedCount,
      ...(instances.length > 0 ? { instances } : {}),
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
