import type { CoreEngineInterface, ToolSpec } from 'claude-code'
import type { AgentMemorySelection } from '../types'
import {
  callKnowledgeTool,
  getScopedResources,
  getSkill,
  getSkillIndex,
  listKnowledgeTools,
  recallMemories,
  searchSkills,
  updateMemory,
} from './api'
import type { AgentMemoryApiContext, ApiHost, KnowledgeResource, KnowledgeToolEntry } from './api'
import { parseLayers } from './config'
import { trimSkillIndex } from './prompt'

const TOOL_TEXT_LIMIT = 12000

export const TOOL_NAMES = {
  knowledgeResources: 'am_knowledge_resources',
  knowledgeCall: 'am_knowledge_call',
  memorySearch: 'am_memory_search',
  memoryUpdate: 'am_memory_update',
  skillSearch: 'am_skill_search',
  skillRead: 'am_skill_read',
} as const

export const FULL_TOOL_NAMES = {
  knowledgeResources: `mcp__agent-memory__${TOOL_NAMES.knowledgeResources}`,
  knowledgeCall: `mcp__agent-memory__${TOOL_NAMES.knowledgeCall}`,
  memorySearch: `mcp__agent-memory__${TOOL_NAMES.memorySearch}`,
  memoryUpdate: `mcp__agent-memory__${TOOL_NAMES.memoryUpdate}`,
  skillSearch: `mcp__agent-memory__${TOOL_NAMES.skillSearch}`,
  skillRead: `mcp__agent-memory__${TOOL_NAMES.skillRead}`,
} as const

export const TOOL_SPECS: readonly ToolSpec[] = [
  {
    name: TOOL_NAMES.knowledgeResources,
    description:
      '列出当前专家所属 Agent Memory 团队的知识资源：code-graph（代码索引：符号/调用图/结构）与 wiki（工程设计文档）。code-graph 的仓库与当前工作区一致时才值得查；拿到 knowledge_id 后用 am_knowledge_call 读取。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['wiki', 'code-graph'], description: '只看某一类资源；省略则两类都列。' },
        filter: { type: 'string', description: '按资源名或仓库地址做子串过滤。' },
      },
      additionalProperties: false,
    },
    isDeferred: false,
  },
  {
    name: TOOL_NAMES.knowledgeCall,
    description:
      '调用 Agent Memory 知识资源上的只读工具。省略 tool_name 时返回该资源可用工具清单（含参数）；给出 tool_name 时执行它。code-graph 适合跨文件结构、调用链、影响面（explore/search/callers/callees/impact/node/files）；wiki 适合设计文档与团队约定（search/read_page/list_pages）。索引是分支快照，需要当前精确源码请读工作区文件。',
    inputSchema: {
      type: 'object',
      properties: {
        knowledge_id: { type: 'string', description: '资源 ID，来自 am_knowledge_resources（如 cg-xxx / wiki-xxx）。' },
        tool_name: { type: 'string', description: '知识服务工具名，必须与工具清单里的 name 一致；省略则只返回清单。' },
        params: { type: 'object', description: '工具参数对象，无参传 {}。' },
      },
      required: ['knowledge_id'],
      additionalProperties: false,
    },
    isDeferred: false,
  },
  {
    name: TOOL_NAMES.memorySearch,
    description:
      '按需检索或读取当前专家在 Agent Memory 中的分层记忆：查 L1（原子记忆）与 L0（原始对话）传 query；读 <l2_scene_index> 中的某个 L2 场景全文时直接传 path（与 layers="L2"）；也可传 layers="L3" 读取核心画像。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索问题或关键词（读取具体 L2 path 或 L3 核心画像时可省略）。' },
        path: { type: 'string', description: '可选：L2 场景文件路径（来自 <l2_scene_index>），传入时直接读取该场景完整正文。' },
        layers: { type: 'string', description: '逗号分隔的记忆层，默认 L1,L0；可选 L3,L2,L1,L0。' },
        limit: { type: 'number', description: '每层返回条数，1-10，默认 5。' },
      },
      additionalProperties: false,
    },
    isDeferred: false,
  },
  {
    name: TOOL_NAMES.memoryUpdate,
    description:
      '改写当前专家记忆库里的一条 L1（原子记忆）或 L2（场景文件）记忆，用于纠正过时或错误的约定。先用 am_memory_search 拿到 id 与层再调用。L0 原文只读、L3 为整块内容均不支持按条改写。',
    inputSchema: {
      type: 'object',
      properties: {
        layer: { type: 'string', enum: ['L1', 'L2'], description: '只能传 L1 或 L2。' },
        id: { type: 'string', description: '记忆条目 ID，来自 am_memory_search 的 id= 行。' },
        content: { type: 'string', description: '新的正文内容（整条覆盖）。' },
      },
      required: ['layer', 'id', 'content'],
      additionalProperties: false,
    },
    isDeferred: false,
  },
  {
    name: TOOL_NAMES.skillSearch,
    description:
      '在当前专家所属 Agent Memory 技能库中检索可复用技能，返回 skill_id、名称与描述。命中后用 am_skill_read 读取正文并按步骤执行。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词，如 code review、发布流程、故障排查。' },
        top_k: { type: 'number', description: '返回条数，1-20，默认 5。' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    isDeferred: false,
  },
  {
    name: TOOL_NAMES.skillRead,
    description:
      '读取 Agent Memory 技能库中某个 skill 的完整正文（Markdown，含执行步骤）。参数可传 skill_id（skl-...）或技能名。',
    inputSchema: {
      type: 'object',
      properties: {
        skill: { type: 'string', description: 'skill_id（skl-...）或技能名。' },
      },
      required: ['skill'],
      additionalProperties: false,
    },
    isDeferred: false,
  },
]

