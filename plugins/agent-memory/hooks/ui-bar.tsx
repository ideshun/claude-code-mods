import type { ElementTable, RenderInputOf, RenderSurface } from 'claude-code'
import type {
  AgentMemoryActivity,
  AgentMemoryAgent,
  AgentMemoryBarPicker,
  AgentMemoryCatalogState,
  AgentMemoryHealth,
  AgentMemoryRuntimeToggles,
  AgentMemorySelection,
  AgentMemoryTeam,
  AgentMemoryUiState,
} from '../types'
import { effectiveFlags, isConfigured } from './config'
import type { AgentMemoryConfig } from './config'
import { msg, truncate } from './i18n'

export const NONE_AGENT_VALUE = '__none__'
export const DROPDOWN_PAGE_SIZE = 5

export type BarActions = {
  togglePicker: (picker: Exclude<AgentMemoryBarPicker, 'none'>) => Promise<void>
  closePicker: () => Promise<void>
  setBarSearch: (query: string) => Promise<void>
  scrollList: (delta: number, maxOffset: number) => Promise<void>
  selectTeam: (teamId: string) => Promise<void>
  selectAgent: (teamId: string, agentId: string) => Promise<void>
  useServerDefaultNow: () => Promise<void>
  clearSelection: () => Promise<void>
  refresh: () => Promise<void>
  openPane: (tab: 'experts' | 'memory' | 'diagnostics') => Promise<void>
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
): MatchedAgentItem[] {
  const needle = query.trim()
  const teamNameById = new Map(catalog.teams.map(team => [team.teamId, team.name]))
  const currentTeamName = teamNameById.get(activeTeamId) ?? ''
  const currentOwned = (activeTeamId ? (catalog.agentsByTeam[activeTeamId] ?? []) : []).filter(agent => agent.owned)

  const currentMatches: MatchedAgentItem[] = []
  for (const agent of currentOwned) {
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
      if (!agent.owned) continue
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
  const rawOffset = typeof ui.barScrollOffset === 'number' ? ui.barScrollOffset : 0
  const activeTeamId = ui.activeTeamId || catalog.selection?.teamId || catalog.teams[0]?.teamId || ''
  const activeTeam = catalog.teams.find(team => team.teamId === activeTeamId)
  const rawAgents = activeTeamId ? (catalog.agentsByTeam[activeTeamId] ?? []) : []
  const ownedAgents = rawAgents.filter(agent => agent.owned)
  const serverDefault = catalog.serverDefault
  const compact = e.props.bodyColumns < 72
  const descMax = Math.max(14, Math.min(34, e.props.bodyColumns - 48))

  const teamTriggerText = activeTeam
    ? truncate(activeTeam.name, compact ? 12 : 20)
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
    ? truncate(catalog.selection.agentName, compact ? 12 : 20)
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
  const filteredAgents = picker === 'agent' ? filterAgents(catalog, activeTeamId, barSearch) : []

  const teamMaxOffset = Math.max(0, filteredTeams.length - DROPDOWN_PAGE_SIZE)
  const teamOffset = Math.max(0, Math.min(rawOffset, teamMaxOffset))
  const visibleTeams = filteredTeams.slice(teamOffset, teamOffset + DROPDOWN_PAGE_SIZE)

  const agentMaxOffset = Math.max(0, filteredAgents.length - DROPDOWN_PAGE_SIZE)
  const agentOffset = Math.max(0, Math.min(rawOffset, agentMaxOffset))
  const visibleAgents = filteredAgents.slice(agentOffset, agentOffset + DROPDOWN_PAGE_SIZE)

  return (
    <Box flexDirection="column">
      {/* Pinned Top Bar (never scrolls away while browsing dropdown list) */}
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm">
        <Box flexDirection="row" alignItems="center" gap="xs" flexShrink={1}>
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
          {!compact && <Text dimColor size="caption">·</Text>}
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
          {!compact && <Text dimColor size="caption">·</Text>}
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

      {/* Team Picker: pinned search bar + independently scrollable list window */}
      {picker === 'team' && (
        <Box marginTop="xs" flexDirection="column" gap="xs">
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm" paddingX="xs">
            <Box flexDirection="row" alignItems="center" gap="xs" flexGrow={1}>
              <Input
                key="am:bar-search"
                autoFocus
                placeholder={msg(locale, '搜索团队…', 'Search teams…')}
                value={barSearch}
                submitLabel="↵"
                onInput={value => void actions.setBarSearch(value)}
                onSubmit={value => {
                  const top = filterTeams(catalog.teams, value)[0]
                  if (top) void actions.selectTeam(top.teamId)
                }}
              />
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
            </Box>
            <Button
              key="am:bar-picker-close"
              plain
              dimColor
              onPress={() => actions.closePicker()}
            >
              <Text size="caption">{msg(locale, '收起 ✕', 'Close ✕')}</Text>
            </Button>
          </Box>

          <Box
            borderStyle="round"
            borderColor="promptBorder"
            borderDimColor
            paddingX="sm"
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
                    <Button
                      key={`am:bar-team:${team.teamId}`}
                      plain
                      onPress={() => actions.selectTeam(team.teamId)}
                    >
                      <Text size="footnote" weight={active ? 'semibold' : 'regular'}>
                        {truncate(team.name, 40)}
                      </Text>
                    </Button>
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
          </Box>

          {filteredTeams.length > DROPDOWN_PAGE_SIZE && (
            <Box flexDirection="row" justifyContent="space-between" alignItems="center" paddingX="xs">
              <Text dimColor size="caption">
                {msg(
                  locale,
                  `第 ${teamOffset + 1}–${teamOffset + visibleTeams.length} 项 / 共 ${filteredTeams.length} 个团队（滚轮可翻页）`,
                  `${teamOffset + 1}–${teamOffset + visibleTeams.length} of ${filteredTeams.length} teams · scroll list`,
                )}
              </Text>
              <Box flexDirection="row" alignItems="center" gap="sm" flexShrink={0}>
                <Button
                  key="am:bar-scroll-up"
                  plain
                  dimColor={teamOffset <= 0}
                  onPress={() => actions.scrollList(-1, teamMaxOffset)}
                >
                  <Text size="caption">▲</Text>
                </Button>
                <Button
                  key="am:bar-scroll-down"
                  plain
                  dimColor={teamOffset >= teamMaxOffset}
                  onPress={() => actions.scrollList(1, teamMaxOffset)}
                >
                  <Text size="caption">▼</Text>
                </Button>
              </Box>
            </Box>
          )}
        </Box>
      )}

      {/* Expert Picker: pinned search bar + independently scrollable list window */}
      {picker === 'agent' && (
        <Box marginTop="xs" flexDirection="column" gap="xs">
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm" paddingX="xs">
            <Box flexDirection="row" alignItems="center" gap="xs" flexGrow={1}>
              <Input
                key="am:bar-search"
                autoFocus
                placeholder={msg(locale, '搜索专家…', 'Search experts…')}
                value={barSearch}
                submitLabel="↵"
                onInput={value => void actions.setBarSearch(value)}
                onSubmit={value => {
                  const top = filterAgents(catalog, activeTeamId, value)[0]
                  if (top) void actions.selectAgent(top.teamId, top.agent.agentId)
                }}
              />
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
            </Box>
            <Box flexDirection="row" alignItems="center" gap="sm" flexShrink={0}>
              {serverDefault && !activeIsServerDefault && (
                <Button
                  key="am:bar-use-default"
                  plain
                  onPress={() => actions.useServerDefaultNow()}
                >
                  <Text color="claude" size="caption">{msg(locale, '切回默认', 'Default')}</Text>
                </Button>
              )}
              {catalog.selection && (
                <Button
                  key="am:bar-clear-agent"
                  plain
                  dimColor
                  onPress={() => actions.clearSelection()}
                >
                  <Text size="caption">{msg(locale, '不使用', 'No expert')}</Text>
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
            paddingX="sm"
            paddingY="xs"
            flexDirection="column"
            gap="xs"
          >
            {visibleAgents.length === 0 ? (
              <Text dimColor size="caption">
                {ownedAgents.length === 0
                  ? (ui.loading
                    ? msg(locale, '正在加载专家列表…', 'Loading experts…')
                    : msg(locale, '该团队下暂无本人名下专家', 'No owned experts in this team'))
                  : msg(locale, '没有匹配的专家', 'No matching experts')}
              </Text>
            ) : (
              visibleAgents.map(item => {
                const { agent, teamId, teamName, crossTeam } = item
                const active = catalog.selection?.agentId === agent.agentId && catalog.selection?.teamId === teamId
                const isDef = serverDefault?.agentId === agent.agentId && serverDefault?.teamId === teamId
                const desc = agent.description ? truncate(agent.description, descMax) : ''
                return (
                  <Box
                    key={`am:row-agent:${teamId}:${agent.agentId}`}
                    flexDirection="row"
                    justifyContent="space-between"
                    alignItems="center"
                    gap="sm"
                  >
                    <Button
                      key={`am:bar-agent:${teamId}:${agent.agentId}`}
                      plain
                      onPress={() => actions.selectAgent(teamId, agent.agentId)}
                    >
                      {crossTeam && teamName !== '' && (
                        <Text color="claude" size="caption">{`${truncate(teamName, 10)} / `}</Text>
                      )}
                      <Text size="footnote" weight={active ? 'semibold' : 'medium'}>
                        {truncate(agent.name, 26)}
                      </Text>
                      {desc !== '' && (
                        <Text dimColor size="caption">{`  ${desc}`}</Text>
                      )}
                    </Button>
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
          </Box>

          {filteredAgents.length > DROPDOWN_PAGE_SIZE && (
            <Box flexDirection="row" justifyContent="space-between" alignItems="center" paddingX="xs">
              <Text dimColor size="caption">
                {msg(
                  locale,
                  `第 ${agentOffset + 1}–${agentOffset + visibleAgents.length} 项 / 共 ${filteredAgents.length} 个专家（滚轮可翻页）`,
                  `${agentOffset + 1}–${agentOffset + visibleAgents.length} of ${filteredAgents.length} experts · scroll list`,
                )}
              </Text>
              <Box flexDirection="row" alignItems="center" gap="sm" flexShrink={0}>
                <Button
                  key="am:bar-scroll-up"
                  plain
                  dimColor={agentOffset <= 0}
                  onPress={() => actions.scrollList(-1, agentMaxOffset)}
                >
                  <Text size="caption">▲</Text>
                </Button>
                <Button
                  key="am:bar-scroll-down"
                  plain
                  dimColor={agentOffset >= agentMaxOffset}
                  onPress={() => actions.scrollList(1, agentMaxOffset)}
                >
                  <Text size="caption">▼</Text>
                </Button>
              </Box>
            </Box>
          )}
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
