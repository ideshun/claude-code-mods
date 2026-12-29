import type { CoreEngineInterface, ToolSpec } from 'claude-code'
import type { AgentMemoryHit, AgentMemorySelection } from '../types'
import {
  callKnowledgeTool,
  createSkill,
  deleteMemoryItems,
  extractSkill,
  getAgentBindings,
  getScopedResources,
  getSkill,
  getSkillIndex,
  listKnowledgeTools,
  patchSkill,
  readSkillFile,
  recallMemories,
  searchSkills,
  updateMemory,
  writeSkillFiles,
  writeWikiMarkdown,
} from './api'
import type {
  AgentMemoryApiContext,
  ApiHost,
  ConversationEntry,
  KnowledgeResource,
  KnowledgeToolEntry,
  SkillResourceFile,
  SkillSummary,
} from './api'
import { parseLayers } from './config'
import { quarantine, trimSkillIndex } from './prompt'

const TOOL_TEXT_LIMIT = 12000
/** Hub cannot filter skill search by binding, so fetch its maximum and filter locally. */
const BOUND_SKILL_SEARCH_TOP_K = 50
const BINDINGS_UNAVAILABLE_NOTE = '（注意：专家绑定接口暂不可用，当前结果为团队范围，未按专家绑定过滤）'

export const TOOL_NAMES = {
  expertList: 'am_expert_list',
  expertSwitch: 'am_expert_switch',
  knowledgeResources: 'am_knowledge_resources',
  knowledgeCall: 'am_knowledge_call',
  wikiWrite: 'am_wiki_write',
  memorySearch: 'am_memory_search',
  memoryUpdate: 'am_memory_update',
  memoryDelete: 'am_memory_delete',
  skillSearch: 'am_skill_search',
  skillRead: 'am_skill_read',
  skillFilesRead: 'am_skill_files_read',
  skillExtract: 'am_skill_extract',
  skillCreate: 'am_skill_create',
  skillPatch: 'am_skill_patch',
  skillFilesWrite: 'am_skill_files_write',
} as const

export const FULL_TOOL_NAMES = {
  expertList: `mcp__agent-memory__${TOOL_NAMES.expertList}`,
  expertSwitch: `mcp__agent-memory__${TOOL_NAMES.expertSwitch}`,
  knowledgeResources: `mcp__agent-memory__${TOOL_NAMES.knowledgeResources}`,
  knowledgeCall: `mcp__agent-memory__${TOOL_NAMES.knowledgeCall}`,
  wikiWrite: `mcp__agent-memory__${TOOL_NAMES.wikiWrite}`,
  memorySearch: `mcp__agent-memory__${TOOL_NAMES.memorySearch}`,
  memoryUpdate: `mcp__agent-memory__${TOOL_NAMES.memoryUpdate}`,
  memoryDelete: `mcp__agent-memory__${TOOL_NAMES.memoryDelete}`,
  skillSearch: `mcp__agent-memory__${TOOL_NAMES.skillSearch}`,
  skillRead: `mcp__agent-memory__${TOOL_NAMES.skillRead}`,
  skillFilesRead: `mcp__agent-memory__${TOOL_NAMES.skillFilesRead}`,
  skillExtract: `mcp__agent-memory__${TOOL_NAMES.skillExtract}`,
  skillCreate: `mcp__agent-memory__${TOOL_NAMES.skillCreate}`,
  skillPatch: `mcp__agent-memory__${TOOL_NAMES.skillPatch}`,
  skillFilesWrite: `mcp__agent-memory__${TOOL_NAMES.skillFilesWrite}`,
} as const

