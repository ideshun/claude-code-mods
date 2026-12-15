# Changelog

All notable changes to the **agent-memory** Claude Code plugin are documented in this file.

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
