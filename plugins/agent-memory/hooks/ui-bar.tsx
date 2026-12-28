import type { ElementTable, RenderInputOf, RenderSurface } from 'claude-code'
import type {
  AgentMemoryActivity,
  AgentMemoryAgent,
  AgentMemoryBarPicker,
  AgentMemoryCatalogState,
  AgentMemoryHealth,
  AgentMemoryPaneTab,
  AgentMemoryRuntimeToggles,
  AgentMemorySelection,
  AgentMemoryTeam,
  AgentMemoryUiState,
} from '../types'
import { effectiveFlags, isConfigured } from './config'
import type { AgentMemoryConfig } from './config'
import { isUsableExpert } from './api'
import { msg, truncate, truncateVisual } from './i18n'

export const NONE_AGENT_VALUE = '__none__'
export const BAR_LIST_WINDOW = 4

export type BarActions = {
  togglePicker: (picker: Exclude<AgentMemoryBarPicker, 'none' | 'confirm'>) => Promise<void>
  closePicker: () => Promise<void>
  confirmAndSend: () => Promise<void>
  skipAndSend: () => Promise<void>
  setBarSearch: (query: string) => Promise<void>
  scrollList: (delta: number) => Promise<void>
  selectTeam: (teamId: string) => Promise<void>
  selectAgent: (teamId: string, agentId: string) => Promise<void>
  useServerDefaultNow: () => Promise<void>
  clearSelection: () => Promise<void>
  refresh: () => Promise<void>
  openPane: (tab: AgentMemoryPaneTab) => Promise<void>
}

export type BarRenderContext = {
  elements: ElementTable<'desktop'> | ElementTable<'terminal'>
  e: RenderInputOf<'AbovePrompt', 'desktop' | 'terminal'>
  config: AgentMemoryConfig
  ui: AgentMemoryUiState
  catalog: AgentMemoryCatalogState
  health: AgentMemoryHealth
  activity: AgentMemoryActivity
  toggles: AgentMemoryRuntimeToggles
  actions: BarActions
}

export type MatchedAgentItem = {
  teamId: string
  teamName: string
  agent: AgentMemoryAgent
  crossTeam: boolean
  score: number
}

export function matchRank(query: string, primary: string, extra = ''): number | null {
  const needle = query.trim().toLowerCase()
  if (needle === '') return 0
  const main = primary.toLowerCase()
  const haystack = `${main} ${extra.toLowerCase()}`
  const tokens = needle.split(/\s+/).filter(Boolean)
  if (!tokens.every(token => haystack.includes(token))) return null
  if (main === needle) return 0
  if (main.startsWith(needle)) return 1
  if (main.includes(needle)) return 2
  return 3
}

export function filterTeams(teams: readonly AgentMemoryTeam[], query: string): AgentMemoryTeam[] {
  const needle = query.trim()
  if (needle === '') return [...teams]
  const scored: Array<{ team: AgentMemoryTeam; rank: number; index: number }> = []
  for (let i = 0; i < teams.length; i++) {
    const team = teams[i]
    if (!team) continue
    const rank = matchRank(needle, team.name, team.teamId)
    if (rank !== null) scored.push({ team, rank, index: i })
  }
  scored.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index))
  return scored.map(item => item.team)
}

export function filterAgents(
  catalog: Pick<AgentMemoryCatalogState, 'teams' | 'agentsByTeam'>,
  activeTeamId: string,
  query: string,
  includeShared = false,
): MatchedAgentItem[] {
  const needle = query.trim()
  const teamNameById = new Map(catalog.teams.map(team => [team.teamId, team.name]))
  const currentTeamName = teamNameById.get(activeTeamId) ?? ''
  const currentUsable = (activeTeamId ? (catalog.agentsByTeam[activeTeamId] ?? []) : []).filter(agent => isUsableExpert(agent, includeShared))

  const currentMatches: MatchedAgentItem[] = []
  for (const agent of currentUsable) {
    const rank = matchRank(needle, agent.name, `${agent.description} ${agent.agentId} ${currentTeamName}`)
    if (rank !== null) {
      currentMatches.push({
        teamId: activeTeamId,
        teamName: currentTeamName,
        agent,
        crossTeam: false,
        score: rank,
      })
    }
  }
  if (needle !== '') {
    currentMatches.sort((a, b) => a.score - b.score)
  }

  if (needle === '') return currentMatches

  // When searching, also surface matches from any other teams already loaded in memory.
  const crossMatches: MatchedAgentItem[] = []
  for (const team of catalog.teams) {
    if (team.teamId === activeTeamId) continue
    const agents = catalog.agentsByTeam[team.teamId] ?? []
    for (const agent of agents) {
      if (!isUsableExpert(agent, includeShared)) continue
      const rank = matchRank(needle, agent.name, `${agent.description} ${agent.agentId} ${team.name}`)
      if (rank !== null) {
        crossMatches.push({
          teamId: team.teamId,
          teamName: team.name,
          agent,
          crossTeam: true,
          score: rank + 10,
        })
      }
    }
  }
  crossMatches.sort((a, b) => a.score - b.score)

  return [...currentMatches, ...crossMatches]
}

