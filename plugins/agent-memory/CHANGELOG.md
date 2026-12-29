# Changelog

All notable changes to the **agent-memory** Claude Code plugin are documented in this file.

## [1.0.7] - 2026-12-29

### Security
- **Forged host control tags are neutralized**: `<system-reminder>`, `<function_calls>`, and similar host-reserved tags inside Hub memories, team / expert names, `am_memory_search` output, and `am_knowledge_call` output can no longer pose as system instructions.
- **Borrowed memory is never treated as the expert's own**: when the Hub returns only borrowed blocks, own reads, `am_memory_update`, and `am_memory_delete` now fail instead of targeting another expert's block. Borrowed memories stay readable.

### Fixed
- **Unified `respectBindings` across skill tools & raised `SKILL_INDEX_LIMIT`**: `am_skill_search`, `am_skill_read`, and `am_skill_files_read` now consistently enforce `respectBindings`, preferring structured `getAgentBindings().skills` (falling back to `/v3/skill/listing` only when the bindings endpoint is unavailable), supporting underscore/dot skill IDs, and raising `SKILL_INDEX_LIMIT` from `1800` to `4000` characters so larger bound skill catalogues are not prematurely truncated.
- **Inactive sessions make no Hub requests from tools**: all `am_*` tools return the inactive reason in ignored / non-allowlisted workspaces.
- **Catalog sync and spare-workspace recovery retry again**: single-flight promises were never released, so one failed attempt disabled retries for the whole session. Automatic retries wait 30 s after a failure.
- **`am_memory_delete` reports what the Hub deleted**: zero deletions is an error, and partial deletions are stated.
- **`am_memory_search`**: `limit` applies per layer so `L1` no longer crowds out `L0`, and recall failures are reported instead of "no matching memories".
- **`am_skill_search`** finds bound skills that rank below `top_k` in the team library.
- **L2 / L3 edits via `am_memory_update`** refresh the injected persona in the same session.
- **`/clear` and `/resume`** no longer carry the previous transcript or task into skill extraction (`/branch` keeps them).
- **`/expert import-local`** rejects unknown arguments instead of importing everything.
- **Binding-service outages** keep the last known bindings. With none known, read tools fall back to team scope with an explicit disclosure, the knowledge index is not injected, and `am_wiki_write` fails closed to avoid writing to unbound wikis.
- **Workspace rules merged from other install identities** now also hide the selector bar and are no longer copied into the runtime lists.
- **`loadTeamSharedExperts`** now applies consistently to `/expert list`, `/expert use`, fuzzy `am_expert_switch`, `am_expert_list` labels, and the Experts pane.
- **Flight recorder** logs prompt length instead of prompt text and is capped at about 256K characters.

## [1.0.6] - 2026-12-28

### Added
- **Opt-in `loadTeamSharedExperts` setting (default off)**: teammates' team-shared (`visibility=team`) experts are now hidden by default because the Hub memory data plane currently allows only the expert owner to read personas/memories and sink L0 write-back. Enable `Load team-shared experts` in plugin settings to include them across the `AbovePrompt` dropdown (including Enter-to-select & cross-team search), Ask-Only picker, `Other` free-text search, `am_expert_list` / `am_expert_switch`, auto-select, and `.agent-memory.json` pinning.

### Fixed
- **Clean Stop abort handling on first-turn `$.ui.ask`**: clicking Stop while the first-turn confirmation dialog is open (`Tool permission request aborted`) no longer falls back to the inline `confirm` card or re-fills the draft prompt; it hides the `AbovePrompt` card while unassociated and cleanly re-prompts on the next send. On post-Stop retries, `$.ui.ask` also offers an in-place **Switch Team / Expert** fallback (0 `{ drop }`, never triggering `A hook blocked your prompt`) in case Claude Desktop stops painting `AbovePrompt` after `discardPendingTurn`; unmatched `Other` free-text inputs stay in-place without dropping the prompt as well.
- **Read-only `ui.render` & serialized spare-workspace recovery**: removed `$.state.set` calls from `ui.render(AbovePrompt)` (refused by the Claude Code engine during render) and serialized `spare-*` workspace recovery across concurrent hooks (`session.attach`, `prompt.submit`, `prompt.compose`, `prompt.change`, and timers) behind a single-flight promise so Turn 1 never skips activation or leaves the bar stuck on `No teams / No expert`.
- **Cold-start catalog sync race**: `askFirstTurnAssociation` now briefly awaits an in-flight catalog sync (up to 1500 ms) when `teams` is empty, and flight-recorder log writes (`~/.agent-memory-debug.log`) are serialized to avoid concurrent overwrites.

