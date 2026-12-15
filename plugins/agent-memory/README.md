# agent-memory (`claude-plugin-agent-memory`)

Direct **Tencent Agent Memory** integration for **Claude Code** (Desktop & Terminal CLI), featuring an inline searchable **Team / Expert / Task** bar above the prompt, in-place first-turn confirmation, invisible Turn-1 persona & multi-layer memory recall, 13 asset tools, a 4-tab governance panel, and local Claude Code asset import.

[中文文档](./README.zh-CN.md) · [Changelog](./CHANGELOG.md)

## Why this plugin?

Instead of routing all model traffic through `MemoryProxy (:8096)` and stepping through paginated proxy prompts on every session, `agent-memory` connects directly to your self-hosted Agent Memory **Hub (`:8125`)**, **Kernel (`:8420`)**, and **Knowledge (`:8424`, auto-discovered)** services using Claude Code's native function hooks API:

- **Inline Team & Expert selector above the prompt (`AbovePrompt`)**:
  - Click **Team** or **Expert** to open a pinned-header searchable dropdown (multi-token match on name / description / ID, Enter-to-pick, cross-team search, smooth wheel & page scrolling without jitter).
  - Supports **project directory auto-matching** (`projectAutoMatch`): matches workspace folder name to your owned experts on first visit and remembers manual picks per project.
  - Supports **server default sync** (`useServerDefault`) and account-level default locking (`/expert lock` / `/expert unlock`).
- **In-place first-turn confirmation (`pickOnFirstTurn`)**:
  - On a **brand-new empty session**, asks in-place via native `$.ui.ask` (0 model tokens spent) whether to connect the recommended expert, skip for plain chat, or switch to another expert — **no `Prompt blocked by a hook` warning, no duplicate user bubble, and full native `@file` / image preservation**.
  - Existing/resumed sessions with prior messages automatically skip confirmation.
- **Full context & multi-layer recall (`prompt.compose` + `prompt.context` + `prompt.submit`)**:
  - Injects `<session_context>` (Team, Expert, active `[Task]`, identity), `L3` core persona, `L2` scene index, up to 2 read-only **borrowed shared memories** (`<borrowed_memory>`), static **Wiki & Code-Graph catalogue** (`<knowledge_tools>`), bound **Skills index** (`<agent-memory-skills>`), and optional **asset reflection guidance** (`<asset_reflection>`).
  - Performs dynamic per-turn `L1` (and optional `L0`) recall via hidden context blocks (`e.context`) without polluting chat bubbles or breaking prompt cache.
  - Guarantees Turn-1 expert profile injection even before `prompt.compose` fires, and automatically re-injects after `/compact`.
- **13 built-in asset tools (`enableTools`)**:
  - Strictly scoped to the expert's Hub bindings (`respectBindings`) and never leaks `userKey` to the Knowledge service.
  - Write operations for cloud skills (`allowSkillWrite`) and team wikis (`allowWikiWrite`) are gated off by default for safety.
- **4-tab interactive Panel (`Pane`)**:
  - **Experts**: Team switcher, searchable owned-expert list, Task context picker & quick-create, quick actions (`Sync`, `Extract skill`, `Lock/Unlock default`, `Edit prompt`).
  - **Memory**: Browse `L0–L3` Markdown cards, switch between own memory and borrowed shared sources, filter by time range (`All / 24h / 7d / 30d`), semantic search, inline edit (`L1/L2/L3`), 2-click delete (`L0/L1`), and memory generation logs.
  - **Assets**: Manage bound/unbound team Wiki & Code-Graph assets, 1-click Code-Graph re-index (`Sync`), list & extract cloud Skills, borrow/unbind shared team memories, and **import local `.claude/skills` & recent Claude Code JSONL sessions**.
  - **Diagnostics & Settings**: 3-service health probe (`Hub` / `Kernel` / `Knowledge`), Hub multi-instance discovery, model blacklist management, Proxy conflict detection, and live runtime toggles.