function clip(text: string) {
  return text.length > TOOL_TEXT_LIMIT
    ? `${text.slice(0, TOOL_TEXT_LIMIT)}\n…（已截断，原文 ${text.length} 字符）`
    : text
}

function freshness(item: KnowledgeResource) {
  const stamp = item.updated_at ?? item.created_at ?? ''
  const day = stamp.slice(0, 10)
  return day ? ` · 索引 ${day}` : ''
}

function formatKnowledgeList(
  scope: { teamName: string },
  items: readonly KnowledgeResource[],
  args: { kind?: string; filter?: string },
) {
  const kind = args.kind === 'wiki' || args.kind === 'code-graph' ? args.kind : ''
  const needle = String(args.filter ?? '').trim().toLowerCase()
  let picked = [...items]
  if (kind === 'wiki') picked = picked.filter(item => item.type !== 'code-graph')
  if (kind === 'code-graph') picked = picked.filter(item => item.type === 'code-graph')
  if (needle !== '') {
    picked = picked.filter(item => `${item.name} ${item.repo_url ?? ''}`.toLowerCase().includes(needle))
  }
  if (picked.length === 0) {
    return `团队「${scope.teamName}」没有匹配的知识资源（kind=${kind || '全部'} filter=${needle || '无'}）。`
  }
  const wikis = picked.filter(item => item.type !== 'code-graph')
  const graphs = picked.filter(item => item.type === 'code-graph')
  const lines = [`团队「${scope.teamName}」的知识资源（用 am_knowledge_call 读取）：`]
  if (wikis.length > 0) {
    lines.push('wiki:')
    for (const item of wikis) {
      const about = item.summary ? ` — ${item.summary.replace(/\s+/g, ' ').slice(0, 160)}` : ''
      lines.push(`- ${item.knowledge_id} ${item.name}${freshness(item)}${about}`)
    }
  }
  if (graphs.length > 0) {
    const shown = needle === '' ? graphs.slice(0, 20) : graphs
    lines.push(`code-graph（${graphs.length} 个仓库；索引为分支快照，精确代码请读工作区源码）:`)
    for (const item of shown) {
      lines.push(`- ${item.knowledge_id} ${item.name} (${item.branch ?? 'main'})${freshness(item)} ${item.repo_url ?? ''}`.trim())
    }
    if (shown.length < graphs.length) {
      lines.push(`…另有 ${graphs.length - shown.length} 个仓库未列出，传 filter 按仓库名过滤。`)
    }
  }
  return lines.join('\n')
}