## [1.0.5] - 2026-12-23

### Added
- **Team-shared experts are now visible, selectable, and auto-matchable**: the Hub lists team-wide agents by default and agents carry a `visibility` field (`team` = shared, the Hub default), but the plugin used to filter everything down to `owner_user_id === me`. Selection UIs (AbovePrompt dropdown with a「共享/shared」badge, Ask-Only 4-option picker & browser), `am_expert_list` / `am_expert_switch` (with `[共享]` tags in tool output), auto-select, workspace recommendation, project-directory auto-match, and `.agent-memory.json` pinning now accept any expert that is either self-created or team-shared, while teammates' private experts stay hidden (kernel-side ACL already excludes them from team lists). Self-created experts keep priority in auto-select.

### Fixed
- **Bare `/expert` in Ask-Only hosts (Orca Bot Chat / T3 Code)**: it tried to open the right-side Pane, which Ask-Only hosts cannot render — the engine terminated the session with `waiting for input in a terminal pane`. It now opens the 4-option expert picker directly; when the session is inactive (e.g. workspace outside the allowlist or not configured) it returns plain-text diagnostics (current workspace, rejection reason, allowlist) so the command never crashes.
- **Shared tag spacing in the expert dropdown**: the「共享 / shared」badge rendered flush against the expert name (`default-agent-teammateshared`); it now has a leading space and its width is reserved in the row truncation budget.

## [1.0.4] - 2026-12-21

### Added
- **Cross-identity workspace rule merging**: Claude Desktop loads the plugin under its own `agent-memory@inline` install identity while CLI / Orca use the marketplace identity, and each identity reads a separate `pluginConfigs` entry in `settings.json`. At session start the plugin parses the user-level `settings.json` and merges `allowedWorkspaces` / `ignoredWorkspaces` from **all** `agent-memory@*` identities (union), so rules written in any host's plugin Settings UI apply consistently across every host.
- **Visible workspace rejection reasons in the Diagnostics pane**: `workspace-not-allowed` / `workspace-ignored` / local `.agent-memory.json` disabled now show a friendly explanation including the active allowlist instead of a raw reason code.
- **Flight-recorder diagnostics**: session init state, `prompt.submit` decisions, first-turn `$.ui.ask` results and rejections, and every `AbovePrompt` render verdict are appended to `~/.agent-memory-debug.log` (no secrets) to make "card never appears" issues diagnosable from a single session.

### Fixed
- **Claude Desktop spare-workspace misjudgment (root cause of "card disappears once an allowlist is set")**: Desktop 3p sessions boot inside `~/.claude/spares/spare-*` and relocate to the real project directory afterwards; both `session.root()` and the `session.start` cwd point at the spare during that window, so any non-empty allowlist silently rejected every real project directory in Desktop while CLI kept working and the pane later showed "active". Spare paths are now ignored in favor of the real cwd, and a stale workspace key self-recovers via `$.session.cwd()` on timers, `session.attach`, `prompt.change` (typing), `prompt.submit` / `prompt.compose`, and every `AbovePrompt` render, then re-evaluates activation and re-renders the card.
- **Cold-start race protection**: a first message sent within the first seconds of a brand-new session (measured ~2s in Desktop) could arrive before `session.start` initialization finished, silently skipping the first-turn confirmation and all injection. `prompt.submit` / `prompt.compose` now wait for basic init state with an 8s fallback.
- **Allowlist / ignorelist input tolerance**: full-width Chinese separators (`,`, `;`), paired quotes (half/full-width, single/double), and trailing full-width punctuation no longer collapse into one broken rule that silently blocks every workspace; `dir/*` and `dir/**` now match the `dir` root itself.
- **Selector bar overflow with long CJK names**: Team / Expert trigger texts are truncated by display width (CJK characters count as 2 monospace cells), so long Chinese names no longer push the Memory / Assets / Refresh / Panel buttons out of view.

## [1.0.3] - 2026-12-17

