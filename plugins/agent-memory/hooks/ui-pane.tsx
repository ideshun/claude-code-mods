import type { ElementTable, RenderInputOf, RenderSurface } from 'claude-code'
import type {
  AgentMemoryActivity,
  AgentMemoryBrowseState,
  AgentMemoryCatalogState,
  AgentMemoryHealth,
  AgentMemoryHit,
  AgentMemoryLayer,
  AgentMemoryLayerCounts,
  AgentMemoryRuntimeToggles,
  AgentMemoryUiState,
} from '../types'
import { ALL_LAYERS, effectiveFlags, isConfigured, kernelBaseOf, keyHintOf } from './config'
import type { AgentMemoryConfig } from './config'
import { msg, truncate } from './i18n'
import { matchRank } from './ui-bar'

const MEMORY_PREVIEW_CHARS = 600
const MEMORY_EXPANDED_CHARS = 6000

export type PaneActions = {
  setTab: (tab: 'experts' | 'memory' | 'diagnostics') => Promise<void>
  setSearch: (query: string) => Promise<void>
  selectTeam: (teamId: string) => Promise<void>
  selectAgent: (teamId: string, agentId: string) => Promise<void>
  useServerDefaultNow: () => Promise<void>
  clearSelection: () => Promise<void>
  refresh: () => Promise<void>
  checkHealth: () => Promise<void>
  loadMemory: (layer: AgentMemoryLayer, query: string, offset?: number) => Promise<void>
  setMemoryQuery: (query: string) => Promise<void>
  toggleMemoryExpand: (itemKey: string) => Promise<void>
  toggleFlag: (key: keyof AgentMemoryRuntimeToggles) => Promise<void>
  toggleIgnoreCurrentModel: () => Promise<void>
  closePane: () => Promise<void>
}

export type PaneRenderContext = {
  elements: ElementTable<RenderSurface>
  e: RenderInputOf<'Pane', RenderSurface>
  config: AgentMemoryConfig
  ui: AgentMemoryUiState
  catalog: AgentMemoryCatalogState
  health: AgentMemoryHealth
  activity: AgentMemoryActivity
  memory: AgentMemoryBrowseState
  toggles: AgentMemoryRuntimeToggles
  actions: PaneActions
}

function sanitizeMarkdown(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .trim()
}

function clipMarkdown(text: string, limit: number): { content: string; truncated: boolean } {
  const clean = sanitizeMarkdown(text)
  if (clean.length <= limit) return { content: clean, truncated: false }
  const slice = clean.slice(0, limit)
  const lastBreak = slice.lastIndexOf('\n')
  const cut = lastBreak > limit * 0.5 ? slice.slice(0, lastBreak) : slice
  return { content: `${cut.trimEnd()}\n\n…`, truncated: true }
}

function formatStamp(iso: string | undefined): string {
  if (!iso) return ''
  const match = iso.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/)
  return match ? `${match[1]} ${match[2]}` : iso.slice(0, 16)
}

function layerCountValue(counts: AgentMemoryLayerCounts | null, layer: AgentMemoryLayer): number | null {
  if (!counts) return null
  if (layer === 'L0') return typeof counts.L0_messages === 'number' ? counts.L0_messages : null
  return typeof counts[layer] === 'number' ? counts[layer] : null
}