- **Async L0 write-back & skill learning**:
  - Writes completed turns back to `L0` (`writeMemory`, configurable minimum length `writeMinChars`, default `5`, `0` = unlimited) and optionally archives tool traces for skill extraction (`skillLearning`).

## Install

In a Claude Code terminal session:

```bash
/plugin marketplace add ideshun/claude-code-mods
/plugin install agent-memory@claude-code-mods
```

To update later:

```bash
/plugin marketplace update claude-code-mods
/plugin update agent-memory@claude-code-mods
```

For local development:

```bash
claude --plugin-dir /path/to/claude-code-mods/plugins/agent-memory
```

## Configure

Open Claude Code plugin settings (`/plugin` or Desktop **Plugins → Agent memory → Settings**):

| Option | Default | Description |
| --- | --- | --- |
| `hubUrl` | `""` | Memory Panel / Hub URL, e.g. `http://127.0.0.1:8125` (leave empty to stay idle) |
| `instanceId` | `"default"` | Instance ID sent as `X-Tdai-Service-Id` |
| `userKey` | `""` | User key (`sk-mem-...`) sent as `X-Tdai-User-Key` (stored securely) |
| `kernelUrl` | `""` | Optional MemoryCore kernel URL (defaults to Hub host on `:8420`) |
| `defaultAgentId` | `""` | Optional fallback default expert ID when no server default is set |
| `useServerDefault` | `true` | Auto-switch new sessions to server default Team/Agent (unless matched by project directory) |
| `projectAutoMatch` | `true` | Remember manual expert choice per workspace directory and auto-match directory name on first visit |
| `pickOnFirstTurn` | `true` | Confirm team assets in-place on brand-new sessions before sending Turn 1 (0 tokens spent) |
| `autoSelectExpert` | `true` | Auto-pick first owned expert when neither server default nor local choice exists |
| `injectMemory` | `true` | Recall memories & inject invisibly before each turn |
| `layers` | `"L3,L2,L1"` | Enabled memory layers (`L3`/`L2` in system prompt, `L1` dynamic recall per turn) |
| `topK` | `"4"` | Max memories recalled per layer (`1–10`) |
| `skillIndex` | `true` | Inject bound cloud skill catalogue alongside memories |
| `knowledgeIndex` | `true` | Pre-inject bound Wiki & Code-Graph catalogue summary in system context |
| `includeBorrowedMemories` | `true` | Merge up to 2 borrowed team shared `chat_memory` assets (read-only) during recall |
| `enableTools` | `true` | Register the 13 knowledge / memory / skill tools |
| `respectBindings` | `true` | Restrict wiki, code-graph, and skill tools to Hub-bound assets |
| `writeMemory` | `true` | Import completed turns back into L0 memory via `chat-memory/import` |
| `writeMinChars` | `"5"` | Minimum user prompt length for L0 write-back (`0` = unlimited) |
| `writeAssistant` | `true` | Pair assistant reply with user prompt during L0 write-back |
| `skillLearning` | `false` | Archive completed turns (with tool traces) to `/v3/skill/conversation/add` |
| `allowSkillWrite` | `false` | Gate for `am_skill_create`, `am_skill_patch`, and `am_skill_files_write` |
| `allowWikiWrite` | `false` | Gate for `am_wiki_write` (write & ingest Markdown into bound team Wikis) |
| `assetReflection` | `false` | Append `<asset_reflection>` evaluation guidance to report helpful cloud assets |
| `showSelectorBar` | `true` | Display inline team & expert selector bar above the prompt |
| `ignoreModelPatterns` | `""` | Comma-separated model IDs or label keywords where the plugin hides & stays inactive |
| `requireMatchingBaseUrl` | `false` | Optional strict direct-mode host check against `ANTHROPIC_BASE_URL` |
| `language` | `"Auto"` | UI language: `Auto`, `中文`, or `English` |
| `timeoutMs` | `"5000"` | Per-request timeout in ms (`1000–8000`) |
| `refreshMs` | `"10000"` | Team & expert list cache TTL in ms (`5000–600000`) |