### Added
- **Ask-Only 4-option interactive expert picker for third-party SDK / chat hosts (Orca, T3 Code)**: Automatically detects non-Desktop Agent SDK hosts (e.g. `CLAUDE_CODE_ENTRYPOINT=orca`, `ORCA_*`, `T3_ACP_MCP_NODE`) while keeping Claude Desktop and Terminal TUI `AbovePrompt` workflows untouched. First turn presents up to 4 quick options (**Recommended** / **Recent** / **More experts (Browse / Teams / Search)** / **Skip**) plus free-text keyword search, in-place paginated browsing (3 experts/page), and team switching — with zero `{ drop }` and zero model tokens spent.
- **One-turn minimal status footer in Ask-Only hosts**: Appends a single-line footer (`> Agent Memory · Connected/Switched: <Team> / <Expert>`) on Turn 1 or right after a mid-session expert switch (never repeated on subsequent turns, skipped on silent sentinels like `NO_REPLY`, and automatically stripped before `L0` write-back).
- **Per-workspace & Bot `.agent-memory.json` pinning + Git worktree inheritance**: Place `.agent-memory.json` in any project or Orca Bot directory to pin `agentId` / `expert`, toggle `enabled` / `pickOnFirstTurn` / `injectMemory` / `writeMemory` / `headless`, and automatically inherit main-repo allowlist & `.agent-memory.json` across Git worktrees.
- **In-chat expert tools (`am_expert_list` & `am_expert_switch`, 15 built-in tools total)**: List owned experts or switch/disconnect the active expert directly through conversation when `AbovePrompt` / `Pane` UI is unavailable.
- **Environment variable fallbacks (`AGENT_MEMORY_HUB_URL`, `AGENT_MEMORY_USER_KEY`, `AGENT_MEMORY_INSTANCE_ID`)**: Allows CLI / headless SDK sessions to authenticate even when Desktop Keychain storage is not shared, plus non-secret `session.start ready:` debug diagnostics.

### Fixed
- **Headless `stream-json` startup crash**: Guarded `$.command.register` and `$.tool.register` in `try/catch` inside `session.start` so headless `stream-json` sessions without a bound REPL never abort tool registration or catalog sync; fail open instead of dropping prompts when `$.ui.ask` is unavailable, and prevented stale local/workspace selections from shadowing `.agent-memory.json` pins.
- **Catalog failure & empty-team resilience in Ask-Only hosts**: Waits for in-flight catalog sync before prompting, guarantees at least 2 options (eliminating bogus padded `Yes` buttons), shows a clean 2-option **Retry / Skip** card when the Hub is unreachable, surfaces a compact `host: <reason>` error + **Retry loading experts** option when a cached recommendation exists but catalog fetch fails, and keeps `Language: Auto` strictly aligned with the system locale.
- **Short approval turn L0 write-back**: Turns with short user confirmations (e.g. `"proceed"`, `"go"` under `writeMinChars`) now still write back to `L0` whenever substantive tool calls occurred or the assistant produced a substantive reply (`>= 80` chars).

## [1.0.2] - 2026-12-15

### Added
- **Workspace allowlist & ignorelist (`allowedWorkspaces` / `ignoredWorkspaces`)**: Control which directories connect to Agent Memory Hub and show the `AbovePrompt` card. When the allowlist is empty, all workspaces are enabled by default; when configured, only matching paths/names/wildcards activate; ignored workspaces always take precedence and stay completely idle (0 Hub requests, no card).
- **Interactive directory picker & `/expert` workspace commands**: Manage rules live in the **Diagnostics & Settings** tab (1-click current/parent directory, recent/sibling directories, custom path/wildcard input) or via `/expert workspace`, `/expert allow`, `/expert unallow`, `/expert ignore-dir`, and `/expert unignore-dir`.
- **Hide card on plain session skip**: Choosing **Skip (Plain Session)** on first turn (or clicking **No expert** / `/expert clear` mid-session) now hides the `AbovePrompt` card cleanly for the rest of the session until re-attached via `/expert` or `/expert use`.

### Improved
- **Single-step in-place first-turn confirmation on cold-start Claude Desktop**: Removed the cold-start `surfaces()` gate that prevented first-turn confirmation on Desktop SDK sessions. On brand-new empty sessions, the searchable expert bar auto-expands right below while native `$.ui.ask` offers two concise choices (**Connect selected assets & Continue** / **Skip (Plain Session)**) — 1-step confirm or search-and-switch with zero `Prompt blocked by a hook`, zero duplicate first message, and immediate Turn-1 expert persona & memory injection.
- **Cleaner first-turn UI**: Unified confirmation labels to **关联已选资产并继续** / **不关联（普通会话）** and hid the redundant **No expert** button inside the bottom bar while the first-turn confirmation dialog is open (kept available when opening the dropdown mid-session).

## [1.0.1] - 2026-12-15