function formatActivityLine(activity: AgentMemoryActivity, locale: 'zh' | 'en') {
  const parts: string[] = []
  if (activity.profile) {
    const p = activity.profile
    parts.push(
      msg(
        locale,
        `人设注入(${p.via}): 提示词 ${p.promptChars}字 · L3 ${p.l3Chars}字 · L2 ${p.l2Count}篇 · 技能 ${p.skillsCount}个`,
        `Profile(${p.via}): prompt ${p.promptChars}c · L3 ${p.l3Chars}c · L2 ${p.l2Count} · skills ${p.skillsCount}`,
      ),
    )
  }
  if (activity.recall) {
    const r = activity.recall
    parts.push(
      r.error
        ? msg(locale, `召回失败: ${truncate(r.error, 40)}`, `Recall failed: ${truncate(r.error, 40)}`)
        : msg(
          locale,
          `召回 ${r.hits} 条 (${r.layers || '无'}) ${r.ms}ms`,
          `Recalled ${r.hits} (${r.layers || 'none'}) ${r.ms}ms`,
        ),
    )
  }
  if (activity.write) {
    const w = activity.write
    parts.push(
      w.ok
        ? msg(
          locale,
          `写回 ${w.chars ?? 0} 字${w.replyChars ? `+助手 ${w.replyChars} 字` : ''}`,
          `Wrote ${w.chars ?? 0}c${w.replyChars ? ` (+${w.replyChars}c reply)` : ''}`,
        )
        : w.skipped
          ? msg(locale, `写回跳过 (${w.skipped})`, `Write skipped (${w.skipped})`)
          : msg(locale, '写回失败', 'Write failed'),
    )
  }
  if (activity.learn) {
    const l = activity.learn
    parts.push(
      l.ok
        ? msg(
          locale,
          `技能学习 ${l.status ?? 'ok'}${l.tools ? ` (${l.tools} 工具)` : ''}`,
          `Learned ${l.status ?? 'ok'}${l.tools ? ` (${l.tools} tools)` : ''}`,
        )
        : msg(locale, '技能学习失败', 'Skill learning failed'),
    )
  }
  if (activity.update) {
    parts.push(msg(locale, `改写 ${activity.update.layer} 记忆`, `Updated ${activity.update.layer}`))
  }
  return parts.join(' · ')
}

function memoryMetaLine(item: AgentMemoryHit, index: number): string {
  const parts = [`#${index + 1}`, item.layer]
  if (item.title && item.title !== item.layer) parts.push(truncate(item.title, 36))
  else if (item.role) parts.push(item.role)
  if (item.score != null) parts.push(`${(item.score * 100).toFixed(0)}%`)
  const stamp = formatStamp(item.createdAt)
  if (stamp) parts.push(stamp)
  if (item.id) parts.push(`id:${item.id}`)
  return parts.join(' · ')
}