> Only experts owned by your `userKey` (`owner_user_id` match) are selectable; non-owned experts are hidden automatically.

## Built-in Asset Tools (13)

| Category | Tool | Gate / Notes |
| --- | --- | --- |
| Knowledge | `am_knowledge_resources` | Lists bound Wiki & Code-Graph resources |
| Knowledge | `am_knowledge_call` | Invokes bound Wiki search/read or Code-Graph queries (never sends `userKey`) |
| Knowledge | `am_wiki_write` | Requires `allowWikiWrite: true`; writes & ingests Markdown into a bound Wiki |
| Memory | `am_memory_search` | Semantic search across `L0/L1/L2/L3` (incl. borrowed memories) or read `L2` scene by path |
| Memory | `am_memory_update` | Updates `L1`, `L2`, or `L3` memories |
| Memory | `am_memory_delete` | Deletes `L0` or `L1` memory items |
| Skills | `am_skill_search` | Searches bound cloud skills |
| Skills | `am_skill_read` | Reads full `SKILL.md` body of a bound cloud skill |
| Skills | `am_skill_files_read` | Lists or reads resource files inside a cloud skill |
| Skills | `am_skill_extract` | Triggers on-demand skill extraction from the current session transcript |
| Skills | `am_skill_create` | Requires `allowSkillWrite: true`; creates a new cloud skill |
| Skills | `am_skill_patch` | Requires `allowSkillWrite: true`; patches an existing cloud skill |
| Skills | `am_skill_files_write` | Requires `allowSkillWrite: true`; writes files into a cloud skill |

## Slash Commands (`/expert`)

| Command | Action |
| --- | --- |
| `/expert` | Open the 4-tab Agent Memory panel (`Pane`) |
| `/expert list` | List visible teams and your owned experts |
| `/expert use <name-or-id>` | Switch expert for the current session |
| `/expert clear` | Disconnect expert (plain chat) for the current session |
| `/expert sync` | Force-refresh teams, experts, bindings, tasks, and profile caches |
| `/expert task [list \| use <id> \| clear \| new <title> [\| desc] \| done [id]]` | View, bind, create, or complete a Task context |
| `/expert create-skill [hint]` | Extract a cloud skill from the current session's recent turns |
| `/expert lock` / `/expert unlock` | Set or clear the account-level server default expert (`user-session-default`) |
| `/expert prompt [show \| set <text> \| desc <text>]` | View or update the active expert's system prompt / description |
| `/expert import-local [list \| skills \| sessions \| all]` | Scan & import local `.claude/skills` and recent `~/.claude/projects` JSONL sessions |
| `/expert reflect [on \| off]` | Toggle `<asset_reflection>` evaluation mode |
| `/expert ignore [show \| add \| remove]` | Hide/re-enable the plugin for specific model IDs |
| `/expert status` | Probe Hub / Kernel / Knowledge health and show active expert, task & bindings |
| `/expert help` | Show command reference |

## FAQ & Host Notes

- **Card does not appear immediately after quitting and reopening Claude Desktop onto a previous conversation**: Claude Desktop lazily restores archived transcripts in read-only UI without spawning the underlying Claude Code session subprocess until you send a message or open `+ New`. Once awakened, the bar renders immediately, and resumed sessions automatically skip first-turn confirmation.
- **UI language switches to English on macOS Desktop**: When `language` is `Auto`, macOS GUI launches may not inherit `LANG=zh_CN.UTF-8`. Set `Language` explicitly to `中文` or `English` in plugin Settings.
- **MemoryProxy conflict warning**: If `ANTHROPIC_BASE_URL` still points at `MemoryProxy (:8096)`, the bar and Diagnostics tab warn you to remove the proxy or disable `injectMemory` to prevent duplicate recall.

## Development & Verification

```bash
# From the claude-code-mods repository root:
./scripts/verify.sh
```

## License

MIT — see [LICENSE](./LICENSE).