function formatToolsList(resource: KnowledgeResource, tools: readonly KnowledgeToolEntry[]) {
  if (tools.length === 0) return `资源「${resource.name}」（${resource.type}）没有可用工具。`
  const lines = [`资源「${resource.name}」（${resource.type}）的可用工具：`]
  for (const tool of tools) {
    lines.push(`- ${tool.name}: ${String(tool.description ?? '').replace(/\s+/g, ' ').slice(0, 200)}`)
    if (tool.params !== undefined) lines.push(`  params: ${JSON.stringify(tool.params)}`)
  }
  return lines.join('\n')
}

export async function registerAssetTools($: Pick<CoreEngineInterface, 'tool'>): Promise<void> {
  for (const spec of TOOL_SPECS) {
    await $.tool.register(spec)
  }
}

export type ToolScope = AgentMemorySelection | { teamId: string; teamName: string; agentId: ''; agentName: '' }

export async function executeAssetTool(
  $: ApiHost,
  api: AgentMemoryApiContext,
  scope: ToolScope,
  toolName: string,
  rawInput: Record<string, unknown>,
  onMemoryUpdated: (record: { layer: string; id: string; chars: number }) => Promise<void>,
): Promise<string> {
  if (toolName === FULL_TOOL_NAMES.knowledgeResources) {
    const { items, bindings } = await getScopedResources($, api, scope)
    const text = formatKnowledgeList(scope, items, {
      kind: typeof rawInput.kind === 'string' ? rawInput.kind : undefined,
      filter: typeof rawInput.filter === 'string' ? rawInput.filter : undefined,
    })
    if (!bindings) return `${text}\n（当前为团队范围视图）`
    return `${text}\n范围：当前专家在 Hub 绑定的资产（wiki ${bindings.wikis.length} 个 / code-graph ${bindings.graphs.length} 个）。`
  }

  if (toolName === FULL_TOOL_NAMES.knowledgeCall) {
    const knowledgeId = String(rawInput.knowledge_id ?? '').trim()
    if (knowledgeId === '') throw new Error('knowledge_id 不能为空')
    const { items, bindings } = await getScopedResources($, api, scope)
    const resource = items.find(item => item.knowledge_id === knowledgeId)
    if (!resource) {
      throw new Error(
        bindings
          ? `${knowledgeId} 未绑定给当前专家，请先调用 am_knowledge_resources 查看可用资源`
          : `未知的 knowledge_id：${knowledgeId}，请先调用 am_knowledge_resources 查看`,
      )
    }
    const toolNameArg = typeof rawInput.tool_name === 'string' ? rawInput.tool_name.trim() : ''
    if (toolNameArg === '') {
      const tools = await listKnowledgeTools($, api, resource.service_url, knowledgeId)
      return clip(formatToolsList(resource, tools))
    }
    const params = rawInput.params && typeof rawInput.params === 'object' && !Array.isArray(rawInput.params)
      ? (rawInput.params as Record<string, unknown>)
      : {}
    const data = await callKnowledgeTool($, api, resource.service_url, knowledgeId, toolNameArg, params)
    if (typeof data.text === 'string') return clip(data.text)
    return clip(JSON.stringify(data, null, 2))
  }

  if (toolName === FULL_TOOL_NAMES.memorySearch) {
    const query = String(rawInput.query ?? '').trim()
    const path = String(rawInput.path ?? '').trim()
    if (scope.agentId === '') throw new Error('当前会话尚未选择专家：请先在输入框上方或 /expert 中选择专家')
    const defaultLayers: ('L0' | 'L1' | 'L2' | 'L3')[] = path !== '' ? ['L2'] : ['L1', 'L0']
    const layers = parseLayers(rawInput.layers, defaultLayers)
    if (query === '' && path === '' && !layers.includes('L3') && !layers.includes('L2')) {
      throw new Error('query 不能为空（除非传 path 读 L2 场景或指定 layers="L3"/"L2"）')
    }
    const rawLimit = Number(rawInput.limit)
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(10, Math.round(rawLimit))) : 5
    const hits = (await recallMemories($, api, scope, query, { layers, limit, ...(path !== '' ? { path } : {}) })).slice(0, limit)
    if (hits.length === 0) {
      return path !== ''
        ? `在「${scope.teamName} / ${scope.agentName}」中未找到 L2 场景文件「${path}」。`
        : `在「${scope.teamName} / ${scope.agentName}」的 ${layers.join('/')} 层没有命中相关记忆。`
    }
    return clip(
      hits
        .map((hit, index) => `${index + 1}. (${hit.layer}${hit.title && hit.layer === 'L2' ? ` ${hit.title}` : ''}) ${hit.body}${hit.id ? `\n   id=${hit.id}` : ''}`)
        .join('\n\n'),
    )
  }

  if (toolName === FULL_TOOL_NAMES.memoryUpdate) {
    const layer = String(rawInput.layer ?? '').trim().toUpperCase()
    const id = String(rawInput.id ?? '').trim()
    const content = String(rawInput.content ?? '').trim()
    if (layer === 'L0') throw new Error('L0 是原始对话，Hub 不支持按条改写')
    if (layer === 'L3') throw new Error('L3 是整块内容，不支持按条改写')
    if (layer !== 'L1' && layer !== 'L2') throw new Error('layer 只能是 L1 或 L2')
    if (id === '') throw new Error('id 不能为空')
    if (content === '') throw new Error('content 不能为空')
    if (scope.agentId === '') throw new Error('当前会话尚未选择专家：请先选择专家再改写其记忆')
    await updateMemory($, api, scope, layer, id, content)
    await onMemoryUpdated({ layer, id, chars: content.length })
    return `已改写 ${layer} 记忆 ${id}（${content.length} 字符）。`
  }

  if (toolName === FULL_TOOL_NAMES.skillSearch) {
    const query = String(rawInput.query ?? '').trim()
    if (query === '') throw new Error('query 不能为空')
    const rawTopK = Number(rawInput.top_k)
    const topK = Number.isFinite(rawTopK) ? Math.max(1, Math.min(20, Math.round(rawTopK))) : 5
    const found = await searchSkills($, api, scope.teamId, query, topK)
    const listing = scope.agentId ? await getSkillIndex($, api, scope.teamId, scope.agentId) : null
    const boundIds = listing ? new Set(trimSkillIndex(listing).ids) : null
    const hits = boundIds ? found.filter(item => boundIds.has(item.skill_id)) : found
    if (hits.length === 0) {
      if (boundIds && found.length > 0) {
        const names = [...new Set(found.map(item => item.name).filter(Boolean))]
        return `「${query}」命中的技能未绑定给当前专家（${names.join('、')}）。请参考上下文中的 <agent-memory-skills>。`
      }
      return `团队「${scope.teamName}」的技能库里没有匹配「${query}」的技能。`
    }
    const text = hits
      .map((hit, index) => `${index + 1}. ${hit.name} (id=${hit.skill_id}, v${hit.version ?? '?'})\n   ${hit.description.replace(/\s+/g, ' ')}`)
      .join('\n')
    return boundIds ? `${text}\n（已按当前专家绑定过滤）` : text
  }

  if (toolName === FULL_TOOL_NAMES.skillRead) {
    let skillId = String(rawInput.skill ?? '').trim()
    if (skillId === '') throw new Error('skill 不能为空')
    if (!skillId.startsWith('skl-')) {
      const hits = await searchSkills($, api, scope.teamId, skillId, 10)
      const match = hits.find(item => item.name === skillId) ?? hits[0]
      if (!match) throw new Error(`团队「${scope.teamName}」的技能库里没有匹配「${skillId}」的技能`)
      skillId = match.skill_id
    }
    const detail = await getSkill($, api, scope.teamId, skillId)
    if (detail.content === '') return `技能 ${detail.name} 没有正文内容。`
    return clip(`# 技能 ${detail.name}（id=${detail.skill_id} v${detail.version ?? '?'}）\n\n${detail.content}`)
  }

  throw new Error(`Unknown Agent Memory tool: ${toolName}`)
}