### Fixed
- **First-turn confirmation on Claude Desktop (SDK host)**: In Claude Desktop, `session.start` reports `isInteractive: false` (true only for Terminal REPL), which caused `v1.0.0` to treat Desktop sessions as headless `-p` runs and skip first-turn confirmation. Now detects active UI surfaces via `$.session.surfaces()` and `ui.render(AbovePrompt)` so Claude Desktop always prompts on brand-new empty sessions while true headless `-p` runs and resumed sessions continue to skip automatically.
- Narrowed the `$.ui.ask` dismiss matcher so engine-level errors containing generic `skip` fall back to the inline confirmation bar instead of silently clearing the selected expert.

## [1.0.0] - 2026-12-15

First stable release of `agent-memory` for Claude Code (Desktop & Terminal CLI).

### Highlights
- **Inline Team / Expert / Task Bar (`AbovePrompt`)**: Searchable dropdowns with pinned header & search row, smooth jitter-free wheel/page scrolling, cross-team hits, project directory auto-matching (`projectAutoMatch`), and server default sync (`useServerDefault`).
- **In-Place First-Turn Confirmation (`pickOnFirstTurn`)**: On brand-new empty sessions, asks in-place via native `$.ui.ask` (connect recommended expert / plain chat / switch expert) with zero `Prompt blocked by a hook` notices, zero duplicate user bubbles, and full native `@file` / attachment preservation. Resumed sessions with existing history automatically skip confirmation.
- **Full Turn-1 Persona & Multi-Layer Recall**: Injects `<session_context>` (including active `[Task]`), `L3` persona, `L2` scene index, up to 2 read-only borrowed shared memories (`<borrowed_memory>`), static Wiki & Code-Graph catalogue (`<knowledge_tools>`), bound Skills index (`<agent-memory-skills>`), dynamic per-turn `L1` recall, and optional `<asset_reflection>` evaluation mode. Automatically re-injects after `/compact`.
- **13 Built-in Asset Tools**:
  - Knowledge: `am_knowledge_resources`, `am_knowledge_call`, `am_wiki_write` (`allowWikiWrite`-gated)
  - Memory: `am_memory_search`, `am_memory_update` (`L1`/`L2`/`L3`), `am_memory_delete` (`L0`/`L1`)
  - Skills: `am_skill_search`, `am_skill_read`, `am_skill_files_read`, `am_skill_extract`, `am_skill_create`, `am_skill_patch`, `am_skill_files_write` (write tools `allowSkillWrite`-gated)
- **4-Tab Governance Panel (`Pane`)**:
  - **Experts**: Team & expert selector, Task binding & quick-create, `Sync`, `Extract skill`, `Lock/Unlock default`, `Edit prompt`.
  - **Memory**: `L0–L3` Markdown cards, borrowed shared memory source switcher, `24h / 7d / 30d` time range filters, inline editing (`L1–L3`), 2-click deletion (`L0/L1`), and memory generation logs.
  - **Assets**: Bind/unbind team Wiki & Code-Graph, 1-click Code-Graph `Sync`, cloud Skills management, shared memory borrow/unbind, and local `.claude/skills` + JSONL session import.
  - **Diagnostics & Settings**: 3-service health check (`Hub` / `Kernel` / `Knowledge`), Hub multi-instance discovery, model blacklist, Proxy conflict detection, and live runtime toggles.
- **Rich `/expert` Commands**: `list`, `use`, `clear`, `sync`, `task`, `create-skill`, `lock`, `unlock`, `prompt`, `import-local`, `reflect`, `ignore`, `status`, `help`.
- **Configurable L0 Write-Back & Skill Learning**: `writeMemory` enabled by default with configurable `writeMinChars` (default `5`, `0` = unlimited), plus optional `skillLearning` tool-trace archiving.

### Pre-1.0 Milestones
- **0.5.0 – 0.5.2**: Added 10 major Agent Memory integrations (Tasks, borrowed shared memories, full 13-tool suite, Assets tab, local import, generation logs, multi-instance discovery, prompt editing, reflection mode, extended `/expert` commands); fixed `@mention` auto-submit, skipped first-turn confirmation on resumed sessions, and moved first-turn confirmation to in-place `$.ui.ask`.
- **0.4.0 – 0.4.4**: Introduced first-turn opt-in confirmation, pinned dropdown header/search with wheel-scrollable list, and eliminated `AbovePrompt` scroll jitter.
- **0.3.0 – 0.3.3**: Added project directory auto-matching, Turn-1 immediate profile injection & post-compaction re-injection, `L2` scene reading, configurable `writeMinChars`, and model blacklist activation.
- **0.2.x**: Initial direct-connect plugin with `AbovePrompt` selector, server default sync, 6 asset tools, 3-tab Pane, and `L0` write-back.