export function renderAgentMemoryPane({
  elements,
  e,
  config,
  ui,
  catalog,
  health,
  activity,
  memory,
  toggles,
  actions,
}: PaneRenderContext) {
  const { Box, Text, Button, Markdown } = elements
  const Input = 'Input' in elements ? elements.Input : undefined
  const locale = ui.locale
  const configured = isConfigured(config)
  const flags = effectiveFlags(config, toggles)
  const activeTeamId = ui.activeTeamId || catalog.selection?.teamId || catalog.teams[0]?.teamId || ''
  const maxWidth = Math.max(36, e.props.bodyColumns - 6)
  const activitySummary = formatActivityLine(activity, locale)
  const serverDefault = catalog.serverDefault

  const header = (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1} flexWrap="wrap">
        <Box flexDirection="row" gap={1} alignItems="center">
          <Text bold color="claude">Agent Memory</Text>
          <Text color={catalog.selection ? 'success' : 'inactive'}>●</Text>
          {catalog.selection ? (
            <Text color="success" size="caption">
              {truncate(`${catalog.selection.teamName} / ${catalog.selection.agentName}`, Math.max(24, maxWidth - 16))}
            </Text>
          ) : (
            <Text dimColor size="caption">{msg(locale, '未选专家', 'No expert')}</Text>
          )}
        </Box>
      </Box>
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1} flexWrap="wrap">
        <Box flexDirection="row" gap={1}>
          <Button
            key="am:tab:experts"
            variant={ui.tab === 'experts' ? 'primary' : 'secondary'}
            label={msg(locale, '专家', 'Experts')}
            onPress={() => actions.setTab('experts')}
          />
          <Button
            key="am:tab:memory"
            variant={ui.tab === 'memory' ? 'primary' : 'secondary'}
            label={msg(locale, '记忆', 'Memory')}
            onPress={() => actions.setTab('memory')}
          />
          <Button
            key="am:tab:diagnostics"
            variant={ui.tab === 'diagnostics' ? 'primary' : 'secondary'}
            label={msg(locale, '诊断与开关', 'Settings')}
            onPress={() => actions.setTab('diagnostics')}
          />
        </Box>
        {configured && (
          <Button
            key="am:pane:refresh"
            plain
            dimColor
            label={ui.loading ? msg(locale, '同步中…', 'Syncing…') : msg(locale, '刷新', 'Refresh')}
            onPress={() => actions.refresh()}
          />
        )}
      </Box>
    </Box>
  )

  const notices = (
    <Box flexDirection="column">
      {ui.error !== '' && (
        <Text color="error" size="caption" wrap="wrap">
          {ui.error}
        </Text>
      )}
      {ui.proxyWarning !== '' && (
        <Text color="warning" size="caption" wrap="wrap">
          {ui.proxyWarning}
        </Text>
      )}
    </Box>
  )

  if (ui.tab === 'experts') {
    const needle = ui.search.trim()
    const rawAgents = activeTeamId ? (catalog.agentsByTeam[activeTeamId] ?? []) : []
    const ownedAgents = rawAgents.filter(agent => agent.owned)
    const hiddenOtherCount = rawAgents.length - ownedAgents.length
    const filteredAgents = needle === ''
      ? ownedAgents
      : ownedAgents
        .map((agent, index) => ({
          agent,
          index,
          rank: matchRank(needle, agent.name, `${agent.description} ${agent.agentId}`),
        }))
        .filter((item): item is { agent: typeof ownedAgents[number]; index: number; rank: number } => item.rank !== null)
        .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index))
        .map(item => item.agent)

    const matchedTeams = needle === ''
      ? catalog.teams
      : catalog.teams.filter(team => matchRank(needle, team.name, team.teamId) !== null)
    const visibleTeams = matchedTeams.length > 0
      ? (matchedTeams.some(team => team.teamId === activeTeamId)
        ? matchedTeams
        : [...catalog.teams.filter(team => team.teamId === activeTeamId), ...matchedTeams])
      : catalog.teams

    const isUsingServerDefault = Boolean(
      serverDefault &&
      catalog.selection &&
      catalog.selection.teamId === serverDefault.teamId &&
      catalog.selection.agentId === serverDefault.agentId,
    )

    return (
      <Box flexDirection="column" gap={1}>
        {header}
        {notices}
        {!ui.endpointActive && (
          <Box borderStyle="round" borderColor="promptBorder" paddingX={1} flexDirection="column" gap={1}>
            <Text color="warning" size="caption" wrap="wrap">
              {msg(
                locale,
                `当前模型在忽略名单中或端点未匹配（${ui.endpointReason}），输入框上方卡片与记忆注入已暂停。`,
                `Current model is ignored or endpoint mismatched (${ui.endpointReason}). Card and recall are paused.`,
              )}
            </Text>
            <Box flexDirection="row" gap={1} flexWrap="wrap">
              {ui.currentModel !== '' && (
                <Button
                  key="am:unignore-current-model"
                  variant="primary"
                  label={msg(locale, `取消忽略当前模型 (${truncate(ui.currentModel, 26)})`, `Restore current model (${truncate(ui.currentModel, 26)})`)}
                  onPress={() => actions.toggleIgnoreCurrentModel()}
                />
              )}
              {flags.requireMatchingBaseUrl && (
                <Button
                  key="am:disable-baseurl-match"
                  variant="secondary"
                  label={msg(locale, '关闭 Base URL 严格校验', 'Disable strict Base URL match')}
                  onPress={() => actions.toggleFlag('requireMatchingBaseUrl')}
                />
              )}
            </Box>
          </Box>
        )}
        {!configured ? (
          <Box borderStyle="round" borderColor="promptBorder" paddingX={1} flexDirection="column" gap={1}>
            <Text color="warning" wrap="wrap">
              {msg(
                locale,
                '请先在 Claude Code 插件设置（/plugin）中配置 Memory Hub URL 与 User Key。',
                'Configure Memory Hub URL and User Key in Claude Code plugin settings (/plugin) first.',
              )}
            </Text>
            <Button
              key="am:goto-diag"
              variant="primary"
              label={msg(locale, '查看配置与诊断说明', 'Open setup & diagnostics')}
              onPress={() => actions.setTab('diagnostics')}
            />
          </Box>
        ) : (
          <Box flexDirection="column" gap={1}>
            <Box borderStyle="round" borderColor="promptBorder" paddingX={1} flexDirection="column">
              <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1} flexWrap="wrap">
                <Text size="caption" bold>
                  {catalog.selection
                    ? msg(
                      locale,
                      `当前生效：${catalog.selection.agentName}`,
                      `Active: ${catalog.selection.agentName}`,
                    )
                    : msg(locale, '当前未选择专家', 'No active expert')}
                </Text>
                <Box flexDirection="row" gap={1}>
                  {serverDefault && !isUsingServerDefault && (
                    <Button
                      key="am:use-server-default"
                      plain
                      label={msg(locale, '切回默认', 'Use default')}
                      onPress={() => actions.useServerDefaultNow()}
                    />
                  )}
                  {catalog.selection && (
                    <Button
                      key="am:pane:clear"
                      plain
                      dimColor
                      label={msg(locale, '清除', 'Clear')}
                      onPress={() => actions.clearSelection()}
                    />
                  )}
                </Box>
              </Box>
              {catalog.bindings && (
                <Text dimColor size="caption">
                  {msg(
                    locale,
                    `绑定资产：Wiki ${catalog.bindings.wikis.length} · CodeGraph ${catalog.bindings.graphs.length} · Skill ${catalog.bindings.skills.length}`,
                    `Bound: Wiki ${catalog.bindings.wikis.length} · Graph ${catalog.bindings.graphs.length} · Skill ${catalog.bindings.skills.length}`,
                  )}
                </Text>
              )}
              {serverDefault && (
                <Text dimColor size="caption" wrap="wrap">
                  {msg(
                    locale,
                    `Agent Memory 默认专家：${serverDefault.teamName} / ${serverDefault.agentName}${flags.useServerDefault ? '（新会话自动切入）' : '（当前优先沿用本地上次选择）'}`,
                    `Agent Memory default: ${serverDefault.teamName} / ${serverDefault.agentName}${flags.useServerDefault ? ' (auto on new session)' : ' (local last choice preferred)'}`,
                  )}
                </Text>
              )}
              {activitySummary !== '' && (
                <Text dimColor size="caption" wrap="wrap">
                  {activitySummary}
                </Text>
              )}
            </Box>

            {Input && (
              <Input
                key="am:search"
                label={msg(locale, '筛选', 'Filter')}
                placeholder={msg(locale, '按专家名称或简介搜索…', 'Filter experts by name or description…')}
                value={ui.search}
                submitLabel={msg(locale, '筛选', 'filter')}
                onInput={value => void actions.setSearch(value)}
                onSubmit={value => void actions.setSearch(value)}
              />
            )}

            <Box flexDirection="column">
              <Text dimColor size="caption">{msg(locale, '团队', 'Teams')}</Text>
              {catalog.teams.length === 0 ? (
                <Text dimColor>
                  {ui.loading
                    ? msg(locale, '正在加载团队…', 'Loading teams…')
                    : msg(locale, '没有获取到可见团队，请检查诊断页签。', 'No teams returned. Check Settings tab.')}
                </Text>
              ) : (
                <Box flexDirection="row" gap={1} flexWrap="wrap">
                  {visibleTeams.map(team => (
                    <Button
                      key={`am:team:${team.teamId}`}
                      variant={team.teamId === activeTeamId ? 'primary' : 'secondary'}
                      label={truncate(team.name, 28)}
                      onPress={() => actions.selectTeam(team.teamId)}
                    />
                  ))}
                </Box>
              )}
            </Box>

            <Box flexDirection="column">
              <Text dimColor size="caption">
                {msg(
                  locale,
                  `我的专家 (${filteredAgents.length}) · 点击即切换`,
                  `My Experts (${filteredAgents.length}) · click to select`,
                )}
              </Text>
              {filteredAgents.length === 0 ? (
                <Text dimColor>
                  {ownedAgents.length === 0
                    ? msg(
                      locale,
                      '该团队下没有属于当前 User Key 的专家（Hub 仅允许读写本人名下的专家记忆）。',
                      'No experts owned by your user key in this team.',
                    )
                    : msg(locale, '没有匹配当前搜索条件的专家。', 'No experts match your filter.')}
                </Text>
              ) : (
                <Box flexDirection="column" gap="xs">
                  {filteredAgents.map(agent => {
                    const active = catalog.selection?.agentId === agent.agentId && catalog.selection?.teamId === activeTeamId
                    const isDefault = serverDefault?.agentId === agent.agentId && serverDefault?.teamId === activeTeamId
                    const badgeReserve = (active && isDefault) ? 16 : (active || isDefault) ? 9 : 2
                    const nameText = truncate(agent.name, Math.max(36, maxWidth - badgeReserve))
                    const descBudget = Math.max(0, maxWidth - badgeReserve - nameText.length - 2)
                    const desc = agent.description && descBudget >= 8 ? truncate(agent.description, descBudget) : ''
                    return (
                      <Box
                        key={`am:pane-row:${agent.agentId}`}
                        flexDirection="row"
                        justifyContent="space-between"
                        alignItems="center"
                        gap="sm"
                      >
                        <Box flexGrow={1} flexShrink={1} minWidth={0}>
                          <Button
                            key={`am:pick:${agent.agentId}`}
                            plain
                            onPress={() => actions.selectAgent(activeTeamId, agent.agentId)}
                          >
                            <Text size="footnote" weight={active ? 'semibold' : 'medium'} wrap="truncate">{nameText}</Text>
                            {desc !== '' && (
                              <Text dimColor size="caption" wrap="truncate">{`  ${desc}`}</Text>
                            )}
                          </Button>
                        </Box>
                        {(active || isDefault) && (
                          <Box flexDirection="row" alignItems="center" gap="xs" flexShrink={0}>
                            {active && <Text color="success" size="caption" weight="medium">{msg(locale, '当前', 'current')}</Text>}
                            {active && isDefault && <Text dimColor size="caption">·</Text>}
                            {isDefault && <Text color="claude" size="caption">{msg(locale, '默认', 'default')}</Text>}
                          </Box>
                        )}
                      </Box>
                    )
                  })}
                </Box>
              )}
              {hiddenOtherCount > 0 && (
                <Text dimColor size="caption">
                  {msg(
                    locale,
                    `已隐藏 ${hiddenOtherCount} 个非本人名下的专家`,
                    `${hiddenOtherCount} non-owned experts hidden`,
                  )}
                </Text>
              )}
            </Box>
          </Box>
        )}
      </Box>
    )
  }

  if (ui.tab === 'memory') {
    const counts = memory.counts
    const hasAnyHubCount = Boolean(
      counts && ((counts.L0_messages ?? 0) + (counts.L1 ?? 0) + (counts.L2 ?? 0) + (counts.L3 ?? 0) > 0),
    )
    const expandedSet = new Set(memory.expandedIds)

    return (
      <Box flexDirection="column" gap={1}>
        {header}
        {notices}
        {!catalog.selection ? (
          <Box borderStyle="round" borderColor="promptBorder" paddingX={1}>
            <Text dimColor>
              {msg(locale, '请先在「专家」页签或输入框上方选择一个专家。', 'Pick an expert first to browse memories.')}
            </Text>
          </Box>
        ) : (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1} flexWrap="wrap">
              <Box flexDirection="row" gap={1}>
                {ALL_LAYERS.map(layer => {
                  const cnt = layerCountValue(counts, layer)
                  const label = hasAnyHubCount && cnt !== null ? `${layer} (${cnt})` : layer
                  return (
                    <Button
                      key={`am:layer:${layer}`}
                      variant={memory.layer === layer ? 'primary' : 'secondary'}
                      label={label}
                      onPress={() => actions.loadMemory(layer, memory.query, 0)}
                    />
                  )
                })}
              </Box>
              <Button
                key="am:mem:reload"
                plain
                dimColor
                label={memory.loading ? msg(locale, '加载中…', 'Loading…') : msg(locale, '刷新', 'Reload')}
                onPress={() => actions.loadMemory(memory.layer, memory.query, 0)}
              />
            </Box>

            {Input && (
              <Box flexDirection="row" gap={1} alignItems="center">
                <Input
                  key="am:mem-query"
                  label={msg(locale, '检索', 'Search')}
                  placeholder={msg(locale, `在 ${memory.layer} 中按语义检索…`, `Semantic search ${memory.layer}…`)}
                  value={memory.query}
                  submitLabel={msg(locale, '检索', 'search')}
                  onInput={value => void actions.setMemoryQuery(value)}
                  onSubmit={value => void actions.loadMemory(memory.layer, value, 0)}
                />
                {memory.query !== '' && (
                  <Button
                    key="am:mem-clear"
                    plain
                    dimColor
                    label={msg(locale, '清空', 'Clear')}
                    onPress={() => actions.loadMemory(memory.layer, '', 0)}
                  />
                )}
              </Box>
            )}

            {activitySummary !== '' && (
              <Text dimColor size="caption" wrap="wrap">
                {activitySummary}
              </Text>
            )}

            <Text dimColor size="caption">
              {memory.loading
                ? msg(locale, `正在加载 ${memory.layer} 记忆…`, `Loading ${memory.layer} memories…`)
                : msg(
                  locale,
                  `${memory.layer}：当前展示 ${memory.items.length} 条${memory.total !== null && memory.total > memory.items.length ? ` / 共 ${memory.total} 条` : ''}${hasAnyHubCount ? ` · Hub 统计 L0 ${counts?.L0_messages ?? 0} · L1 ${counts?.L1 ?? 0} · L2 ${counts?.L2 ?? 0} · L3 ${counts?.L3 ?? 0}` : ''}`,
                  `${memory.layer}: showing ${memory.items.length}${memory.total !== null && memory.total > memory.items.length ? ` of ${memory.total}` : ''}${hasAnyHubCount ? ` · Hub L0 ${counts?.L0_messages ?? 0} · L1 ${counts?.L1 ?? 0} · L2 ${counts?.L2 ?? 0} · L3 ${counts?.L3 ?? 0}` : ''}`,
                )}
            </Text>

            {memory.error !== '' && <Text color="error" size="caption">{memory.error}</Text>}

            {memory.items.length === 0 ? (
              !memory.loading && (
                <Box borderStyle="round" borderColor="promptBorder" paddingX={1}>
                  <Text dimColor wrap="wrap">
                    {msg(
                      locale,
                      `${memory.layer} 层暂无内容（L1/L2/L3 需等待内核异步提炼后生成）。`,
                      `Nothing in ${memory.layer} yet (L1/L2/L3 arrive after kernel distillation).`,
                    )}
                  </Text>
                </Box>
              )
            ) : (
              <Box flexDirection="column" gap={1}>
                {memory.items.map((item, index) => {
                  const itemKey = `${memory.layer}:${item.id || index}`
                  const isExpanded = expandedSet.has(itemKey)
                  const limit = isExpanded ? MEMORY_EXPANDED_CHARS : MEMORY_PREVIEW_CHARS
                  const rendered = clipMarkdown(item.body, limit)
                  const isLazyL2 = memory.layer === 'L2' && item.body.trim() === '' && item.id.trim() !== ''
                  const canExpand = !isExpanded && (rendered.truncated || isLazyL2)
                  const canCollapse = isExpanded && (sanitizeMarkdown(item.body).length > MEMORY_PREVIEW_CHARS || memory.layer === 'L2')
                  return (
                    <Box
                      key={`am:mem-row:${index}`}
                      borderStyle="round"
                      borderColor="promptBorder"
                      paddingX={1}
                      flexDirection="column"
                    >
                      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
                        <Text dimColor size="caption" wrap="truncate">
                          {memoryMetaLine(item, index)}
                        </Text>
                        {(canExpand || canCollapse) && (
                          <Button
                            key={`am:mem-exp:${index}`}
                            plain
                            dimColor
                            label={canExpand ? (isLazyL2 ? msg(locale, '读取正文', 'Load body') : msg(locale, '展开全文', 'Expand')) : msg(locale, '收起', 'Collapse')}
                            onPress={() => actions.toggleMemoryExpand(itemKey)}
                          />
                        )}
                      </Box>
                      {rendered.content !== '' ? (
                        <Markdown text={rendered.content} />
                      ) : (
                        <Text dimColor size="caption">
                          {isLazyL2
                            ? (isExpanded
                              ? msg(locale, '正在加载 L2 场景正文…', 'Loading L2 scene…')
                              : msg(locale, '点击右上角「读取正文」加载此 L2 场景 Markdown', 'Click "Load body" to read this L2 scene'))
                            : msg(locale, '(空内容)', '(empty)')}
                        </Text>
                      )}
                    </Box>
                  )
                })}
                {memory.query === '' && (memory.total === null || memory.items.length < memory.total) && memory.items.length >= 20 && (
                  <Button
                    key="am:mem-more"
                    variant="secondary"
                    label={msg(locale, '加载更多', 'Load more')}
                    onPress={() => actions.loadMemory(memory.layer, '', memory.items.length)}
                  />
                )}
              </Box>
            )}
          </Box>
        )}
      </Box>
    )
  }

  // Diagnostics & runtime toggles tab
  const toggleButton = (key: keyof AgentMemoryRuntimeToggles, enabled: boolean, zh: string, en: string) => (
    <Button
      key={`am:toggle:${key}`}
      plain
      variant={enabled ? 'primary' : 'secondary'}
      label={`${enabled ? '[开] ' : '[关] '}${msg(locale, zh, en)}`}
      onPress={() => actions.toggleFlag(key)}
    />
  )

  return (
    <Box flexDirection="column" gap={1}>
      {header}
      {notices}

      <Box borderStyle="round" borderColor="promptBorder" paddingX={1} flexDirection="column">
        <Text bold size="caption">{msg(locale, '连接信息（在 /plugin 设置中修改）', 'Connection (edit via /plugin settings)')}</Text>
        <Text dimColor size="caption">{`Hub URL: ${config.hubUrl || '(未配置 / unset)'}`}</Text>
        <Text dimColor size="caption">{`Kernel URL: ${kernelBaseOf(config) || '(未配置 / unset)'}`}</Text>
        <Text dimColor size="caption">{`Instance ID: ${config.instanceId}`}</Text>
        <Text dimColor size="caption">{`User Key: ${config.userKey ? keyHintOf(config.userKey) : '(未配置 / unset)'}`}</Text>
        <Text dimColor size="caption">{`Model: ${ui.currentModel || '(未知 / unknown)'}`}</Text>
        <Text dimColor size="caption">{`ANTHROPIC_BASE_URL: ${ui.currentBaseUrl || '(未设置 / unset)'}`}</Text>
        <Text dimColor size="caption">
          {config.writeMinChars === 0
            ? msg(locale, '写回最短字数阈值：0（不限制）', 'Write-back min chars: 0 (no limit)')
            : msg(locale, `写回最短字数阈值：${config.writeMinChars} 字`, `Write-back min chars: ${config.writeMinChars}`)}
        </Text>
        <Text color={ui.endpointActive ? 'success' : 'warning'} size="caption" wrap="wrap">
          {ui.endpointActive
            ? msg(locale, '模型状态：已启用（默认显示，黑名单内的模型才隐藏）', 'Model status: active (shown by default unless blacklisted)')
            : msg(locale, `模型状态：已忽略，卡片与注入暂停（${ui.endpointReason}）`, `Model status: ignored (${ui.endpointReason})`)}
        </Text>
        {ui.ignoredModels.length > 0 && (
          <Text dimColor size="caption" wrap="wrap">
            {msg(locale, `已忽略模型黑名单：${ui.ignoredModels.join(', ')}`, `Ignored models: ${ui.ignoredModels.join(', ')}`)}
          </Text>
        )}
        {ui.currentModel !== '' && (
          <Button
            key="am:diag-ignore-model"
            plain
            label={
              ui.ignoredModels.some(m => m === ui.currentModel.trim().toLowerCase().replace(/\[[^\]]+\]$/, ''))
                ? msg(locale, `从黑名单移出当前模型 (${truncate(ui.currentModel, 28)})`, `Unignore current model (${truncate(ui.currentModel, 28)})`)
                : msg(locale, `忽略当前模型（此模型下隐藏卡片） (${truncate(ui.currentModel, 28)})`, `Ignore current model (hide card here) (${truncate(ui.currentModel, 28)})`)
            }
            onPress={() => actions.toggleIgnoreCurrentModel()}
          />
        )}
        {serverDefault && (
          <Text dimColor size="caption">
            {msg(
              locale,
              `服务端默认：${serverDefault.teamName} / ${serverDefault.agentName}${serverDefault.taskId !== 'default' ? ` (Task: ${serverDefault.taskId})` : ''}`,
              `Server default: ${serverDefault.teamName} / ${serverDefault.agentName}${serverDefault.taskId !== 'default' ? ` (Task: ${serverDefault.taskId})` : ''}`,
            )}
          </Text>
        )}
      </Box>

      <Box borderStyle="round" borderColor="promptBorder" paddingX={1} flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1} alignItems="center" flexWrap="wrap">
          <Button
            key="am:check-health"
            variant="primary"
            label={health.state === 'busy' ? msg(locale, '检测中…', 'Testing…') : msg(locale, '检测连接', 'Test connection')}
            onPress={() => actions.checkHealth()}
          />
          {health.state === 'ok' && (
            <Text color="success" size="caption">
              {msg(
                locale,
                `已连通 · ${health.user?.username || health.user?.userId || ''} · ${health.teamCount ?? 0} 团队 / ${health.ownedCount ?? 0} 本人专家 (${health.latencyMs ?? 0}ms)`,
                `Connected · ${health.user?.username || health.user?.userId || ''} · ${health.teamCount ?? 0} teams / ${health.ownedCount ?? 0} owned (${health.latencyMs ?? 0}ms)`,
              )}
            </Text>
          )}
          {health.state === 'bad' && health.error && (
            <Text color="error" size="caption">{truncate(health.error, 60)}</Text>
          )}
        </Box>

        {health.services.length > 0 && (
          <Box flexDirection="column">
            {health.services.map(service => (
              <Text key={`am:svc:${service.name}`} color={service.ok ? 'success' : 'error'} size="caption" wrap="wrap">
                {`${service.ok ? '✓' : '✗'} ${service.name} (${service.url}): ${service.detail}`}
              </Text>
            ))}
          </Box>
        )}
      </Box>

      <Box borderStyle="round" borderColor="promptBorder" paddingX={1} flexDirection="column">
        <Text bold size="caption">{msg(locale, '运行时快捷开关（立即生效并持久化）', 'Runtime toggles (saved immediately)')}</Text>
        {toggleButton(
          'requireMatchingBaseUrl',
          flags.requireMatchingBaseUrl,
          '直连模式按 ANTHROPIC_BASE_URL 域名严格匹配 Hub（本地网关下自动回退黑名单）',
          'Require ANTHROPIC_BASE_URL domain match in direct mode (blacklist applies behind local gateways)',
        )}
        {toggleButton(
          'projectAutoMatch',
          flags.projectAutoMatch,
          '按当前项目目录自动记忆并匹配对应专家（未命中再回退默认专家）',
          'Auto-remember & match expert by current project directory',
        )}
        {toggleButton(
          'pickOnFirstTurn',
          flags.pickOnFirstTurn,
          '新会话首轮发送前询问是否关联团队资产（关联 / 切换 / 不关联普通对话，点完自动续发）',
          'Ask whether to connect team assets before first turn sends (auto-sends on choice)',
        )}
        {toggleButton(
          'useServerDefault',
          flags.useServerDefault,
          '新会话自动使用 Agent Memory 默认专家（关闭则优先沿用本地上次选择）',
          'Auto-use Agent Memory server default expert on new sessions',
        )}
        {toggleButton('injectMemory', flags.injectMemory, '每轮召回记忆并隐式注入上下文', 'Recall & inject memories each turn')}
        {toggleButton('writeMemory', flags.writeMemory, '对话结束后写回 L0 记忆库', 'Write completed turns back to L0 memory')}
        {toggleButton('skillLearning', flags.skillLearning, '对话结束后归档至内核用于技能自学习', 'Send completed turns to kernel for skill learning')}
        {toggleButton('showSelectorBar', flags.showSelectorBar, '在输入框上方显示团队/专家选人条', 'Show team & expert selector bar above prompt')}
      </Box>

      {activitySummary !== '' && (
        <Text dimColor size="caption" wrap="wrap">
          {msg(locale, `最近活动：${activitySummary}`, `Last activity: ${activitySummary}`)}
        </Text>
      )}
    </Box>
  )
}
