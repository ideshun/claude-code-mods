import type { ElementTable, RenderInputOf, RenderSurface } from 'claude-code'
import type {
  AgentMemoryActivity,
  AgentMemoryAssetsState,
  AgentMemoryBrowseState,
  AgentMemoryCatalogState,
  AgentMemoryHealth,
  AgentMemoryHit,
  AgentMemoryLayer,
  AgentMemoryLayerCounts,
  AgentMemoryPaneTab,
  AgentMemoryRuntimeToggles,
  AgentMemoryTask,
  AgentMemoryTimeRange,
  AgentMemoryUiState,
} from '../types'
import { isUsableExpert } from './api'
import { ALL_LAYERS, effectiveFlags, explainEndpointReason, isConfigured, kernelBaseOf, keyHintOf } from './config'
import type { AgentMemoryConfig } from './config'
import { msg, truncate } from './i18n'
import { matchRank } from './ui-bar'

const MEMORY_PREVIEW_CHARS = 600
const MEMORY_EXPANDED_CHARS = 6000
const TIME_RANGES: readonly { value: AgentMemoryTimeRange; zh: string; en: string }[] = [
  { value: 'all', zh: '全部', en: 'All' },
  { value: '24h', zh: '24h', en: '24h' },
  { value: '7d', zh: '7天', en: '7d' },
  { value: '30d', zh: '30天', en: '30d' },
]

