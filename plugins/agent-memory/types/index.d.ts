export type AgentMemoryLayer = 'L0' | 'L1' | 'L2' | 'L3'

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

export type AgentMemoryHit = {
  id: string
  layer: AgentMemoryLayer
  body: string
  title?: string
  role?: string
  createdAt?: string
  score?: number | null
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
}

export type AgentMemoryBrowseState = {
  layer: AgentMemoryLayer
  query: string
  items: AgentMemoryHit[]
  counts: AgentMemoryLayerCounts | null
  total: number | null
  offset: number
  expandedIds: string[]
  loading: boolean
  error: string
}

export type AgentMemoryRuntimeToggles = {
  useServerDefault?: boolean
  projectAutoMatch?: boolean
  pickOnFirstTurn?: boolean
  requireMatchingBaseUrl?: boolean
  injectMemory?: boolean
  writeMemory?: boolean
  skillLearning?: boolean
  showSelectorBar?: boolean
}

export type AgentMemoryCatalogState = {
  teams: AgentMemoryTeam[]
  agentsByTeam: Record<string, AgentMemoryAgent[]>
  selection: AgentMemorySelection | null
  serverDefault: AgentMemoryServerDefault | null
  bindings: AgentMemoryBindings | null
  identity: {
    userId: string
    username: string
  } | null
}

export type AgentMemoryBarPicker = 'none' | 'confirm' | 'team' | 'agent'

export type AgentMemoryUiState = {
  activeTeamId: string
  tab: 'experts' | 'memory' | 'diagnostics'
  search: string
  barPicker: AgentMemoryBarPicker
  barSearch: string
  barScrollOffset: number
  pendingPrompt: string
  pendingPromptAutoSend: boolean
  currentModel: string
  currentBaseUrl: string
  ignoredModels: string[]
  endpointActive: boolean
  endpointReason: string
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
      toggles: Shaped<AgentMemoryRuntimeToggles>
    }
  }
}