export const TOOL_SPECS: readonly ToolSpec[] = [
  {
    name: TOOL_NAMES.expertList,
    description:
      '列出当前 Agent Memory 账号下可见的专家（本人创建；开启「加载团队共享专家」设置后包含团队共享，及当前会话已关联专家），支持按关键词过滤。适合在 Orca Bot Chat、T3 Code 等无选人卡片的客户端中查看和选择专家。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '可选：按专家名称、简介、团队名或 ID 过滤。' },
        refresh: { type: 'boolean', description: '是否强制跳过缓存重新拉取列表，默认 false。' },
      },
      additionalProperties: false,
    },
    isDeferred: false,
  },
  {
    name: TOOL_NAMES.expertSwitch,
    description:
      '切换当前会话关联的 Agent Memory 专家（本人创建，或开启「加载团队共享专家」后的团队共享专家；传 expert="none" 可解除绑定进入普通会话），并立即返回新专家的 <session_context> 核心画像摘要，便于在无选人卡片的客户端（如 Orca Bot Chat / T3 Code）中直接通过对话切换专家。',
    inputSchema: {
      type: 'object',
      properties: {
        expert: { type: 'string', description: '目标专家名称、ID 或关键词；传 "none" / "clear" 取消专家关联。' },
        team: { type: 'string', description: '可选：当多个团队存在同名专家时，指定团队名称或 teamId。' },
        save_to_workspace: { type: 'boolean', description: '是否同时记住为当前项目目录的默认专家，默认 true。' },
      },
      required: ['expert'],
      additionalProperties: false,
    },
    isDeferred: false,
  },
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
    name: TOOL_NAMES.wikiWrite,
    description:
      '将整理好的 Markdown 文档写入并触发入库到当前专家绑定的团队 Wiki（需开启「允许写入团队 Wiki」开关）。适合把架构方案、排障结论沉淀回团队知识库。',
    inputSchema: {
      type: 'object',
      properties: {
        wiki_id: { type: 'string', description: '目标 Wiki 的 knowledge_id（来自 am_knowledge_resources）。' },
        filename: { type: 'string', description: '文档文件名，如 release-checklist.md。' },
        content: { type: 'string', description: 'Markdown 文档正文。' },
        ingest: { type: 'boolean', description: '是否立即触发 Wiki 入库索引，默认 true。' },
      },
      required: ['wiki_id', 'filename', 'content'],
      additionalProperties: false,
    },
    isDeferred: false,
  },
  {
    name: TOOL_NAMES.memorySearch,
    description:
      '按需检索或读取当前专家（含已借入团队记忆）在 Agent Memory 中的分层记忆：查 L1（原子记忆）与 L0（原始对话）传 query；读 <l2_scene_index> 中的某个 L2 场景全文时直接传 path（与 layers="L2"）；也可传 layers="L3" 读取核心画像。',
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
      '改写当前专家自有记忆库里的 L1（原子记忆）、L2（场景文件）或 L3（核心画像），用于纠正过时或错误的约定。L1/L2 需先用 am_memory_search 拿到 id 或 path 再调用；L3 覆盖整份核心画像无需 id。L0 原文只读不支持改写。',
    inputSchema: {
      type: 'object',
      properties: {
        layer: { type: 'string', enum: ['L1', 'L2', 'L3'], description: '只能传 L1、L2 或 L3。' },
        id: { type: 'string', description: 'L1 条目 ID 或 L2 场景路径（layer=L3 时可省略）。' },
        content: { type: 'string', description: '新的正文内容（整条覆盖）。' },
        summary: { type: 'string', description: '可选：更新 L2 场景文件时附带的摘要。' },
      },
      required: ['layer', 'content'],
      additionalProperties: false,
    },
    isDeferred: false,
  },
  {
    name: TOOL_NAMES.memoryDelete,
    description:
      '删除当前专家自有记忆库中过时或错误的 L1（原子记忆）或 L0（原始对话消息）。先用 am_memory_search 拿到 id 再调用。仅资产 Owner 可删除。',
    inputSchema: {
      type: 'object',
      properties: {
        layer: { type: 'string', enum: ['L0', 'L1'], description: '只能传 L0 或 L1。' },
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: '要删除的条目 ID 列表（1-20 条）。',
        },
      },
      required: ['layer', 'ids'],
      additionalProperties: false,
    },
    isDeferred: false,
  },
  {
    name: TOOL_NAMES.skillSearch,
    description:
      '在 Agent Memory 技能库中检索可复用技能，返回 skill_id、名称与描述。默认（respectBindings=true）仅返回当前专家在 Hub 绑定的技能；关闭 respectBindings 时检索整个团队技能库。命中后用 am_skill_read 读取正文并按步骤执行。',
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
      '读取 Agent Memory 技能库中某个 skill 的完整正文（Markdown，含执行步骤与版本号）。默认受 respectBindings 约束仅可读取当前专家已绑定的技能；关闭 respectBindings 时可读取团队技能。参数可传 skill_id（如 skl-...）或技能名。',
    inputSchema: {
      type: 'object',
      properties: {
        skill: { type: 'string', description: 'skill_id（如 skl-...）或技能名。' },
      },
      required: ['skill'],
      additionalProperties: false,
    },
    isDeferred: false,
  },
  {
    name: TOOL_NAMES.skillFilesRead,
    description:
      '读取云端 Skill 附带的脚本、配置或参考文件正文（对应 /v3/skill/files/read）。默认受 respectBindings 约束仅可读取当前专家已绑定技能的附属文件；关闭 respectBindings 时可读取团队技能。先通过 am_skill_read 确认 skill_id 与相对路径。',
    inputSchema: {
      type: 'object',
      properties: {
        skill_id: { type: 'string', description: '技能 ID（如 skl-...）。' },
        path: { type: 'string', description: '附属文件在 Skill 内的相对路径，如 scripts/check.sh。' },
        version: { type: 'number', description: '可选：指定读取的技能版本号。' },
      },
      required: ['skill_id', 'path'],
      additionalProperties: false,
    },
    isDeferred: false,
  },
  {
    name: TOOL_NAMES.skillExtract,
    description:
      '将当前会话的对话轨迹（或指定的总结文本）提交给 Agent Memory 内核异步提炼为可复用云端 Skill（/v3/skill/extract）。',
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: '希望重点提炼的主题或提示词（可选）。' },
        summary: { type: 'string', description: '可选：补充总结或操作步骤；省略时自动使用当前会话已记录对话。' },
      },
      additionalProperties: false,
    },
    isDeferred: false,
  },
  {
    name: TOOL_NAMES.skillCreate,
    description:
      '在当前专家名下创建新的云端 Skill（需开启「允许模型创建/修补 Skill」开关）。content 须包含完整的 Markdown 步骤（可带 frontmatter）。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '技能名称（1-64 字符，同专家下唯一）。' },
        content: { type: 'string', description: 'SKILL.md 完整正文。' },
      },
      required: ['name', 'content'],
      additionalProperties: false,
    },
    isDeferred: false,
  },
  {
    name: TOOL_NAMES.skillPatch,
    description:
      '对已有云端 Skill 做局部字符串替换修补（需开启「允许模型创建/修补 Skill」开关）。先用 am_skill_read 拿到 skill_id 与当前 version。',
    inputSchema: {
      type: 'object',
      properties: {
        skill_id: { type: 'string', description: '技能 ID（skl-...）。' },
        expected_version: { type: 'number', description: '期望的当前版本号（乐观锁，防止覆盖冲突）。' },
        old_string: { type: 'string', description: '待替换的原文片段。' },
        new_string: { type: 'string', description: '替换后的新片段。' },
        replace_all: { type: 'boolean', description: '是否替换全部匹配项，默认 false。' },
      },
      required: ['skill_id', 'expected_version', 'old_string', 'new_string'],
      additionalProperties: false,
    },
    isDeferred: false,
  },
  {
    name: TOOL_NAMES.skillFilesWrite,
    description:
      '向已有云端 Skill 写入附属脚本/模板文件（需开启「允许模型创建/修补 Skill」开关）。先用 am_skill_read 拿到 skill_id 与当前 version。',
    inputSchema: {
      type: 'object',
      properties: {
        skill_id: { type: 'string', description: '技能 ID（skl-...）。' },
        expected_version: { type: 'number', description: '期望的当前版本号。' },
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: '相对路径，如 scripts/lint.sh。' },
              content: { type: 'string', description: 'UTF-8 文件内容。' },
              is_executable: { type: 'boolean', description: '是否为可执行脚本。' },
            },
            required: ['path', 'content'],
            additionalProperties: false,
          },
          description: '待写入的文件列表。',
        },
      },
      required: ['skill_id', 'expected_version', 'files'],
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