export type PaneActions = {
  setTab: (tab: AgentMemoryPaneTab) => Promise<void>
  setSearch: (query: string) => Promise<void>
  setTaskDraft: (value: string) => Promise<void>
  selectTask: (task: AgentMemoryTask | null) => Promise<void>
  createTask: (title: string) => Promise<void>
  toggleEditPrompt: () => Promise<void>
  setPromptDraft: (value: string) => Promise<void>
  savePromptDraft: (value: string) => Promise<void>
  syncNow: () => Promise<void>
  createSkillNow: () => Promise<void>
  lockDefault: () => Promise<void>
  unlockDefault: () => Promise<void>
  selectTeam: (teamId: string) => Promise<void>
  selectAgent: (teamId: string, agentId: string) => Promise<void>
  useServerDefaultNow: () => Promise<void>
  clearSelection: () => Promise<void>
  refresh: () => Promise<void>
  checkHealth: () => Promise<void>
  loadMemory: (layer: AgentMemoryLayer, query: string, offset?: number) => Promise<void>
  setMemoryQuery: (query: string) => Promise<void>
  setMemoryTimeRange: (range: AgentMemoryTimeRange) => Promise<void>
  setMemorySource: (blockId: string, sourceName: string) => Promise<void>
  toggleMemoryExpand: (itemKey: string) => Promise<void>
  deleteMemoryItem: (layer: 'L0' | 'L1', itemId: string) => Promise<void>
  startEditMemory: (itemId: string, initialBody: string) => Promise<void>
  setMemoryEditDraft: (value: string) => Promise<void>
  saveEditMemory: (layer: 'L1' | 'L2' | 'L3', itemId: string, content: string) => Promise<void>
  cancelEditMemory: () => Promise<void>
  refreshAssets: () => Promise<void>
  toggleKnowledgeBind: (knowledgeId: string, bound: boolean) => Promise<void>
  syncCodeGraph: (codeGraphId: string) => Promise<void>
  toggleBorrowMemory: (blockId: string, borrowed: boolean) => Promise<void>
  scanLocalSkills: () => Promise<void>
  importLocalSkills: () => Promise<void>
  importLocalSessions: () => Promise<void>
  toggleFlag: (key: keyof AgentMemoryRuntimeToggles) => Promise<void>
  toggleIgnoreCurrentModel: () => Promise<void>
  setWorkspaceDraft: (value: string) => Promise<void>
  addWorkspaceRule: (list: 'allow' | 'ignore', entry?: string) => Promise<void>
  removeWorkspaceRule: (list: 'allow' | 'ignore', entry?: string) => Promise<void>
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
  assets: AgentMemoryAssetsState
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
        `人设(${p.via}): 提示词 ${p.promptChars}字 · L3 ${p.l3Chars}字 · L2 ${p.l2Count}篇 · 技能 ${p.skillsCount}${p.knowledgeCount ? ` · 知识 ${p.knowledgeCount}` : ''}${p.borrowedCount ? ` · 借入 ${p.borrowedCount}` : ''}${p.taskTitle ? ` · 任务:${truncate(p.taskTitle, 14)}` : ''}`,
        `Profile(${p.via}): prompt ${p.promptChars}c · L3 ${p.l3Chars}c · L2 ${p.l2Count} · skills ${p.skillsCount}${p.knowledgeCount ? ` · knowledge ${p.knowledgeCount}` : ''}${p.borrowedCount ? ` · borrowed ${p.borrowedCount}` : ''}`,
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
  if (activity.action) {
    parts.push(`${activity.action.label}${activity.action.detail ? `: ${truncate(activity.action.detail, 40)}` : ''}`)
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
  assets,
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
              {truncate(
                `${catalog.selection.teamName} / ${catalog.selection.agentName}${catalog.activeTask ? ` · ${catalog.activeTask.title}` : ''}`,
                Math.max(24, maxWidth - 16),
              )}
            </Text>
          ) : (
            <Text dimColor size="caption">{msg(locale, '未选专家', 'No expert')}</Text>
          )}
        </Box>
      </Box>
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1} flexWrap="wrap">
        <Box flexDirection="row" gap={1} flexWrap="wrap">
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
            key="am:tab:assets"
            variant={ui.tab === 'assets' ? 'primary' : 'secondary'}
            label={msg(locale, '资产', 'Assets')}
            onPress={() => actions.setTab('assets')}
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
            onPress={() => (ui.tab === 'assets' ? actions.refreshAssets() : actions.refresh())}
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
    const ownedAgents = rawAgents.filter(agent => isUsableExpert(agent, config.loadTeamSharedExperts))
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

    const teamTasks = activeTeamId ? (catalog.tasksByTeam[activeTeamId] ?? []) : []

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
              {ui.endpointReason.startsWith('workspace-ignored:')
                ? msg(
                  locale,
                  `当前目录命中忽略清单（${ui.endpointReason.slice('workspace-ignored:'.length)}），已跳过 Memory Hub 并隐藏卡片。`,
                  `Current workspace is in the ignorelist (${ui.endpointReason.slice('workspace-ignored:'.length)}); Memory Hub and card are paused.`,
                )
                : ui.endpointReason.startsWith('workspace-not-allowed:')
                  ? msg(
                    locale,
                    '当前目录不在启用清单内，已跳过 Memory Hub 并隐藏卡片。',
                    'Current workspace is not in the allowlist; Memory Hub and card are paused.',
                  )
                  : msg(
                    locale,
                    `当前模型在忽略名单中或端点未匹配（${ui.endpointReason}），输入框上方卡片与记忆注入已暂停。`,
                    `Current model is ignored or endpoint mismatched (${ui.endpointReason}). Card and recall are paused.`,
                  )}
            </Text>
            <Box flexDirection="row" gap={1} flexWrap="wrap">
              {ui.endpointReason.startsWith('workspace-not-allowed:') && ui.currentWorkspace !== '' && (
                <Button
                  key="am:banner-allow-current-ws"
                  variant="primary"
                  label={msg(locale, '将当前目录加入启用清单', 'Add current workspace to allowlist')}
                  onPress={() => actions.addWorkspaceRule('allow', ui.currentWorkspace)}
                />
              )}
              {ui.endpointReason.startsWith('workspace-ignored:') && ui.currentWorkspace !== '' && (
                <Button
                  key="am:banner-unignore-current-ws"
                  variant="primary"
                  label={msg(locale, '从忽略清单移出当前目录', 'Remove current workspace from ignorelist')}
                  onPress={() => actions.removeWorkspaceRule('ignore', ui.endpointReason.slice('workspace-ignored:'.length))}
                />
              )}
              {!ui.endpointReason.startsWith('workspace-') && ui.currentModel !== '' && (
                <Button
                  key="am:unignore-current-model"
                  variant="primary"
                  label={msg(locale, `取消忽略当前模型 (${truncate(ui.currentModel, 26)})`, `Restore current model (${truncate(ui.currentModel, 26)})`)}
                  onPress={() => actions.toggleIgnoreCurrentModel()}
                />
              )}
              {!ui.endpointReason.startsWith('workspace-') && flags.requireMatchingBaseUrl && (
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
            <Box borderStyle="round" borderColor="promptBorder" paddingX={1} flexDirection="column" gap="xs">
              <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1} flexWrap="wrap">
                <Text size="caption" bold>
                  {catalog.selection
                    ? msg(locale, `当前生效：${catalog.selection.agentName}`, `Active: ${catalog.selection.agentName}`)
                    : msg(locale, '当前未选择专家', 'No active expert')}
                </Text>
                <Box flexDirection="row" gap={1} flexWrap="wrap">
                  {catalog.selection && (
                    <Button
                      key="am:pane:sync"
                      plain
                      label={msg(locale, '同步资产', 'Sync')}
                      onPress={() => actions.syncNow()}
                    />
                  )}
                  {catalog.selection && (
                    <Button
                      key="am:pane:create-skill"
                      plain
                      label={msg(locale, '提炼技能', 'Extract skill')}
                      onPress={() => actions.createSkillNow()}
                    />
                  )}
                  {catalog.selection && (
                    <Button
                      key="am:pane:lock-default"
                      plain
                      label={msg(locale, '设为默认', 'Lock default')}
                      onPress={() => actions.lockDefault()}
                    />
                  )}
                  {serverDefault && (
                    <Button
                      key="am:pane:unlock-default"
                      plain
                      dimColor
                      label={msg(locale, '解除默认', 'Unlock')}
                      onPress={() => actions.unlockDefault()}
                    />
                  )}
                  {serverDefault && !isUsingServerDefault && (
                    <Button
                      key="am:use-server-default"
                      plain
                      label={msg(locale, '切回默认', 'Use default')}
                      onPress={() => actions.useServerDefaultNow()}
                    />
                  )}
                  {catalog.selection && Input && (
                    <Button
                      key="am:pane:edit-prompt"
                      plain
                      dimColor
                      label={ui.editingPrompt ? msg(locale, '取消改Prompt', 'Cancel edit') : msg(locale, '改Prompt', 'Edit prompt')}
                      onPress={() => actions.toggleEditPrompt()}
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
              {ui.editingPrompt && Input && catalog.selection && (
                <Box flexDirection="row" gap={1} alignItems="center">
                  <Input
                    key="am:edit-prompt-input"
                    label="Prompt"
                    placeholder={msg(locale, '输入新的专家系统提示词，回车保存…', 'Enter new expert system prompt…')}
                    value={ui.promptDraft}
                    submitLabel={msg(locale, '保存', 'Save')}
                    onInput={value => void actions.setPromptDraft(value)}
                    onSubmit={value => void actions.savePromptDraft(value)}
                  />
                </Box>
              )}
              {catalog.bindings && (
                <Text dimColor size="caption">
                  {msg(
                    locale,
                    `绑定资产：Wiki ${catalog.bindings.wikis.length} · CodeGraph ${catalog.bindings.graphs.length} · Skill ${catalog.bindings.skills.length} · 借入记忆 ${catalog.borrowedMemories.length}`,
                    `Bound: Wiki ${catalog.bindings.wikis.length} · Graph ${catalog.bindings.graphs.length} · Skill ${catalog.bindings.skills.length} · Borrowed ${catalog.borrowedMemories.length}`,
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
                    const nameText = truncate(agent.owned ? agent.name : `${agent.name}${msg(locale, '（共享）', ' (shared)')}`, Math.max(36, maxWidth - badgeReserve))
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

            {/* Team Task binding & quick create */}
            <Box borderStyle="round" borderColor="promptBorder" paddingX={1} flexDirection="column" gap="xs">
              <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
                <Text bold size="caption">
                  {msg(
                    locale,
                    `任务上下文 Task (${teamTasks.length})${catalog.activeTask ? ` · 已绑定：${truncate(catalog.activeTask.title, 20)}` : ''}`,
                    `Task Context (${teamTasks.length})${catalog.activeTask ? ` · Active: ${truncate(catalog.activeTask.title, 20)}` : ''}`,
                  )}
                </Text>
                {catalog.activeTask && (
                  <Button
                    key="am:task:clear"
                    plain
                    dimColor
                    label={msg(locale, '取消绑定', 'Unbind')}
                    onPress={() => actions.selectTask(null)}
                  />
                )}
              </Box>
              {teamTasks.length > 0 && (
                <Box flexDirection="row" gap={1} flexWrap="wrap">
                  {teamTasks.slice(0, 12).map(task => {
                    const isActive = catalog.activeTask?.taskId === task.taskId
                    return (
                      <Button
                        key={`am:task:${task.taskId}`}
                        variant={isActive ? 'primary' : 'secondary'}
                        label={truncate(task.title, 26)}
                        onPress={() => actions.selectTask(isActive ? null : task)}
                      />
                    )
                  })}
                </Box>
              )}
              {Input && (
                <Input
                  key="am:task-create"
                  label={msg(locale, '新建Task', 'New task')}
                  placeholder={msg(locale, '输入「标题 | 描述」回车创建并绑定…', 'Type "Title | Description" and press Enter…')}
                  value={ui.taskDraft}
                  submitLabel={msg(locale, '创建', 'Create')}
                  onInput={value => void actions.setTaskDraft(value)}
                  onSubmit={value => void actions.createTask(value)}
                />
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
    const isSelfSource = memory.sourceBlockId === ''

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
            {/* Self vs Borrowed memory source switcher */}
            {catalog.borrowedMemories.length > 0 && (
              <Box flexDirection="row" gap={1} alignItems="center" flexWrap="wrap">
                <Text dimColor size="caption">{msg(locale, '记忆源：', 'Source:')}</Text>
                <Button
                  key="am:memsrc:self"
                  variant={isSelfSource ? 'primary' : 'secondary'}
                  label={msg(locale, '自有记忆', 'Own memory')}
                  onPress={() => actions.setMemorySource('', '')}
                />
                {catalog.borrowedMemories.map(src => (
                  <Button
                    key={`am:memsrc:${src.blockId}`}
                    variant={memory.sourceBlockId === src.blockId ? 'primary' : 'secondary'}
                    label={msg(locale, `借入: ${truncate(src.agentName, 18)}`, `Borrowed: ${truncate(src.agentName, 18)}`)}
                    onPress={() => actions.setMemorySource(src.blockId, src.agentName)}
                  />
                ))}
              </Box>
            )}

            <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1} flexWrap="wrap">
              <Box flexDirection="row" gap={1} flexWrap="wrap">
                {ALL_LAYERS.map(layer => {
                  const cnt = isSelfSource ? layerCountValue(counts, layer) : null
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

            {/* Time range filter pills */}
            <Box flexDirection="row" gap={1} alignItems="center" flexWrap="wrap">
              <Text dimColor size="caption">{msg(locale, '时间：', 'Range:')}</Text>
              {TIME_RANGES.map(range => (
                memory.timeRange === range.value ? (
                  <Button
                    key={`am:time:${range.value}`}
                    variant="primary"
                    label={msg(locale, range.zh, range.en)}
                    onPress={() => actions.setMemoryTimeRange(range.value)}
                  />
                ) : (
                  <Button
                    key={`am:time:${range.value}`}
                    plain
                    variant="secondary"
                    label={msg(locale, range.zh, range.en)}
                    onPress={() => actions.setMemoryTimeRange(range.value)}
                  />
                )
              ))}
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
                  `${memory.sourceName ? `[借入:${memory.sourceName}] ` : ''}${memory.layer}：当前展示 ${memory.items.length} 条${memory.total !== null && memory.total > memory.items.length ? ` / 共 ${memory.total} 条` : ''}${isSelfSource && hasAnyHubCount ? ` · Hub L0 ${counts?.L0_messages ?? 0} · L1 ${counts?.L1 ?? 0} · L2 ${counts?.L2 ?? 0} · L3 ${counts?.L3 ?? 0}` : ''}`,
                  `${memory.sourceName ? `[Borrowed:${memory.sourceName}] ` : ''}${memory.layer}: showing ${memory.items.length}${memory.total !== null && memory.total > memory.items.length ? ` of ${memory.total}` : ''}`,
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
                  const canEdit = isSelfSource && Input !== undefined && (memory.layer === 'L1' || memory.layer === 'L2' || memory.layer === 'L3') && (memory.layer === 'L3' || item.id !== '')
                  const canDelete = isSelfSource && (memory.layer === 'L0' || memory.layer === 'L1') && item.id !== ''
                  const editTargetId = memory.layer === 'L3' ? '__L3__' : item.id
                  const isEditing = memory.editingItemId === editTargetId
                  const isConfirmDelete = memory.confirmDeleteId === item.id && item.id !== ''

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
                        <Box flexDirection="row" gap={1} flexShrink={0}>
                          {(canExpand || canCollapse) && (
                            <Button
                              key={`am:mem-exp:${index}`}
                              plain
                              dimColor
                              label={canExpand ? (isLazyL2 ? msg(locale, '读取正文', 'Load body') : msg(locale, '展开', 'Expand')) : msg(locale, '收起', 'Collapse')}
                              onPress={() => actions.toggleMemoryExpand(itemKey)}
                            />
                          )}
                          {canEdit && (
                            <Button
                              key={`am:mem-edit:${index}`}
                              plain
                              dimColor
                              label={isEditing ? msg(locale, '取消', 'Cancel') : msg(locale, '编辑', 'Edit')}
                              onPress={() => (isEditing ? actions.cancelEditMemory() : actions.startEditMemory(editTargetId, item.body))}
                            />
                          )}
                          {canDelete && (
                            <Button
                              key={`am:mem-del:${index}`}
                              plain
                              label={isConfirmDelete ? msg(locale, '确认删除', 'Confirm?') : msg(locale, '删除', 'Del')}
                              onPress={() => actions.deleteMemoryItem(memory.layer as 'L0' | 'L1', item.id)}
                            />
                          )}
                        </Box>
                      </Box>
                      {isEditing && Input ? (
                        <Input
                          key={`am:mem-edit-input:${index}`}
                          label={msg(locale, '修改', 'Edit')}
                          placeholder={msg(locale, '输入修正后的内容，回车保存…', 'Enter corrected content and press Enter…')}
                          value={memory.editDraft}
                          submitLabel={msg(locale, '保存', 'Save')}
                          onInput={value => void actions.setMemoryEditDraft(value)}
                          onSubmit={value => void actions.saveEditMemory(memory.layer as 'L1' | 'L2' | 'L3', item.id, value)}
                        />
                      ) : rendered.content !== '' ? (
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

            {/* Recent memory distillation / generation logs */}
            {memory.generationLogs.length > 0 && (
              <Box borderStyle="round" borderColor="promptBorder" paddingX={1} flexDirection="column">
                <Text bold size="caption">{msg(locale, '最近记忆演化日志 (L0→L1/L2/L3)', 'Recent memory generation logs')}</Text>
                {memory.generationLogs.slice(0, 6).map((log, idx) => (
                  <Text key={`am:genlog:${log.logId || idx}`} dimColor size="caption" wrap="truncate">
                    {`${log.status === 'failed' || log.status === 'error' ? '✗' : '✓'} ${log.layer} · ${log.status}${log.createdAt ? ` · ${formatStamp(log.createdAt)}` : ''}${log.error ? ` · ${truncate(log.error, 40)}` : log.summary ? ` · ${truncate(log.summary, 40)}` : ''}`}
                  </Text>
                ))}
              </Box>
            )}
          </Box>
        )}
      </Box>
    )
  }

  if (ui.tab === 'assets') {
    const wikis = assets.knowledge.filter(item => item.type !== 'code-graph')
    const graphs = assets.knowledge.filter(item => item.type === 'code-graph')
    return (
      <Box flexDirection="column" gap={1}>
        {header}
        {notices}
        {assets.notice !== '' && <Text color="success" size="caption" wrap="wrap">{assets.notice}</Text>}
        {assets.error !== '' && <Text color="error" size="caption" wrap="wrap">{assets.error}</Text>}

        {!catalog.selection ? (
          <Box borderStyle="round" borderColor="promptBorder" paddingX={1}>
            <Text dimColor>
              {msg(locale, '请先选择专家以管理其绑定的知识库、技能与借入记忆。', 'Select an expert to manage bound knowledge, skills, and borrowed memories.')}
            </Text>
          </Box>
        ) : (
          <Box flexDirection="column" gap={1}>
            {/* Cloud Skills + Quick Extract */}
            <Box borderStyle="round" borderColor="promptBorder" paddingX={1} flexDirection="column" gap="xs">
              <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
                <Text bold size="caption">{msg(locale, `云端技能 Skills (${assets.skills.length})`, `Cloud Skills (${assets.skills.length})`)}</Text>
                <Button
                  key="am:assets:extract-skill"
                  plain
                  label={msg(locale, '从当前会话提炼', 'Extract from session')}
                  onPress={() => actions.createSkillNow()}
                />
              </Box>
              {assets.skills.length === 0 ? (
                <Text dimColor size="caption">
                  {assets.loading
                    ? msg(locale, '正在加载技能…', 'Loading skills…')
                    : msg(locale, '当前专家暂无云端 Skill，可从下方导入本地 Skill 或点击右上角提炼。', 'No cloud skills yet.')}
                </Text>
              ) : (
                assets.skills.slice(0, 12).map(skill => (
                  <Text key={`am:skill:${skill.skillId}`} size="caption" wrap="truncate">
                    {`• ${skill.name}${skill.version ? ` (v${skill.version})` : ''}${skill.description ? ` — ${truncate(skill.description, 48)}` : ''}`}
                  </Text>
                ))
              )}
            </Box>

            {/* Wiki & Code-Graph management */}
            <Box borderStyle="round" borderColor="promptBorder" paddingX={1} flexDirection="column" gap="xs">
              <Text bold size="caption">
                {msg(locale, `团队知识库 (Wiki ${wikis.length} · CodeGraph ${graphs.length})`, `Team Knowledge (Wiki ${wikis.length} · CodeGraph ${graphs.length})`)}
              </Text>
              {assets.knowledge.length === 0 ? (
                <Text dimColor size="caption">
                  {assets.loading ? msg(locale, '正在加载知识库…', 'Loading knowledge…') : msg(locale, '暂无团队知识资产。', 'No team knowledge resources.')}
                </Text>
              ) : (
                assets.knowledge.slice(0, 16).map(item => {
                  const isGraph = item.type === 'code-graph'
                  return (
                    <Box key={`am:know:${item.knowledgeId}`} flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
                      <Box flexGrow={1} flexShrink={1} minWidth={0}>
                        <Text size="caption" wrap="truncate">
                          {`${item.bound ? '● ' : '○ '}[${isGraph ? 'Graph' : 'Wiki'}] ${truncate(item.name, 26)}${item.branch ? ` (${item.branch})` : ''}${item.updatedAt ? ` · ${item.updatedAt.slice(0, 10)}` : ''}`}
                        </Text>
                      </Box>
                      <Box flexDirection="row" gap={1} flexShrink={0}>
                        {isGraph && (
                          <Button
                            key={`am:sync-cg:${item.knowledgeId}`}
                            plain
                            dimColor
                            label={assets.busyKey === `sync:${item.knowledgeId}` ? '…' : msg(locale, '同步索引', 'Sync')}
                            onPress={() => actions.syncCodeGraph(item.knowledgeId)}
                          />
                        )}
                        <Button
                          key={`am:bind-k:${item.knowledgeId}`}
                          plain
                          label={assets.busyKey === `k:${item.knowledgeId}` ? '…' : item.bound ? msg(locale, '解绑', 'Unbind') : msg(locale, '绑定', 'Bind')}
                          onPress={() => actions.toggleKnowledgeBind(item.knowledgeId, item.bound)}
                        />
                      </Box>
                    </Box>
                  )
                })
              )}
            </Box>

            {/* Borrowed team shared memories */}
            <Box borderStyle="round" borderColor="promptBorder" paddingX={1} flexDirection="column" gap="xs">
              <Text bold size="caption">
                {msg(
                  locale,
                  `团队共享记忆借入 (已借入 ${catalog.borrowedMemories.length}/2)`,
                  `Borrow Team Shared Memories (${catalog.borrowedMemories.length}/2)`,
                )}
              </Text>
              {assets.sharedMemories.length === 0 ? (
                <Text dimColor size="caption">{msg(locale, '当前团队暂无可借入的共享记忆资产。', 'No team shared memories available.')}</Text>
              ) : (
                assets.sharedMemories.slice(0, 10).map(block => (
                  <Box key={`am:share:${block.blockId}`} flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
                    <Text size="caption" wrap="truncate">
                      {`${block.borrowed ? '● ' : '○ '}${truncate(block.title, 34)}`}
                    </Text>
                    <Button
                      key={`am:borrow:${block.blockId}`}
                      plain
                      label={assets.busyKey === `m:${block.blockId}` ? '…' : block.borrowed ? msg(locale, '解绑', 'Unbind') : msg(locale, '借入', 'Borrow')}
                      onPress={() => actions.toggleBorrowMemory(block.blockId, block.borrowed)}
                    />
                  </Box>
                ))
              )}
            </Box>

            {/* Local Claude Code asset import */}
            <Box borderStyle="round" borderColor="promptBorder" paddingX={1} flexDirection="column" gap="xs">
              <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1} flexWrap="wrap">
                <Text bold size="caption">{msg(locale, '本机 Claude Code 资产导入', 'Import local Claude Code assets')}</Text>
                <Box flexDirection="row" gap={1}>
                  <Button
                    key="am:local:scan"
                    variant="secondary"
                    label={assets.busyKey === 'scan-local' ? msg(locale, '扫描中…', 'Scanning…') : msg(locale, '扫描本机 Skill', 'Scan skills')}
                    onPress={() => actions.scanLocalSkills()}
                  />
                  <Button
                    key="am:local:import-skills"
                    variant="primary"
                    label={assets.busyKey === 'import-skills' ? msg(locale, '导入中…', 'Importing…') : msg(locale, '导入 Skill', 'Import skills')}
                    onPress={() => actions.importLocalSkills()}
                  />
                  <Button
                    key="am:local:import-sessions"
                    variant="secondary"
                    label={assets.busyKey === 'import-sessions' ? msg(locale, '导入中…', 'Importing…') : msg(locale, '导入近5会话', 'Import sessions')}
                    onPress={() => actions.importLocalSessions()}
                  />
                </Box>
              </Box>
              {assets.localSkills.length > 0 && (
                <Box flexDirection="column">
                  {assets.localSkills.slice(0, 8).map(skill => (
                    <Text key={`am:locskill:${skill.path}`} dimColor size="caption" wrap="truncate">
                      {`• [${skill.scope}] ${skill.name}${skill.resourceCount > 0 ? ` (+${skill.resourceCount} files)` : ''}${skill.description ? ` — ${truncate(skill.description, 40)}` : ''}`}
                    </Text>
                  ))}
                </Box>
              )}
            </Box>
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
        {health.instances && health.instances.length > 0 && (
          <Text dimColor size="caption" wrap="wrap">
            {msg(
              locale,
              `可用实例：${health.instances.map(i => `${i.instanceId}(${i.name})`).join(', ')}`,
              `Instances: ${health.instances.map(i => `${i.instanceId} (${i.name})`).join(', ')}`,
            )}
          </Text>
        )}
        <Text dimColor size="caption">{`User Key: ${config.userKey ? keyHintOf(config.userKey) : '(未配置 / unset)'}`}</Text>
        <Text dimColor size="caption">{`Workspace: ${ui.currentWorkspace || '(未知 / unknown)'}`}</Text>
        <Text dimColor size="caption">{`Model: ${ui.currentModel || '(未知 / unknown)'}`}</Text>
        <Text dimColor size="caption">{`ANTHROPIC_BASE_URL: ${ui.currentBaseUrl || '(未设置 / unset)'}`}</Text>
        <Text dimColor size="caption">
          {config.writeMinChars === 0
            ? msg(locale, '写回最短字数阈值：0（不限制）', 'Write-back min chars: 0 (no limit)')
            : msg(locale, `写回最短字数阈值：${config.writeMinChars} 字`, `Write-back min chars: ${config.writeMinChars}`)}
        </Text>
        <Text color={ui.endpointActive ? 'success' : 'warning'} size="caption" wrap="wrap">
          {ui.endpointActive
            ? msg(locale, '启用状态：已启用（走 Memory Hub 并显示卡片）', 'Activation status: active (Memory Hub & card enabled)')
            : msg(
                locale,
                `启用状态：已暂停（${explainEndpointReason(locale, ui.endpointReason, [...config.allowedWorkspaces, ...ui.allowedWorkspaces])}）`,
                `Activation status: paused (${explainEndpointReason('en', ui.endpointReason, [...config.allowedWorkspaces, ...ui.allowedWorkspaces])})`,
              )}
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

      {(() => {
        const wsCur = ui.currentWorkspace
        const wsParent = wsCur.includes('/') ? wsCur.slice(0, wsCur.lastIndexOf('/')) : ''
        const wsParentName = wsParent.split('/').filter(Boolean).pop() ?? ''
        const hasParent = wsParent !== '' && wsParent !== '/Users' && wsParent !== '/home'
        const runtimeAllowLower = new Set(ui.allowedWorkspaces.map(r => r.toLowerCase()))
        const runtimeIgnoreLower = new Set(ui.ignoredWorkspaces.map(r => r.toLowerCase()))
        const staticAllow = config.allowedWorkspaces
        const staticIgnore = config.ignoredWorkspaces
        const combinedAllowCount = staticAllow.length + ui.allowedWorkspaces.length
        const curInRuntimeAllow = wsCur !== '' && runtimeAllowLower.has(wsCur.toLowerCase())
        const curInRuntimeIgnore = wsCur !== '' && runtimeIgnoreLower.has(wsCur.toLowerCase())
        const selectableDirs = ui.knownWorkspaces.filter(
          dir => !runtimeAllowLower.has(dir.toLowerCase()) && !runtimeIgnoreLower.has(dir.toLowerCase()),
        )

        return (
          <Box borderStyle="round" borderColor="promptBorder" paddingX={1} flexDirection="column" gap={1}>
            <Text bold size="caption">
              {msg(locale, '工作空间启用 / 忽略清单（黑白名单）', 'Workspace Allowlist / Ignorelist')}
            </Text>
            <Text dimColor size="caption" wrap="wrap">
              {combinedAllowCount === 0
                ? msg(
                  locale,
                  '启用清单为空：默认全部目录走 Memory Hub；加入忽略清单的目录将不走 Hub 且隐藏卡片。',
                  'Allowlist empty: all workspaces enabled by default; ignored workspaces skip Memory Hub and hide the card.',
                )
                : msg(
                  locale,
                  '已配置启用清单：仅匹配启用清单的目录走 Memory Hub 并显示卡片（忽略清单始终优先）。',
                  'Allowlist active: only matching workspaces use Memory Hub and show the card (ignorelist always wins).',
                )}
            </Text>

            {wsCur !== '' && (
              <Box flexDirection="row" gap={1} flexWrap="wrap">
                {curInRuntimeAllow ? (
                  <Button
                    key="am:ws-unallow-cur"
                    variant="secondary"
                    label={msg(locale, '移出启用清单（当前目录）', 'Remove current from allowlist')}
                    onPress={() => actions.removeWorkspaceRule('allow', wsCur)}
                  />
                ) : (
                  <Button
                    key="am:ws-allow-cur"
                    variant="primary"
                    label={msg(locale, '加入启用清单（当前目录）', 'Allow current workspace')}
                    onPress={() => actions.addWorkspaceRule('allow', wsCur)}
                  />
                )}
                {curInRuntimeIgnore ? (
                  <Button
                    key="am:ws-unignore-cur"
                    variant="secondary"
                    label={msg(locale, '移出忽略清单（当前目录）', 'Unignore current workspace')}
                    onPress={() => actions.removeWorkspaceRule('ignore', wsCur)}
                  />
                ) : (
                  <Button
                    key="am:ws-ignore-cur"
                    variant="secondary"
                    label={msg(locale, '加入忽略清单（当前目录）', 'Ignore current workspace')}
                    onPress={() => actions.addWorkspaceRule('ignore', wsCur)}
                  />
                )}
                {hasParent && wsParentName !== '' && (
                  <Button
                    key="am:ws-allow-parent"
                    plain
                    label={msg(locale, `+ 启用父目录 (${truncate(wsParentName, 18)})`, `+ Allow parent (${truncate(wsParentName, 18)})`)}
                    onPress={() => actions.addWorkspaceRule('allow', wsParent)}
                  />
                )}
              </Box>
            )}

            {Input && (
              <Box flexDirection="row" gap={1} alignItems="center" flexWrap="wrap">
                <Input
                  key="am:ws-rule-input"
                  value={ui.workspaceDraft}
                  placeholder={msg(locale, '输入目录路径、文件夹名或通配符（如 fe-*）', 'Path, folder name, or pattern (e.g. fe-*)')}
                  submitLabel={msg(locale, '+ 启用', '+ Allow')}
                  onInput={value => void actions.setWorkspaceDraft(value)}
                  onSubmit={value => {
                    if (value.trim() !== '') void actions.addWorkspaceRule('allow', value)
                  }}
                />
                <Button
                  key="am:ws-add-allow-draft"
                  variant="secondary"
                  label={msg(locale, '+ 加入启用', '+ Allow')}
                  onPress={() => {
                    if (ui.workspaceDraft.trim() !== '') return actions.addWorkspaceRule('allow', ui.workspaceDraft)
                    return Promise.resolve()
                  }}
                />
                <Button
                  key="am:ws-add-ignore-draft"
                  variant="secondary"
                  label={msg(locale, '+ 加入忽略', '+ Ignore')}
                  onPress={() => {
                    if (ui.workspaceDraft.trim() !== '') return actions.addWorkspaceRule('ignore', ui.workspaceDraft)
                    return Promise.resolve()
                  }}
                />
              </Box>
            )}

            <Box flexDirection="column">
              <Box flexDirection="row" justifyContent="space-between" alignItems="center">
                <Text bold size="caption">
                  {msg(locale, `启用清单 (${combinedAllowCount})`, `Allowlist (${combinedAllowCount})`)}
                </Text>
                {ui.allowedWorkspaces.length > 0 && (
                  <Button
                    key="am:ws-clear-allow"
                    plain
                    label={msg(locale, '清空', 'Clear')}
                    onPress={() => actions.removeWorkspaceRule('allow', 'all')}
                  />
                )}
              </Box>
              {combinedAllowCount === 0 && (
                <Text dimColor size="caption">{msg(locale, '  （空 — 默认全部工作空间启用）', '  (empty — all workspaces enabled)')}</Text>
              )}
              {staticAllow.map((rule, idx) => (
                <Text key={`am:ws-static-allow:${idx}`} dimColor size="caption">
                  {`  ✓ ${rule} ${msg(locale, '(Settings)', '(Settings)')}`}
                </Text>
              ))}
              {ui.allowedWorkspaces.map((rule, idx) => (
                <Box key={`am:ws-allow:${idx}`} flexDirection="row" justifyContent="space-between" alignItems="center">
                  <Text color="success" size="caption">{`  ✓ ${truncate(rule, 48)}`}</Text>
                  <Button
                    key={`am:ws-rm-allow:${idx}`}
                    plain
                    label="✕"
                    onPress={() => actions.removeWorkspaceRule('allow', rule)}
                  />
                </Box>
              ))}
            </Box>

            <Box flexDirection="column">
              <Box flexDirection="row" justifyContent="space-between" alignItems="center">
                <Text bold size="caption">
                  {msg(
                    locale,
                    `忽略清单 (${staticIgnore.length + ui.ignoredWorkspaces.length})`,
                    `Ignorelist (${staticIgnore.length + ui.ignoredWorkspaces.length})`,
                  )}
                </Text>
                {ui.ignoredWorkspaces.length > 0 && (
                  <Button
                    key="am:ws-clear-ignore"
                    plain
                    label={msg(locale, '清空', 'Clear')}
                    onPress={() => actions.removeWorkspaceRule('ignore', 'all')}
                  />
                )}
              </Box>
              {staticIgnore.length + ui.ignoredWorkspaces.length === 0 && (
                <Text dimColor size="caption">{msg(locale, '  （空）', '  (empty)')}</Text>
              )}
              {staticIgnore.map((rule, idx) => (
                <Text key={`am:ws-static-ignore:${idx}`} dimColor size="caption">
                  {`  ⊘ ${rule} ${msg(locale, '(Settings)', '(Settings)')}`}
                </Text>
              ))}
              {ui.ignoredWorkspaces.map((rule, idx) => (
                <Box key={`am:ws-ignore:${idx}`} flexDirection="row" justifyContent="space-between" alignItems="center">
                  <Text color="warning" size="caption">{`  ⊘ ${truncate(rule, 48)}`}</Text>
                  <Button
                    key={`am:ws-rm-ignore:${idx}`}
                    plain
                    label="✕"
                    onPress={() => actions.removeWorkspaceRule('ignore', rule)}
                  />
                </Box>
              ))}
            </Box>

            {selectableDirs.length > 0 && (
              <Box flexDirection="column">
                <Text bold size="caption">
                  {msg(locale, '选择目录 / 工作空间（最近与同级目录）', 'Pick directory / workspace (recent & siblings)')}
                </Text>
                {selectableDirs.slice(0, 8).map((dir, idx) => {
                  const shortName = dir.split('/').filter(Boolean).pop() ?? dir
                  return (
                    <Box key={`am:ws-pick:${idx}`} flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
                      <Text dimColor size="caption">{`  ${truncate(shortName, 22)} · ${truncate(dir, 36)}`}</Text>
                      <Box flexDirection="row" gap={1}>
                        <Button
                          key={`am:ws-pick-allow:${idx}`}
                          plain
                          label={msg(locale, '+启用', '+Allow')}
                          onPress={() => actions.addWorkspaceRule('allow', dir)}
                        />
                        <Button
                          key={`am:ws-pick-ignore:${idx}`}
                          plain
                          label={msg(locale, '+忽略', '+Ignore')}
                          onPress={() => actions.addWorkspaceRule('ignore', dir)}
                        />
                      </Box>
                    </Box>
                  )
                })}
              </Box>
            )}
          </Box>
        )
      })()}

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
          '新会话首轮发送前询问是否关联团队资产（关联 / 切换 / 不关联普通会话）',
          'Ask whether to connect team assets before first turn sends (auto-sends on choice)',
        )}
        {toggleButton(
          'useServerDefault',
          flags.useServerDefault,
          '新会话自动使用 Agent Memory 默认专家（关闭则优先沿用本地上次选择）',
          'Auto-use Agent Memory server default expert on new sessions',
        )}
        {toggleButton('injectMemory', flags.injectMemory, '每轮召回记忆并隐式注入上下文', 'Recall & inject memories each turn')}
        {toggleButton('knowledgeIndex', flags.knowledgeIndex, '首轮静态预注已绑定的 Wiki / CodeGraph 清单', 'Pre-inject bound Wiki / CodeGraph catalogue')}
        {toggleButton('includeBorrowedMemories', flags.includeBorrowedMemories, '联合召回借入的团队共享记忆（最多 2 个，只读）', 'Include borrowed shared memories in recall (max 2)')}
        {toggleButton('writeMemory', flags.writeMemory, '对话结束后写回 L0 记忆库', 'Write completed turns back to L0 memory')}
        {toggleButton('skillLearning', flags.skillLearning, '对话结束后归档至内核用于技能自学习', 'Send completed turns to kernel for skill learning')}
        {toggleButton('allowSkillWrite', flags.allowSkillWrite, '允许模型创建 / 修补云端 Skill（am_skill_create/patch）', 'Allow model to create/patch cloud skills')}
        {toggleButton('allowWikiWrite', flags.allowWikiWrite, '允许模型写入团队 Wiki 文档（am_wiki_write）', 'Allow model to write team Wiki docs')}
        {toggleButton('assetReflection', flags.assetReflection, '资产效果反思模式（回答末尾输出【资产反思】）', 'Asset reflection mode (append reflection note)')}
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
