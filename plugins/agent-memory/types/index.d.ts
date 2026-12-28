export type AgentMemoryLayer = 'L0' | 'L1' | 'L2' | 'L3'

export type AgentMemoryTimeRange = 'all' | '24h' | '7d' | '30d'

export type AgentMemoryTeam = {
  teamId: string
  name: string
}

export type AgentMemoryAgent = {
  agentId: string
  name: string
  description: string
  prompt?: string
  status: string
  owned: boolean
  /** Hub 专家可见性：'team'（团队共享）可被队友选用；缺省按 'team' 处理。 */
  visibility: string
}

export type AgentMemoryTask = {
  taskId: string
  teamId: string
  title: string
  description: string
  status: string
  sourceType?: string
  riskLevel?: string
  linkedAgentIds?: string[]
  updatedAt?: string
}

export type AgentMemorySelection = {
  teamId: string
  teamName: string
  agentId: string
  agentName: string
  updatedAt?: number
}

export type AgentMemoryServerDefault = {
  teamId: string
  teamName: string
  agentId: string
  agentName: string
  taskId: string
}

export type AgentMemoryBindings = {
  skills: string[]
  graphs: string[]
  wikis: string[]
  memories: string[]
}

export type AgentMemoryBorrowedSource = {
  blockId: string
  teamId: string
  agentId: string
  agentName: string
  ownerUserId?: string
  scope?: string
}

export type AgentMemorySharedBlock = {
  blockId: string
  title: string
  ownerUserId: string
  scope?: string
  borrowed: boolean
}

export type AgentMemoryInstanceOption = {
  instanceId: string
  name: string
}

export type AgentMemoryGenerationLog = {
  logId: string
  layer: string
  status: string
  createdAt?: string
  summary?: string
  error?: string
}

export type AgentMemorySkillItem = {
  skillId: string
  name: string
  description: string
  version?: string | number
  status?: string
}

export type AgentMemoryKnowledgeItem = {
  knowledgeId: string
  name: string
  type: string
  serviceUrl: string
  summary?: string
  repoUrl?: string
  branch?: string
  updatedAt?: string
  bound: boolean
}

export type AgentMemoryLocalSkillItem = {
  name: string
  description: string
  path: string
  scope: 'project' | 'global'
  resourceCount: number
}

export type AgentMemoryHit = {
  id: string
  layer: AgentMemoryLayer
  body: string
  title?: string
  role?: string
  createdAt?: string
  score?: number | null
  sourceName?: string
}

export type AgentMemoryLayerCounts = {
  L0_messages?: number
  L1?: number
  L2?: number
  L3?: number
}

export type AgentMemoryServiceHealth = {
  name: 'hub' | 'kernel' | 'knowledge'
  url: string
  ok: boolean
  detail: string
}

export type AgentMemoryHealth = {
  state: 'idle' | 'busy' | 'ok' | 'bad'
  checkedAt?: number
  latencyMs?: number
  user?: {
    userId: string
    username: string
  }
  teamCount?: number
  agentCount?: number
  ownedCount?: number
  instances?: AgentMemoryInstanceOption[]
  services: AgentMemoryServiceHealth[]
  error?: string
}

export type AgentMemoryActivity = {
  profile?: {
    at: number
    agentId: string
    agentName: string
    hasPrompt: boolean
    promptChars: number
    l3Chars: number
    l2Count: number
    skillsCount: number
    knowledgeCount?: number
    borrowedCount?: number
    taskTitle?: string
    via: 'system' | 'context'
    ms: number
    error?: string
  }
  recall?: {
    at: number
    agentId: string
    agentName: string
    hits: number
    layers: string
    ms: number
    error?: string
  }
  write?: {
    at: number
    ok: boolean
    chars?: number
    replyChars?: number
    skipped?: string
    error?: string
  }
  learn?: {
    at: number
    ok: boolean
    status?: string
    tools?: number
    archived?: string
    error?: string
  }
  update?: {
    at: number
    layer: string
    id: string
    chars: number
  }
  action?: {
    at: number
    label: string
    ok: boolean
    detail?: string
  }
}

export type AgentMemoryBrowseState = {
  layer: AgentMemoryLayer
  query: string
  timeRange: AgentMemoryTimeRange
  sourceBlockId: string
  sourceName: string
  items: AgentMemoryHit[]
  counts: AgentMemoryLayerCounts | null
  total: number | null
  offset: number
  expandedIds: string[]
  confirmDeleteId: string
  editingItemId: string
  editDraft: string
  generationLogs: AgentMemoryGenerationLog[]
  loading: boolean
  error: string
}

export type AgentMemoryAssetsState = {
  knowledge: AgentMemoryKnowledgeItem[]
  skills: AgentMemorySkillItem[]
  sharedMemories: AgentMemorySharedBlock[]
  localSkills: AgentMemoryLocalSkillItem[]
  loading: boolean
  busyKey: string
  notice: string
  error: string
}

export type AgentMemoryRuntimeToggles = {
  useServerDefault?: boolean
  projectAutoMatch?: boolean
  pickOnFirstTurn?: boolean
  requireMatchingBaseUrl?: boolean
  injectMemory?: boolean
  knowledgeIndex?: boolean
  includeBorrowedMemories?: boolean
  writeMemory?: boolean
  skillLearning?: boolean
  allowSkillWrite?: boolean
  allowWikiWrite?: boolean
  assetReflection?: boolean
  showSelectorBar?: boolean
}

export type AgentMemoryCatalogState = {
  teams: AgentMemoryTeam[]
  agentsByTeam: Record<string, AgentMemoryAgent[]>
  tasksByTeam: Record<string, AgentMemoryTask[]>
  selection: AgentMemorySelection | null
  activeTask: AgentMemoryTask | null
  serverDefault: AgentMemoryServerDefault | null
  bindings: AgentMemoryBindings | null
  borrowedMemories: AgentMemoryBorrowedSource[]
  identity: {
    userId: string
    username: string
  } | null
}

export type AgentMemoryBarPicker = 'none' | 'confirm' | 'team' | 'agent'

export type AgentMemoryPaneTab = 'experts' | 'memory' | 'assets' | 'diagnostics'

export type AgentMemoryUiState = {
  activeTeamId: string
  tab: AgentMemoryPaneTab
  search: string
  taskDraft: string
  promptDraft: string
  editingPrompt: boolean
  barPicker: AgentMemoryBarPicker
  barSearch: string
  barScrollOffset: number
  pendingPrompt: string
  pendingPromptAutoSend: boolean
  currentModel: string
  currentBaseUrl: string
  currentWorkspace: string
  ignoredModels: string[]
  allowedWorkspaces: string[]
  ignoredWorkspaces: string[]
  knownWorkspaces: string[]
  workspaceDraft: string
  endpointActive: boolean
  endpointReason: string
  sessionSkipped: boolean
  firstTurnAsking: boolean
  firstTurnAborted?: boolean
  loading: boolean
  error: string
  proxyWarning: string
  locale: 'zh' | 'en'
}

declare module 'claude-code' {
  interface PluginState {
    'agent-memory': {
      ui: Shaped<AgentMemoryUiState>
      catalog: Shaped<AgentMemoryCatalogState>
      health: Shaped<AgentMemoryHealth>
      activity: Shaped<AgentMemoryActivity>
      memory: Shaped<AgentMemoryBrowseState>
      assets: Shaped<AgentMemoryAssetsState>
      toggles: Shaped<AgentMemoryRuntimeToggles>
    }
  }
}