type ScopedSkillsResult = {
  boundIds: ReadonlySet<string> | null
  source: 'none' | 'bindings' | 'listing' | 'unavailable'
}

/**
 * Resolve bound skill IDs consistently with `getScopedResources` and `respectBindings`:
 * - When `respectBindings` is false or no expert is selected -> team scope (`boundIds: null`).
 * - When `respectBindings` is true -> prefer structured `getAgentBindings().skills`;
 *   fall back to parsing `/v3/skill/listing` only when the bindings endpoint is unavailable;
 *   if neither binding source is available, fail open to team scope and report `unavailable` so callers can say so.
 */
async function resolveScopedSkillIds(
  $: ApiHost,
  api: AgentMemoryApiContext,
  scope: ToolScope,
): Promise<ScopedSkillsResult> {
  if (!api.config.respectBindings || scope.agentId === '') {
    return { boundIds: null, source: 'none' }
  }
  const bindings = await getAgentBindings($, api, scope.agentId)
  if (bindings !== null) {
    return { boundIds: new Set(bindings.skills), source: 'bindings' }
  }
  const listing = await getSkillIndex($, api, scope.teamId, scope.agentId, { bypassConfig: true })
  if (listing) {
    const ids = trimSkillIndex(listing).ids
    if (ids.length > 0) {
      return { boundIds: new Set(ids), source: 'listing' }
    }
  }
  return { boundIds: null, source: 'unavailable' }
}

