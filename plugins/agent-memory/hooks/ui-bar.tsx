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
const MAX_DROPDOWN_ITEMS = 10

export type BarActions = {
  togglePicker: (picker: Exclude<AgentMemoryBarPicker, 'none'>) => Promise<void>
  closePicker: () => Promise<void>
  setBarSearch: (query: string) => Promise<void>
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

function filterTeams(teams: readonly AgentMemoryTeam[], query: string): AgentMemoryTeam[] {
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

function filterAgents(
  catalog: AgentMemoryCatalogState,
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
              'Agent Memory 未配置 · 请在插件设置填写 Hub 地址与 User Key',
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
  const ownedAgents = rawAgents.filter(agent => agent.owned)
  const serverDefault = catalog.serverDefault
  const compact = e.props.bodyColumns < 72
  const maxWidth = Math.max(36, e.props.bodyColumns - 6)

  const teamTriggerText = activeTeam
    ? truncate(activeTeam.name, compact ? 14 : 22)
    : ui.loading
      ? msg(locale, '加载中…', 'Loading…')
      : msg(locale, '暂无团队', 'No teams')

  const selectionInActiveTeam = Boolean(catalog.selection && catalog.selection.teamId === activeTeamId)
  const activeIsServerDefault = Boolean(
    serverDefault &&
    catalog.selection &&
    catalog.selection.teamId === serverDefault.teamId &&
    catalog.selection.agentId === serverDefault.agentId,
  )

  const agentTriggerText = catalog.selection
    ? selectionInActiveTeam
      ? truncate(catalog.selection.agentName, compact ? 14 : 20)
      : msg(
        locale,
        `当前: ${truncate(catalog.selection.agentName, compact ? 10 : 16)}`,
        `Active: ${truncate(catalog.selection.agentName, compact ? 10 : 16)}`,
      )
    : msg(locale, '不使用专家', 'No expert')

  const dotColor = ui.error || health.state === 'bad'
    ? 'error'
    : ui.loading
      ? 'subtle'
      : catalog.selection
        ? (flags.injectMemory ? 'success' : 'warning')
        : 'inactive'

  const alertText = ui.error || ui.proxyWarning

  const filteredTeams = picker === 'team' ? filterTeams(catalog.teams, barSearch) : []
  const filteredAgents = picker === 'agent' ? filterAgents(catalog, activeTeamId, barSearch) : []

  const visibleTeams = filteredTeams.slice(0, MAX_DROPDOWN_ITEMS)
  const visibleAgents = filteredAgents.slice(0, MAX_DROPDOWN_ITEMS)
  const hiddenTeamCount = Math.max(0, filteredTeams.length - visibleTeams.length)
  const hiddenAgentCount = Math.max(0, filteredAgents.length - visibleAgents.length)

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm" flexWrap="wrap">
        <Box flexDirection="row" alignItems="center" gap="xs" flexWrap="wrap">
          <Text color={dotColor} size="caption">●</Text>
          {picker === 'team' ? (
            <Button
              key="am:team"
              variant="primary"
              onPress={() => actions.togglePicker('team')}
            >
              <Text size="footnote" weight="medium">
                {`${compact ? '' : `${msg(locale, '团队', 'Team')} · `}${teamTriggerText} ▴`}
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
                {`${compact ? '' : `${msg(locale, '专家', 'Expert')} · `}${agentTriggerText} ▴`}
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
              {selectionInActiveTeam && activeIsServerDefault && (
                <Text color="claude" size="caption">{msg(locale, ' · 默认', ' · def')}</Text>
              )}
              <Text dimColor size="caption"> ▾</Text>
            </Button>
          )}
        </Box>

        <Box flexDirection="row" alignItems="center" gap="xs">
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
              <Text size="caption">{ui.loading ? msg(locale, '同步中…', 'Syncing…') : msg(locale, '刷新', 'Refresh')}</Text>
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

      {picker === 'team' && (
        <Box
          marginTop="xs"
          borderStyle="round"
          borderColor="promptBorder"
          borderDimColor
          paddingX="sm"
          paddingY="xs"
          flexDirection="column"
          gap="xs"
        >
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm" flexWrap="wrap">
            <Text dimColor size="caption" weight="medium">
              {msg(
                locale,
                `选择团队 (${filteredTeams.length}/${catalog.teams.length})`,
                `Select team (${filteredTeams.length}/${catalog.teams.length})`,
              )}
            </Text>
            <Box flexDirection="row" alignItems="center" gap="sm">
              {barSearch !== '' && (
                <Button
                  key="am:bar-search-clear"
                  plain
                  dimColor
                  onPress={() => actions.setBarSearch('')}
                >
                  <Text size="caption">{msg(locale, '清空搜索', 'Clear')}</Text>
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

          <Input
            key="am:bar-search"
            autoFocus
            placeholder={msg(locale, '输入团队名称或 ID 搜索，回车选中首项…', 'Filter teams by name or ID, Enter to pick…')}
            value={barSearch}
            submitLabel={msg(locale, '选中', 'pick')}
            onInput={value => void actions.setBarSearch(value)}
            onSubmit={value => {
              const top = filterTeams(catalog.teams, value)[0]
              if (top) void actions.selectTeam(top.teamId)
            }}
          />

          {visibleTeams.length === 0 ? (
            <Text dimColor size="caption">
              {catalog.teams.length === 0
                ? (ui.loading ? msg(locale, '正在加载团队…', 'Loading teams…') : msg(locale, '暂无可见团队', 'No visible teams'))
                : msg(locale, '没有匹配的团队，请换个关键词', 'No matching teams')}
            </Text>
          ) : (
            <Box flexDirection="column">
              {visibleTeams.map(team => {
                const active = team.teamId === activeTeamId
                const isDef = serverDefault?.teamId === team.teamId
                return (
                  <Button
                    key={`am:bar-team:${team.teamId}`}
                    plain
                    onPress={() => actions.selectTeam(team.teamId)}
                  >
                    <Text color={active ? 'success' : 'subtle'} size="caption">{active ? '● ' : '○ '}</Text>
                    <Text size="footnote" weight={active ? 'semibold' : 'regular'}>
                      {truncate(team.name, Math.max(22, maxWidth - 14))}
                    </Text>
                    {isDef && (
                      <Text color="claude" size="caption">{msg(locale, ' · 默认', ' · default')}</Text>
                    )}
                  </Button>
                )
              })}
              {hiddenTeamCount > 0 && (
                <Text dimColor size="caption">
                  {msg(
                    locale,
                    `还有 ${hiddenTeamCount} 个团队未展示，输入关键词可快速过滤`,
                    `${hiddenTeamCount} more teams — type to narrow results`,
                  )}
                </Text>
              )}
            </Box>
          )}
        </Box>
      )}

      {picker === 'agent' && (
        <Box
          marginTop="xs"
          borderStyle="round"
          borderColor="promptBorder"
          borderDimColor
          paddingX="sm"
          paddingY="xs"
          flexDirection="column"
          gap="xs"
        >
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap="sm" flexWrap="wrap">
            <Text dimColor size="caption" weight="medium">
              {msg(
                locale,
                `${activeTeam ? `${truncate(activeTeam.name, 20)} · ` : ''}选择专家 (${filteredAgents.length})`,
                `${activeTeam ? `${truncate(activeTeam.name, 20)} · ` : ''}Select expert (${filteredAgents.length})`,
              )}
            </Text>
            <Box flexDirection="row" alignItems="center" gap="sm">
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
                  <Text color="claude" size="caption" weight="medium">{msg(locale, '切回默认', 'Use default')}</Text>
                </Button>
              )}
              {catalog.selection && (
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

          <Input
            key="am:bar-search"
            autoFocus
            placeholder={msg(locale, '输入名称 / 简介 / ID 搜索（支持多词），回车选中首项…', 'Search by name / desc / ID, Enter to pick…')}
            value={barSearch}
            submitLabel={msg(locale, '选中', 'pick')}
            onInput={value => void actions.setBarSearch(value)}
            onSubmit={value => {
              const top = filterAgents(catalog, activeTeamId, value)[0]
              if (top) void actions.selectAgent(top.teamId, top.agent.agentId)
            }}
          />

          {visibleAgents.length === 0 ? (
            <Text dimColor size="caption">
              {ownedAgents.length === 0
                ? (ui.loading
                  ? msg(locale, '正在加载专家列表…', 'Loading experts…')
                  : msg(locale, '该团队下暂无本人名下专家', 'No owned experts in this team'))
                : msg(locale, '没有匹配的专家，请尝试其他关键词', 'No matching experts')}
            </Text>
          ) : (
            <Box flexDirection="column">
              {visibleAgents.map(item => {
                const { agent, teamId, teamName, crossTeam } = item
                const active = catalog.selection?.agentId === agent.agentId && catalog.selection?.teamId === teamId
                const isDef = serverDefault?.agentId === agent.agentId && serverDefault?.teamId === teamId
                const descBudget = Math.max(16, maxWidth - 28)
                const desc = agent.description ? truncate(agent.description, descBudget) : ''
                return (
                  <Button
                    key={`am:bar-agent:${teamId}:${agent.agentId}`}
                    plain
                    onPress={() => actions.selectAgent(teamId, agent.agentId)}
                  >
                    <Text color={active ? 'success' : 'subtle'} size="caption">{active ? '● ' : '○ '}</Text>
                    {crossTeam && teamName !== '' && (
                      <Text color="claude" size="caption">{`${truncate(teamName, 12)} / `}</Text>
                    )}
                    <Text size="footnote" weight={active ? 'semibold' : 'medium'}>{agent.name}</Text>
                    {isDef && (
                      <Text color="claude" size="caption">{msg(locale, ' · 默认', ' · default')}</Text>
                    )}
                    {desc !== '' && (
                      <Text dimColor size="caption">{`  ${desc}`}</Text>
                    )}
                  </Button>
                )
              })}
              {hiddenAgentCount > 0 && (
                <Text dimColor size="caption">
                  {msg(
                    locale,
                    `共匹配 ${filteredAgents.length} 个专家（当前展示前 ${visibleAgents.length} 个），输入关键词可继续过滤`,
                    `Showing ${visibleAgents.length} of ${filteredAgents.length} matches — type more to narrow`,
                  )}
                </Text>
              )}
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