export function sessionModeLabel(selection: AgentMemorySelection | null, locale: 'zh' | 'en') {
  if (!selection) return null
  return msg(locale, `专家: ${selection.agentName}`, `Expert: ${selection.agentName}`)
}

export function renderAbovePromptBar({
  elements,
  e,
  config,
  ui,
  catalog,
  health,
  toggles,
  actions,
}: BarRenderContext) {
  const { Box, Text, Button, Input } = elements
  const locale = ui.locale
  const flags = effectiveFlags(config, toggles)

  if (!isConfigured(config)) {
    return (
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm">
        <Box flexDirection="row" alignItems="center" gap="xs">
          <Text color="warning" size="caption">●</Text>
          <Text dimColor size="footnote">
            {msg(
              locale,
              'Agent Memory 未配置 · 请在插件设置填写 Hub URL 与 User Key',
              'Agent Memory not configured · set Hub URL & User Key in plugin settings',
            )}
          </Text>
        </Box>
        <Button
          key="am:open-setup"
          plain
          onPress={() => actions.openPane('diagnostics')}
        >
          <Text color="claude" size="caption" weight="medium">{msg(locale, '配置指引', 'Setup')}</Text>
        </Button>
      </Box>
    )
  }

  const picker = ui.barPicker ?? 'none'
  const barSearch = ui.barSearch ?? ''
  const activeTeamId = ui.activeTeamId || catalog.selection?.teamId || catalog.teams[0]?.teamId || ''
  const activeTeam = catalog.teams.find(team => team.teamId === activeTeamId)
  const rawAgents = activeTeamId ? (catalog.agentsByTeam[activeTeamId] ?? []) : []
  const ownedAgents = rawAgents.filter(agent => isUsableExpert(agent, config.loadTeamSharedExperts))
  const serverDefault = catalog.serverDefault
  const compact = e.props.bodyColumns < 72
  // Proportional desktop fonts fit more chars than monospace bodyColumns; let rows use the full width.
  const rowCharBudget = Math.max(56, Math.round(e.props.bodyColumns * 1.1))

  const teamTriggerText = activeTeam
    ? truncateVisual(activeTeam.name, compact ? 12 : 22)
    : ui.loading
      ? msg(locale, '加载中…', 'Loading…')
      : msg(locale, '暂无团队', 'No teams')

  const activeIsServerDefault = Boolean(
    serverDefault &&
    catalog.selection &&
    catalog.selection.teamId === serverDefault.teamId &&
    catalog.selection.agentId === serverDefault.agentId,
  )

  // Never show def/default on the top Expert trigger button; show current/default right-aligned in dropdown rows.
  const agentTriggerText = catalog.selection
    ? truncateVisual(catalog.selection.agentName, compact ? 12 : 28)
    : msg(locale, '不使用专家', 'No expert')

  const dotColor = ui.error !== ''
    ? 'error'
    : ui.loading
      ? 'subtle'
      : catalog.selection
        ? (flags.injectMemory ? 'success' : 'warning')
        : health.state === 'bad'
          ? 'error'
          : 'inactive'

  const alertText = ui.error || ui.proxyWarning

  const filteredTeams = picker === 'team' ? filterTeams(catalog.teams, barSearch) : []
  const filteredAgents = picker === 'agent' ? filterAgents(catalog, activeTeamId, barSearch, config.loadTeamSharedExperts) : []
  const rawOffset = Math.max(0, Math.floor(ui.barScrollOffset ?? 0))
  const teamMaxOffset = Math.max(0, filteredTeams.length - BAR_LIST_WINDOW)
  const teamOffset = Math.min(rawOffset, teamMaxOffset)
  const visibleTeams = filteredTeams.slice(teamOffset, teamOffset + BAR_LIST_WINDOW)
  const agentMaxOffset = Math.max(0, filteredAgents.length - BAR_LIST_WINDOW)
  const agentOffset = Math.min(rawOffset, agentMaxOffset)
  const visibleAgents = filteredAgents.slice(agentOffset, agentOffset + BAR_LIST_WINDOW)

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="md" paddingX="xs">
        <Box flexDirection="row" alignItems="center" gap="sm" flexShrink={1}>
          <Text color={dotColor} size="caption">●</Text>
          {picker === 'team' ? (
            <Button
              key="am:team"
              variant="primary"
              onPress={() => actions.togglePicker('team')}
            >
              <Text size="footnote" weight="medium">
                {`${compact ? '' : `${msg(locale, '团队', 'Team')} `}${teamTriggerText} ▴`}
              </Text>
            </Button>
          ) : (
            <Button
              key="am:team"
              variant="secondary"
              onPress={() => actions.togglePicker('team')}
            >
              {!compact && <Text dimColor size="caption">{msg(locale, '团队 ', 'Team ')}</Text>}
              <Text size="footnote" weight="medium">{teamTriggerText}</Text>
              <Text dimColor size="caption"> ▾</Text>
            </Button>
          )}
          <Text dimColor size="caption">/</Text>
          {picker === 'agent' ? (
            <Button
              key="am:agent"
              variant="primary"
              onPress={() => actions.togglePicker('agent')}
            >
              <Text size="footnote" weight="medium">
                {`${compact ? '' : `${msg(locale, '专家', 'Expert')} `}${agentTriggerText} ▴`}
              </Text>
            </Button>
          ) : (
            <Button
              key="am:agent"
              variant="secondary"
              onPress={() => actions.togglePicker('agent')}
            >
              {!compact && <Text dimColor size="caption">{msg(locale, '专家 ', 'Expert ')}</Text>}
              <Text size="footnote" weight={catalog.selection ? 'medium' : 'regular'} dimColor={!catalog.selection}>
                {agentTriggerText}
              </Text>
              <Text dimColor size="caption"> ▾</Text>
            </Button>
          )}
        </Box>

        <Box flexDirection="row" alignItems="center" gap="xs" flexShrink={0}>
          {!compact && (
            <Button
              key="am:open-memory"
              plain
              dimColor
              onPress={() => actions.openPane('memory')}
            >
              <Text size="caption">{msg(locale, '记忆', 'Memory')}</Text>
            </Button>
          )}
          {!compact && (
            <Button
              key="am:open-assets"
              plain
              dimColor
              onPress={() => actions.openPane('assets')}
            >
              <Text size="caption">{msg(locale, '资产', 'Assets')}</Text>
            </Button>
          )}
          {!compact && (
            <Button
              key="am:refresh"
              plain
              dimColor
              onPress={() => actions.refresh()}
            >
              <Text size="caption">{ui.loading ? msg(locale, '同步中', 'Syncing') : msg(locale, '刷新', 'Refresh')}</Text>
            </Button>
          )}
          <Button
            key="am:open-pane"
            plain
            dimColor
            onPress={() => actions.openPane(compact ? 'experts' : 'diagnostics')}
          >
            <Text size="caption">{msg(locale, '面板', 'Panel')}</Text>
          </Button>
        </Box>
      </Box>

      {/* First-turn confirmation card: opt-in to attach recommended expert, switch expert, or skip for plain chat */}
      {picker === 'confirm' && (
        <Box
          marginTop="sm"
          borderStyle="round"
          borderColor="promptBorder"
          borderDimColor
          paddingX="md"
          paddingY="sm"
          flexDirection="column"
          gap="sm"
        >
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="md">
            <Box flexDirection="row" alignItems="center" gap="sm" flexShrink={1}>
              <Text color="claude" size="caption">●</Text>
              <Text size="footnote" weight="semibold">
                {msg(locale, '首次会话：是否关联 Agent Memory 团队资产？', 'First turn: connect Agent Memory team assets?')}
              </Text>
            </Box>
            <Button
              key="am:confirm-cancel"
              plain
              dimColor
              onPress={() => actions.closePicker()}
            >
              <Text size="caption">{msg(locale, '取消 ✕', 'Cancel ✕')}</Text>
            </Button>
          </Box>

          {ui.pendingPrompt.trim() !== '' && !ui.pendingPromptAutoSend && (
            <Text dimColor size="caption" wrap="truncate">
              {msg(
                locale,
                '当前消息含图片/文件附件，选择后请按回车发送',
                'Message has image/file attachment — press Enter after choosing',
              )}
            </Text>
          )}

          <Box flexDirection="row" flexWrap="wrap" alignItems="center" gap="sm" paddingTop="xs">
            {catalog.selection && (
              <Button
                key="am:confirm-attach"
                variant="primary"
                onPress={() => actions.confirmAndSend()}
              >
                <Text size="footnote" weight="medium">
                  {msg(
                    locale,
                    `关联「${truncate(catalog.selection.agentName, compact ? 14 : 30)}」（推荐）`,
                    `Connect "${truncate(catalog.selection.agentName, compact ? 14 : 30)}" (Recommended)`,
                  )}
                </Text>
              </Button>
            )}
            <Button
              key="am:confirm-switch"
              variant="secondary"
              onPress={() => actions.togglePicker('agent')}
            >
              <Text size="footnote" weight="medium">
                {msg(locale, '切换团队 / 专家', 'Switch Team / Expert')}
              </Text>
            </Button>
            <Button
              key="am:confirm-skip"
              variant="secondary"
              onPress={() => actions.skipAndSend()}
            >
              <Text size="footnote">
                {msg(locale, '不关联（普通会话）', 'Skip (Plain Session)')}
              </Text>
            </Button>
          </Box>
        </Box>
      )}

      {/* Team Picker: pinned search input + non-overflowing windowed list */}
      {picker === 'team' && (
        <Box marginTop="sm" flexDirection="column" gap="xs">
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="md" paddingX="xs">
            <Box flexDirection="column" flexGrow={1} alignItems="stretch" minWidth="55%">
              <Input
                key="am:bar-search"
                autoFocus
                placeholder={msg(locale, '输入团队名称或 ID 搜索，回车选首项…', 'Search teams by name or ID…')}
                value={barSearch}
                submitLabel="↵"
                onInput={value => void actions.setBarSearch(value)}
                onSubmit={value => {
                  const top = filterTeams(catalog.teams, value)[0]
                  if (top) void actions.selectTeam(top.teamId)
                }}
              />
            </Box>
            <Box flexDirection="row" alignItems="center" gap="sm" flexShrink={0}>
              {barSearch !== '' && (
                <Button
                  key="am:bar-search-clear"
                  plain
                  dimColor
                  onPress={() => actions.setBarSearch('')}
                >
                  <Text size="caption">{msg(locale, '清空', 'Clear')}</Text>
                </Button>
              )}
              <Button
                key="am:bar-picker-close"
                plain
                dimColor
                onPress={() => actions.closePicker()}
              >
                <Text size="caption">{msg(locale, '收起 ✕', 'Close ✕')}</Text>
              </Button>
            </Box>
          </Box>

          <Box
            borderStyle="round"
            borderColor="promptBorder"
            borderDimColor
            paddingX="md"
            paddingY="xs"
            flexDirection="column"
            gap="xs"
          >
            {visibleTeams.length === 0 ? (
              <Text dimColor size="caption">
                {catalog.teams.length === 0
                  ? (ui.loading ? msg(locale, '正在加载团队…', 'Loading teams…') : msg(locale, '暂无可见团队', 'No visible teams'))
                  : msg(locale, '没有匹配的团队', 'No matching teams')}
              </Text>
            ) : (
              visibleTeams.map(team => {
                const active = team.teamId === activeTeamId
                const isDef = serverDefault?.teamId === team.teamId
                return (
                  <Box
                    key={`am:row-team:${team.teamId}`}
                    flexDirection="row"
                    justifyContent="space-between"
                    alignItems="center"
                    gap="sm"
                  >
                    <Box flexGrow={1} flexShrink={1} minWidth={0}>
                      <Button
                        key={`am:bar-team:${team.teamId}`}
                        plain
                        onPress={() => actions.selectTeam(team.teamId)}
                      >
                        <Text size="footnote" weight={active ? 'semibold' : 'regular'} wrap="truncate">
                          {truncate(team.name, Math.max(36, rowCharBudget - (active || isDef ? 16 : 4)))}
                        </Text>
                      </Button>
                    </Box>
                    {(active || isDef) && (
                      <Box flexDirection="row" alignItems="center" gap="xs" flexShrink={0}>
                        {active && <Text color="success" size="caption" weight="medium">{msg(locale, '当前', 'current')}</Text>}
                        {active && isDef && <Text dimColor size="caption">·</Text>}
                        {isDef && <Text color="claude" size="caption">{msg(locale, '默认', 'default')}</Text>}
                      </Box>
                    )}
                  </Box>
                )
              })
            )}
            {filteredTeams.length > BAR_LIST_WINDOW && (
              <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm" paddingTop="xs">
                <Text dimColor size="caption">
                  {msg(
                    locale,
                    `第 ${teamOffset + 1}–${Math.min(filteredTeams.length, teamOffset + visibleTeams.length)} / 共 ${filteredTeams.length} 个团队`,
                    `${teamOffset + 1}–${Math.min(filteredTeams.length, teamOffset + visibleTeams.length)} of ${filteredTeams.length} teams`,
                  )}
                </Text>
                <Box flexDirection="row" alignItems="center" gap="sm">
                  {teamOffset > 0 && (
                    <Button
                      key="am:bar-scroll-up"
                      plain
                      dimColor
                      onPress={() => actions.scrollList(-BAR_LIST_WINDOW)}
                    >
                      <Text size="caption">{msg(locale, '‹ 上一页', '‹ Prev')}</Text>
                    </Button>
                  )}
                  {teamOffset < teamMaxOffset && (
                    <Button
                      key="am:bar-scroll-down"
                      plain
                      dimColor
                      onPress={() => actions.scrollList(BAR_LIST_WINDOW)}
                    >
                      <Text size="caption">{msg(locale, '下一页 ›', 'Next ›')}</Text>
                    </Button>
                  )}
                </Box>
              </Box>
            )}
          </Box>
        </Box>
      )}

      {/* Expert Picker: pinned search input + non-overflowing windowed list */}
      {picker === 'agent' && (
        <Box marginTop="sm" flexDirection="column" gap="xs">
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="md" paddingX="xs">
            <Box flexDirection="column" flexGrow={1} alignItems="stretch" minWidth="55%">
              <Input
                key="am:bar-search"
                autoFocus
                placeholder={msg(locale, '输入专家名称、简介或 ID 搜索…', 'Search experts by name, desc, ID…')}
                value={barSearch}
                submitLabel="↵"
                onInput={value => void actions.setBarSearch(value)}
                onSubmit={value => {
                  const top = filterAgents(catalog, activeTeamId, value, config.loadTeamSharedExperts)[0]
                  if (top) void actions.selectAgent(top.teamId, top.agent.agentId)
                }}
              />
            </Box>
            <Box flexDirection="row" alignItems="center" gap="sm" flexShrink={0}>
              {barSearch !== '' && (
                <Button
                  key="am:bar-search-clear"
                  plain
                  dimColor
                  onPress={() => actions.setBarSearch('')}
                >
                  <Text size="caption">{msg(locale, '清空', 'Clear')}</Text>
                </Button>
              )}
              {serverDefault && !activeIsServerDefault && (
                <Button
                  key="am:bar-use-default"
                  plain
                  onPress={() => actions.useServerDefaultNow()}
                >
                  <Text color="claude" size="caption">{msg(locale, '切回默认', 'Default')}</Text>
                </Button>
              )}
              {catalog.selection && !ui.firstTurnAsking && (
                <Button
                  key="am:bar-clear-agent"
                  plain
                  dimColor
                  onPress={() => actions.clearSelection()}
                >
                  <Text size="caption">{msg(locale, '不使用专家', 'No expert')}</Text>
                </Button>
              )}
              <Button
                key="am:bar-picker-close"
                plain
                dimColor
                onPress={() => actions.closePicker()}
              >
                <Text size="caption">{msg(locale, '收起 ✕', 'Close ✕')}</Text>
              </Button>
            </Box>
          </Box>

          <Box
            borderStyle="round"
            borderColor="promptBorder"
            borderDimColor
            paddingX="md"
            paddingY="xs"
            flexDirection="column"
            gap="xs"
          >
            {visibleAgents.length === 0 ? (
              <Text dimColor size="caption">
                {ownedAgents.length === 0
                  ? (ui.loading
                    ? msg(locale, '正在加载专家列表…', 'Loading experts…')
                    : msg(locale, '该团队下暂无可用专家', 'No usable experts in this team'))
                  : msg(locale, '没有匹配的专家', 'No matching experts')}
              </Text>
            ) : (
              visibleAgents.map(item => {
                const { agent, teamId, teamName, crossTeam } = item
                const active = catalog.selection?.agentId === agent.agentId && catalog.selection?.teamId === teamId
                const isDef = serverDefault?.agentId === agent.agentId && serverDefault?.teamId === teamId
                const teamPrefix = crossTeam && teamName !== '' ? `${truncate(teamName, 14)} / ` : ''
                const badgeReserve = (active && isDef) ? 18 : (active || isDef) ? 10 : (!agent.owned ? 8 : 2)
                const nameText = truncate(agent.name, Math.max(40, rowCharBudget - badgeReserve - teamPrefix.length))
                const descBudget = Math.max(0, rowCharBudget - badgeReserve - teamPrefix.length - nameText.length - 2)
                const desc = agent.description && descBudget >= 8 ? truncate(agent.description, descBudget) : ''
                return (
                  <Box
                    key={`am:row-agent:${teamId}:${agent.agentId}`}
                    flexDirection="row"
                    justifyContent="space-between"
                    alignItems="center"
                    gap="sm"
                  >
                    <Box flexGrow={1} flexShrink={1} minWidth={0}>
                      <Button
                        key={`am:bar-agent:${teamId}:${agent.agentId}`}
                        plain
                        onPress={() => actions.selectAgent(teamId, agent.agentId)}
                      >
                        {teamPrefix !== '' && (
                          <Text color="claude" size="caption">{teamPrefix}</Text>
                        )}
                        <Text size="footnote" weight={active ? 'semibold' : 'medium'} wrap="truncate">
                          {nameText}
                        </Text>
                        {!agent.owned && (
                          <Text color="claude" size="caption">{msg(locale, ' 共享', ' shared')}</Text>
                        )}
                        {desc !== '' && (
                          <Text dimColor size="caption" wrap="truncate">{`  ${desc}`}</Text>
                        )}
                      </Button>
                    </Box>
                    {(active || isDef) && (
                      <Box flexDirection="row" alignItems="center" gap="xs" flexShrink={0}>
                        {active && <Text color="success" size="caption" weight="medium">{msg(locale, '当前', 'current')}</Text>}
                        {active && isDef && <Text dimColor size="caption">·</Text>}
                        {isDef && <Text color="claude" size="caption">{msg(locale, '默认', 'default')}</Text>}
                      </Box>
                    )}
                  </Box>
                )
              })
            )}
            {filteredAgents.length > BAR_LIST_WINDOW && (
              <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm" paddingTop="xs">
                <Text dimColor size="caption">
                  {msg(
                    locale,
                    `第 ${agentOffset + 1}–${Math.min(filteredAgents.length, agentOffset + visibleAgents.length)} / 共 ${filteredAgents.length} 个专家`,
                    `${agentOffset + 1}–${Math.min(filteredAgents.length, agentOffset + visibleAgents.length)} of ${filteredAgents.length} experts`,
                  )}
                </Text>
                <Box flexDirection="row" alignItems="center" gap="sm">
                  {agentOffset > 0 && (
                    <Button
                      key="am:bar-scroll-up"
                      plain
                      dimColor
                      onPress={() => actions.scrollList(-BAR_LIST_WINDOW)}
                    >
                      <Text size="caption">{msg(locale, '‹ 上一页', '‹ Prev')}</Text>
                    </Button>
                  )}
                  {agentOffset < agentMaxOffset && (
                    <Button
                      key="am:bar-scroll-down"
                      plain
                      dimColor
                      onPress={() => actions.scrollList(BAR_LIST_WINDOW)}
                    >
                      <Text size="caption">{msg(locale, '下一页 ›', 'Next ›')}</Text>
                    </Button>
                  )}
                </Box>
              </Box>
            )}
          </Box>
        </Box>
      )}

      {alertText !== '' && (
        <Box marginTop="xs" flexDirection="row" alignItems="center" gap="xs">
          <Text color={ui.error ? 'error' : 'warning'} size="caption">
            {ui.error ? '✕' : '⚠'}
          </Text>
          <Text color={ui.error ? 'error' : 'warning'} size="caption" wrap="truncate">
            {truncate(alertText, Math.max(24, e.props.bodyColumns - 6))}
          </Text>
        </Box>
      )}
    </Box>
  )
}

export function supportsAbovePrompt(surface: RenderSurface): surface is 'desktop' | 'terminal' {
  return surface === 'desktop' || surface === 'terminal'
}