function findExactSkillHit(hits: readonly SkillSummary[], rawSkill: string): SkillSummary | undefined {
  const lower = rawSkill.toLowerCase()
  return hits.find(item => item.skill_id === rawSkill || item.name.toLowerCase() === lower)
}

export type ToolScope = AgentMemorySelection | { teamId: string; teamName: string; agentId: ''; agentName: '' }

export type ToolExecutionOptions = {
  includeBorrowedMemories?: boolean
  allowSkillWrite?: boolean
  allowWikiWrite?: boolean
  sessionId?: string
  taskId?: string
  recentMessages?: readonly ConversationEntry[]
}

export async function executeAssetTool(
  $: ApiHost,
  api: AgentMemoryApiContext,
  scope: ToolScope,
  toolName: string,
  rawInput: Record<string, unknown>,
  onMemoryUpdated: (record: { layer: string; id: string; chars: number }) => Promise<void>,
  options?: ToolExecutionOptions,
): Promise<string> {
  if (toolName === FULL_TOOL_NAMES.knowledgeResources) {
    const { items, bindings, bindingsUnavailable } = await getScopedResources($, api, scope)
    const text = formatKnowledgeList(scope, items, {
      kind: typeof rawInput.kind === 'string' ? rawInput.kind : undefined,
      filter: typeof rawInput.filter === 'string' ? rawInput.filter : undefined,
    })
    if (!bindings) return `${text}\n${bindingsUnavailable ? BINDINGS_UNAVAILABLE_NOTE : '（当前为团队范围视图）'}`
    return `${text}\n范围：当前专家在 Hub 绑定的资产（wiki ${bindings.wikis.length} 个 / code-graph ${bindings.graphs.length} 个）。`
  }

  if (toolName === FULL_TOOL_NAMES.knowledgeCall) {
    const knowledgeId = String(rawInput.knowledge_id ?? '').trim()
    if (knowledgeId === '') throw new Error('knowledge_id 不能为空')
    const { items, bindings, bindingsUnavailable } = await getScopedResources($, api, scope)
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
      const listText = clip(formatToolsList(resource, tools))
      return bindingsUnavailable ? `${listText}\n${BINDINGS_UNAVAILABLE_NOTE}` : listText
    }
    const params = rawInput.params && typeof rawInput.params === 'object' && !Array.isArray(rawInput.params)
      ? (rawInput.params as Record<string, unknown>)
      : {}
    const data = await callKnowledgeTool($, api, resource.service_url, knowledgeId, toolNameArg, params)
    const text = clip(quarantine(typeof data.text === 'string' ? data.text : JSON.stringify(data, null, 2)))
    return bindingsUnavailable ? `${text}\n${BINDINGS_UNAVAILABLE_NOTE}` : text
  }

  if (toolName === FULL_TOOL_NAMES.wikiWrite) {
    if (!options?.allowWikiWrite) {
      throw new Error('Wiki 写入开关未开启：请在插件设置或 Agent Memory 侧栏「诊断与开关」中开启「允许模型写入团队 Wiki」。')
    }
    const wikiId = String(rawInput.wiki_id ?? '').trim()
    const filename = String(rawInput.filename ?? '').trim()
    const content = String(rawInput.content ?? '').trim()
    if (wikiId === '') throw new Error('wiki_id 不能为空')
    if (filename === '') throw new Error('filename 不能为空')
    if (content === '') throw new Error('content 不能为空')
    const { items, bindings, bindingsUnavailable } = await getScopedResources($, api, scope)
    if (bindingsUnavailable) {
      throw new Error('专家绑定接口暂不可用，已暂停 Wiki 写入以避免写入未绑定资源；请稍后重试或将 respectBindings 设为 false。')
    }
    const resource = items.find(item => item.knowledge_id === wikiId && item.type !== 'code-graph')
    if (!resource) {
      throw new Error(
        bindings
          ? `${wikiId} 不是当前专家已绑定的 Wiki 资源`
          : `未找到 Wiki 资源：${wikiId}`,
      )
    }
    await writeWikiMarkdown($, api, {
      teamId: scope.teamId,
      wikiId,
      filename,
      content,
      ingest: rawInput.ingest !== false,
    })
    return `已写入文档「${filename}」至 Wiki「${resource.name}」(${wikiId})，共 ${content.length} 字符。`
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
    const includeBorrowed = options?.includeBorrowedMemories ?? api.config.includeBorrowedMemories
    const hits: AgentMemoryHit[] = []
    const failures: string[] = []
    if (path !== '') {
      hits.push(...await recallMemories($, api, scope, query, { layers, limit, path, includeBorrowed }))
    } else {
      // `limit` applies per layer: query layers separately so a full L1 cannot crowd out L0.
      for (const layer of layers) {
        const layerErrors: string[] = []
        const layerHits = await recallMemories($, api, scope, query, {
          layers: [layer],
          limit,
          includeBorrowed,
          onError: message => layerErrors.push(message),
        }).catch((error: unknown) => {
          if (layerErrors.length === 0) layerErrors.push(error instanceof Error ? error.message : String(error))
          return [] as AgentMemoryHit[]
        })
        hits.push(...layerHits.slice(0, limit))
        if (layerErrors[0]) failures.push(`${layer}: ${layerErrors[0]}`)
      }
    }
    if (hits.length === 0 && failures.length > 0) {
      throw new Error(`记忆检索失败（不代表没有相关记忆）：${failures.join('；')}`)
    }
    if (hits.length === 0) {
      return path !== ''
        ? `在「${scope.teamName} / ${scope.agentName}」中未找到 L2 场景文件「${path}」。`
        : `在「${scope.teamName} / ${scope.agentName}」的 ${layers.join('/')} 层没有命中相关记忆。`
    }
    const text = clip(
      hits
        .map((hit, index) => {
          const src = hit.sourceName ? ` · 借入:${quarantine(hit.sourceName)}` : ''
          return `${index + 1}. (${hit.layer}${hit.title && hit.layer === 'L2' ? ` ${quarantine(hit.title)}` : ''}${src}) ${quarantine(hit.body)}${hit.id ? `\n   id=${hit.id}` : ''}`
        })
        .join('\n\n'),
    )
    return failures.length > 0 ? `${text}\n\n（部分记忆源检索失败，结果可能不完整：${failures.join('；')}）` : text
  }

  if (toolName === FULL_TOOL_NAMES.memoryUpdate) {
    const layer = String(rawInput.layer ?? '').trim().toUpperCase()
    const id = String(rawInput.id ?? '').trim()
    const content = String(rawInput.content ?? '').trim()
    const summary = typeof rawInput.summary === 'string' ? rawInput.summary.trim() : undefined
    if (layer === 'L0') throw new Error('L0 是原始对话，Hub 不支持按条改写')
    if (layer !== 'L1' && layer !== 'L2' && layer !== 'L3') throw new Error('layer 只能是 L1、L2 或 L3')
    if (layer !== 'L3' && id === '') throw new Error(`${layer} 层改写必须提供 id / path`)
    if (content === '') throw new Error('content 不能为空')
    if (scope.agentId === '') throw new Error('当前会话尚未选择专家：请先选择专家再改写其记忆')
    await updateMemory($, api, scope, layer, id, content, summary)
    await onMemoryUpdated({ layer, id: layer === 'L3' ? 'core' : id, chars: content.length })
    return `已改写 ${layer} 记忆 ${layer === 'L3' ? '(核心画像)' : id}（${content.length} 字符）。`
  }

  if (toolName === FULL_TOOL_NAMES.memoryDelete) {
    const layer = String(rawInput.layer ?? '').trim().toUpperCase()
    if (layer !== 'L0' && layer !== 'L1') throw new Error('layer 只能是 L0 或 L1')
    if (scope.agentId === '') throw new Error('当前会话尚未选择专家：请先选择专家再删除其记忆')
    const rawIds = Array.isArray(rawInput.ids) ? rawInput.ids : []
    const ids = rawIds.map(item => String(item ?? '').trim()).filter(Boolean).slice(0, 20)
    if (ids.length === 0) throw new Error('ids 不能为空')
    const { deletedCount } = await deleteMemoryItems($, api, scope, layer, ids)
    await onMemoryUpdated({ layer, id: `deleted:${deletedCount ?? ids.length}`, chars: 0 })
    if (deletedCount === null) return `已提交 ${layer} 记忆删除请求（${ids.join(', ')}），服务端未返回删除条数。`
    if (deletedCount < ids.length) {
      return `请求删除 ${layer} 记忆 ${ids.length} 条，服务端实际删除 ${deletedCount} 条（${ids.join(', ')}）；请重新检索确认剩余条目。`
    }
    return `已删除 ${layer} 记忆 ${deletedCount} 条（${ids.join(', ')}）。`
  }

  if (toolName === FULL_TOOL_NAMES.skillSearch) {
    const query = String(rawInput.query ?? '').trim()
    if (query === '') throw new Error('query 不能为空')
    const rawTopK = Number(rawInput.top_k)
    const topK = Number.isFinite(rawTopK) ? Math.max(1, Math.min(20, Math.round(rawTopK))) : 5
    const { boundIds, source } = await resolveScopedSkillIds($, api, scope)
    const found = await searchSkills($, api, scope.teamId, query, boundIds ? BOUND_SKILL_SEARCH_TOP_K : topK)
    const hits = (boundIds ? found.filter(item => boundIds.has(item.skill_id)) : found).slice(0, topK)
    if (hits.length === 0) {
      if (boundIds && found.length > 0) {
        const names = [...new Set(found.map(item => item.name).filter(Boolean))].slice(0, 5)
        return `「${query}」在团队技能库命中 ${found.length} 个技能（如 ${names.join('、')}），但均未绑定给当前专家（当前已启用 respectBindings 绑定范围限制）。如需使用，请在 Hub 为当前专家绑定对应技能，或将 respectBindings 设为 false 后重试；当前专家已绑定技能请参考 <agent-memory-skills>。`
      }
      return `团队「${scope.teamName}」的技能库里没有匹配「${query}」的技能。`
    }
    const text = hits
      .map((hit, index) => `${index + 1}. ${hit.name} (id=${hit.skill_id}, v${hit.version ?? '?'})\n   ${hit.description.replace(/\s+/g, ' ')}`)
      .join('\n')
    return source === 'unavailable' ? `${clip(text)}\n${BINDINGS_UNAVAILABLE_NOTE}` : clip(text)
  }

  if (toolName === FULL_TOOL_NAMES.skillRead) {
    const rawSkill = String(rawInput.skill ?? '').trim()
    if (rawSkill === '') throw new Error('skill 不能为空')
    const { boundIds } = await resolveScopedSkillIds($, api, scope)
    let skillId = rawSkill
    if (boundIds?.has(rawSkill) || /^skl[-_]/.test(rawSkill)) {
      skillId = rawSkill
    } else {
      const hits = await searchSkills($, api, scope.teamId, rawSkill, boundIds ? BOUND_SKILL_SEARCH_TOP_K : 10)
      if (boundIds) {
        const boundHits = hits.filter(item => boundIds.has(item.skill_id))
        const exactBound = findExactSkillHit(boundHits, rawSkill)
        if (exactBound) {
          skillId = exactBound.skill_id
        } else {
          const exactUnbound = findExactSkillHit(hits, rawSkill)
          if (exactUnbound) {
            throw new Error(
              `技能「${exactUnbound.name}」（${exactUnbound.skill_id}）未绑定给当前专家（当前已启用 respectBindings 绑定范围限制）。请在 Hub 为当前专家绑定该技能，或将 respectBindings 设为 false 后再读取。`,
            )
          }
          if (boundHits[0]) {
            skillId = boundHits[0].skill_id
          } else if (hits[0]) {
            throw new Error(
              `技能「${hits[0].name}」（${hits[0].skill_id}）未绑定给当前专家（当前已启用 respectBindings 绑定范围限制）。请在 Hub 为当前专家绑定该技能，或将 respectBindings 设为 false 后再读取。`,
            )
          } else {
            throw new Error(`未找到技能「${rawSkill}」`)
          }
        }
      } else {
        const match = findExactSkillHit(hits, rawSkill) ?? hits[0]
        if (!match) throw new Error(`未找到技能「${rawSkill}」`)
        skillId = match.skill_id
      }
    }
    if (boundIds && !boundIds.has(skillId)) {
      throw new Error(
        `技能 ${skillId} 未绑定给当前专家（当前已启用 respectBindings 绑定范围限制）。请先调用 am_skill_search 查看已绑定技能，或在 Hub 绑定该技能 / 将 respectBindings 设为 false 后再读取。`,
      )
    }
    const detail = await getSkill($, api, scope.teamId, skillId)
    return clip(`# ${detail.name} (${detail.skill_id}, v${detail.version ?? '?'})\n\n${detail.content}`)
  }

  if (toolName === FULL_TOOL_NAMES.skillFilesRead) {
    const skillId = String(rawInput.skill_id ?? '').trim()
    const path = String(rawInput.path ?? '').trim()
    if (skillId === '') throw new Error('skill_id 不能为空')
    if (path === '') throw new Error('path 不能为空')
    const { boundIds } = await resolveScopedSkillIds($, api, scope)
    if (boundIds && !boundIds.has(skillId)) {
      throw new Error(
        `技能 ${skillId} 未绑定给当前专家（当前已启用 respectBindings 绑定范围限制）。请先调用 am_skill_search 查看已绑定技能，或在 Hub 绑定该技能 / 将 respectBindings 设为 false 后再读取附属文件。`,
      )
    }
    const version = typeof rawInput.version === 'number' && Number.isFinite(rawInput.version)
      ? Math.max(1, Math.round(rawInput.version))
      : undefined
    const file = await readSkillFile($, api, { teamId: scope.teamId, skillId, path, version })
    return clip(`# ${skillId} :: ${file.path}\n\n${file.content}`)
  }

  if (toolName === FULL_TOOL_NAMES.skillExtract) {
    if (scope.agentId === '') throw new Error('当前会话尚未选择专家：请先选择专家再提炼技能')
    const reason = typeof rawInput.reason === 'string' && rawInput.reason.trim() !== '' ? rawInput.reason.trim() : undefined
    const summary = typeof rawInput.summary === 'string' ? rawInput.summary.trim() : ''
    const messages: ConversationEntry[] = []
    if (options?.recentMessages && options.recentMessages.length > 0) {
      messages.push(...options.recentMessages)
    }
    if (summary !== '') {
      messages.push({ role: 'assistant', content: summary })
    }
    if (messages.length === 0) {
      throw new Error('当前会话尚无可提炼的对话内容，请先进行对话或传入 summary。')
    }
    const res = await extractSkill($, api, scope, {
      sessionId: options?.sessionId,
      taskId: options?.taskId,
      messages,
      reason,
    })
    return `已提交云端 Skill 异步提炼（status=${res.status}${reason ? `, 提示=${reason}` : ''}）。`
  }

  if (toolName === FULL_TOOL_NAMES.skillCreate) {
    if (!options?.allowSkillWrite) {
      throw new Error('云端技能写入开关未开启：请在插件设置或 Agent Memory 侧栏「诊断与开关」中开启「允许模型创建/修补 Skill」。')
    }
    if (scope.agentId === '') throw new Error('当前会话尚未选择专家')
    const name = String(rawInput.name ?? '').trim()
    const content = String(rawInput.content ?? '').trim()
    if (name === '') throw new Error('name 不能为空')
    if (content === '') throw new Error('content 不能为空')
    const created = await createSkill($, api, scope, { name, content })
    return `已创建云端 Skill「${created.name}」（id=${created.skillId || 'ok'}, v${created.version ?? 1}）。`
  }

  if (toolName === FULL_TOOL_NAMES.skillPatch) {
    if (!options?.allowSkillWrite) {
      throw new Error('云端技能写入开关未开启：请在插件设置或 Agent Memory 侧栏「诊断与开关」中开启「允许模型创建/修补 Skill」。')
    }
    if (scope.agentId === '') throw new Error('当前会话尚未选择专家')
    const skillId = String(rawInput.skill_id ?? '').trim()
    const expectedVersion = Number(rawInput.expected_version)
    const oldString = String(rawInput.old_string ?? '')
    const newString = String(rawInput.new_string ?? '')
    if (skillId === '') throw new Error('skill_id 不能为空')
    if (!Number.isFinite(expectedVersion) || expectedVersion < 1) throw new Error('expected_version 必须为正整数')
    if (oldString === '') throw new Error('old_string 不能为空')
    const patched = await patchSkill($, api, scope, {
      skillId,
      expectedVersion: Math.round(expectedVersion),
      oldString,
      newString,
      replaceAll: rawInput.replace_all === true,
    })
    return `已修补云端 Skill ${patched.skillId}（新版本 v${patched.version ?? expectedVersion + 1}）。`
  }

  if (toolName === FULL_TOOL_NAMES.skillFilesWrite) {
    if (!options?.allowSkillWrite) {
      throw new Error('云端技能写入开关未开启：请在插件设置或 Agent Memory 侧栏「诊断与开关」中开启「允许模型创建/修补 Skill」。')
    }
    if (scope.agentId === '') throw new Error('当前会话尚未选择专家')
    const skillId = String(rawInput.skill_id ?? '').trim()
    const expectedVersion = Number(rawInput.expected_version)
    if (skillId === '') throw new Error('skill_id 不能为空')
    if (!Number.isFinite(expectedVersion) || expectedVersion < 1) throw new Error('expected_version 必须为正整数')
    const rawFiles = Array.isArray(rawInput.files) ? rawInput.files : []
    const files: SkillResourceFile[] = rawFiles
      .filter((entry): entry is Record<string, unknown> => entry !== null && typeof entry === 'object' && !Array.isArray(entry))
      .map(entry => ({
        path: String(entry.path ?? '').trim(),
        content: String(entry.content ?? ''),
        encoding: 'utf-8' as const,
        ...(typeof entry.is_executable === 'boolean' ? { is_executable: entry.is_executable } : {}),
      }))
      .filter(file => file.path !== '')
    if (files.length === 0) throw new Error('files 不能为空')
    const res = await writeSkillFiles($, api, scope, {
      skillId,
      expectedVersion: Math.round(expectedVersion),
      files,
    })
    return `已写入 ${files.length} 个附属文件到云端 Skill ${res.skillId}（v${res.version ?? expectedVersion + 1}）。`
  }

  throw new Error(`未知工具：${toolName}`)
}
