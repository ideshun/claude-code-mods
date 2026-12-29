# agent-memory

Direct **Tencent Agent Memory** integration for **Claude Code** (Desktop, Terminal CLI, and Agent SDK chat hosts such as Orca & T3 Code), featuring an inline searchable **Team / Expert / Task** bar above the prompt, in-place first-turn confirmation (plus an interactive 4-option Ask-Only picker for SDK hosts), `.agent-memory.json` workspace/bot pinning with Git worktree inheritance, invisible Turn-1 persona & multi-layer memory recall, 15 built-in tools, a 4-tab governance panel, and local Claude Code asset import.

[中文文档](./README.zh-CN.md) · [Changelog](./CHANGELOG.md)

## Why this plugin?

Instead of routing all model traffic through `MemoryProxy (:8096)` and stepping through paginated proxy prompts on every session, `agent-memory` connects directly to your self-hosted Agent Memory **Hub (`:8125`)**, **Kernel (`:8420`)**, and **Knowledge (`:8424`, auto-discovered)** services using Claude Code's native function hooks API:

- **Inline Team & Expert selector above the prompt (`AbovePrompt`)**:
  - Click **Team** or **Expert** to open a pinned-header searchable dropdown (multi-token match on name / description / ID, Enter-to-pick, cross-team search, smooth wheel & page scrolling without jitter).
  - Supports **project directory auto-matching** (`projectAutoMatch`): matches workspace folder name to your owned experts on first visit and remembers manual picks per project.
  - Supports **server default sync** (`useServerDefault`) and account-level default locking (`/expert lock` / `/expert unlock`).
- **Single-step in-place first-turn confirmation (`pickOnFirstTurn`) & Ask-Only SDK picker**:
  - On **Claude Desktop / Terminal TUI** brand-new empty sessions, automatically expands the searchable expert bar below while asking in-place via native `$.ui.ask` (0 model tokens spent) with two choices: **Connect selected assets & Continue** or **Skip (Plain Session)** (hides the card for the rest of the session until re-attached via `/expert`) — **no `Prompt blocked by a hook` warning, no duplicate user bubble, immediate Turn-1 persona & memory injection, and full native `@file` / attachment preservation**.
  - On **Ask-Only Agent SDK chat hosts (e.g. Orca, T3 Code)** that do not render `AbovePrompt` / `Pane`, switches automatically to a 4-option `$.ui.ask` flow (**Recommended** / **Recent** / **More experts (Browse / Teams / Search)** / **Skip**) with in-place pagination, team switching, live keyword search, automatic catalog error recovery (**Retry / Skip**), and a one-turn minimal status footer (`> Agent Memory · Connected/Switched: ...`, stripped before `L0` write-back).
  - Existing/resumed sessions with prior messages automatically skip confirmation.
- **Per-workspace / Bot `.agent-memory.json` pinning & Git worktree inheritance**:
  - Drop `.agent-memory.json` into a repo or Orca Bot directory to pin `agentId` / `expert`, override `enabled` / `pickOnFirstTurn` / `injectMemory` / `writeMemory` / `headless`, and automatically inherit main-repo allowlist & `.agent-memory.json` inside Git worktrees.
  - Supports `AGENT_MEMORY_HUB_URL`, `AGENT_MEMORY_USER_KEY`, and `AGENT_MEMORY_INSTANCE_ID` environment variable fallbacks for headless CLI / Bot environments where Desktop Keychain storage is not shared. The fallback only applies when no User Key is configured in Settings, and a value already saved in Settings takes precedence; the environment variables must be visible to the target host's process, as sessions launched by hosts such as Orca may not read variables exported in shell profile files (e.g. `~/.zshrc`).
- **Workspace allowlist & ignorelist (directory whitelist / blocklist)**:
  - Scope Memory Hub traffic and `AbovePrompt` visibility by workspace path, folder name, or wildcard (`allowedWorkspaces` / `ignoredWorkspaces`), editable in Settings, the **Diagnostics & Settings** directory picker, or `/expert allow` / `/expert ignore-dir`. Ignored workspaces always take precedence over the allowlist.
  - Tolerant parsing: full-width Chinese separators (`，`, `、`, `；`) and paired quotes are handled automatically, `dir/*` matches the `dir` root as well as its children, and rules configured under any install identity (`agent-memory@inline` in Claude Desktop, marketplace identity in CLI / Orca) are merged and enforced consistently across all hosts.
- **Full context & multi-layer recall (`prompt.compose` + `prompt.context` + `prompt.submit`)**:
  - Injects `<session_context>` (Team, Expert, active `[Task]`, identity), `L3` core persona, `L2` scene index, up to 2 read-only **borrowed shared memories** (`<borrowed_memory>`), static **Wiki & Code-Graph catalogue** (`<knowledge_tools>`), bound **Skills index** (`<agent-memory-skills>`), and optional **asset reflection guidance** (`<asset_reflection>`).
  - Performs dynamic per-turn `L1` (and optional `L0`) recall via hidden context blocks (`e.context`) without polluting chat bubbles or breaking prompt cache.
  - Guarantees Turn-1 expert profile injection even before `prompt.compose` fires, and automatically re-injects after `/compact`.
- **15 built-in asset & expert tools (`enableTools`)**:
  - Includes `am_expert_list` & `am_expert_switch` for listing and switching experts directly in conversation on any host, plus 13 Knowledge, Memory, and Skill tools.
  - Strictly scoped to the expert's Hub bindings (`respectBindings`) and never leaks `userKey` to the Knowledge service.
  - Write operations for cloud skills (`allowSkillWrite`) and team wikis (`allowWikiWrite`) are gated off by default for safety.
- **4-tab interactive Panel (`Pane`)**:
  - **Experts**: Team switcher, searchable owned-expert list, Task context picker & quick-create, quick actions (`Sync`, `Extract skill`, `Lock/Unlock default`, `Edit prompt`).
  - **Memory**: Browse `L0–L3` Markdown cards, switch between own memory and borrowed shared sources, filter by time range (`All / 24h / 7d / 30d`), semantic search, inline edit (`L1/L2/L3`), 2-click delete (`L0/L1`), and memory generation logs.
  - **Assets**: Manage bound/unbound team Wiki & Code-Graph assets, 1-click Code-Graph re-index (`Sync`), list & extract cloud Skills, borrow/unbind shared team memories, and **import local `.claude/skills` & recent Claude Code JSONL sessions**.
  - **Diagnostics & Settings**: 3-service health probe (`Hub` / `Kernel` / `Knowledge`), Hub multi-instance discovery, workspace allowlist/ignorelist directory picker, model blacklist management, Proxy conflict detection, and live runtime toggles.
- **Async L0 write-back & skill learning**:
  - Writes completed turns back to `L0` (`writeMemory`, configurable minimum length `writeMinChars`, default `5`, `0` = unlimited; short approval turns with tool calls or substantive replies `>= 80` chars are still preserved) and optionally archives tool traces for skill extraction (`skillLearning`).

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

For local testing:

```bash
claude --plugin-dir /path/to/claude-code-mods/plugins/agent-memory
```

## Settings & Configuration

### How to Configure

1. **Claude Desktop**: Open **Plugins → Agent memory → Settings**, fill in `Memory Hub URL`, `Instance ID`, and `User Key`, then click **Save**.
2. **Terminal CLI**: Run `/plugin`, select `agent-memory@claude-code-mods`, and configure options.
3. **Manual `~/.claude/settings.json` (non-sensitive options)**: You can configure non-sensitive options under `pluginConfigs["agent-memory@claude-code-mods"].options`. Keep `userKey` in the Settings UI (marked `sensitive: true`, saved in secure storage). User Key is stored per **install identity**: after switching marketplaces, reinstalling, or changing the install source, you need to re-enter it once on the new installation. Claude Desktop (`agent-memory@inline`) and the CLI / Orca marketplace install are two separate install identities and do not share keys. Because the key is kept in system secure storage, `userKey` for that install in `~/.claude/settings.json` stays an empty string; this is expected and cannot be used to tell whether the key has been entered — check the `/plugin` Settings page instead.

```json
{
  "pluginConfigs": {
    "agent-memory@claude-code-mods": {
      "options": {
        "hubUrl": "http://127.0.0.1:8125",
        "instanceId": "default",
        "useServerDefault": true,
        "projectAutoMatch": true,
        "pickOnFirstTurn": true,
        "layers": "L3,L2,L1",
        "topK": "4",
        "writeMemory": true,
        "writeMinChars": "5",
        "language": "Auto"
      }
    }
  }
}
```

> **Minimum required**: Only `hubUrl` and `userKey` are required to activate the plugin. Leaving either empty keeps the plugin idle.
>
> **Settings vs. Runtime Toggles**: Changes saved in Claude Desktop's **Settings** screen apply to new sessions (and on live plugin reload). The 13 items marked **Live toggle** below can also be switched on the fly inside the side Panel's **Diagnostics & Settings** tab without restarting.

### 1. Connection & Authentication

| Key | Settings Title | Type / Range | Default | Description |
| --- | --- | --- | --- | --- |
| `hubUrl` | Memory Hub URL | string (URL) | `""` | **Required.** Agent Memory Panel / Hub base URL (e.g. `http://127.0.0.1:8125`). Browser hash routes (`/#/team/...`) and trailing slashes are stripped automatically. |
| `instanceId` | Instance ID | string | `"default"` | Instance identifier sent via `X-Tdai-Service-Id` header. |
| `userKey` | User Key | sensitive string | `""` | **Required.** Business user key (`sk-mem-...`), stored in secure storage and sent via `X-Tdai-User-Key`. Never sent to the Knowledge service. |
| `kernelUrl` | Kernel API URL | string (URL) | `""` | Optional MemoryCore kernel URL (e.g. `http://127.0.0.1:8420`). When empty, automatically inferred from `hubUrl` hostname on port `:8420`. Knowledge service URL (`:8424`) is auto-discovered from Hub. |

### 2. Expert Selection & Session Flow

| Key | Settings Title | Type / Range | Default | Description |
| --- | --- | --- | --- | --- |
| `defaultAgentId` | Default Agent ID | string | `""` | Optional fallback expert ID when no server default is configured. |
| `useServerDefault` | Use Agent Memory default expert | boolean *(Live toggle)* | `true` | When `true`, new sessions automatically switch to the server-configured default Team/Agent (`user-session-default/get`), unless overridden by project directory match. When `false`, prefers the last locally selected expert and falls back to server default. |
| `projectAutoMatch` | Auto-bind & match expert per project directory | boolean *(Live toggle)* | `true` | Remembers the last manually chosen expert per workspace folder; on first visit to a directory, matches the folder name against your owned experts' names and descriptions before falling back to the default expert. |
| `pickOnFirstTurn` | Confirm team assets on first turn | boolean *(Live toggle)* | `true` | On a **brand-new empty session**, auto-expands the searchable expert bar below and asks in-place via native `$.ui.ask` (0 tokens spent; falls back to an inline bar card if unsupported): **Connect selected assets & Continue** or **Skip (Plain Session)** (hiding the card cleanly for this session). Resumed sessions with prior messages skip automatically. |
| `autoSelectExpert` | Auto-select fallback expert | boolean | `true` | Automatically picks your first available owned expert when neither a server default, project match, nor local choice exists. |

> **Expert resolution order on a new session**:
> 1. Existing session binding (resumed session) →
> 2. Project directory remembered pick / folder name auto-match (if `projectAutoMatch = true`) →
> 3. Server default (`useServerDefault = true`) or last local pick (`useServerDefault = false`, falling back to server default) →
> 4. `defaultAgentId` →
> 5. First owned expert (if `autoSelectExpert = true`).
>
> By default only experts owned by your `userKey` (`owner_user_id` match) are selectable. Enable `loadTeamSharedExperts` to include team-shared experts; teammates' private experts always stay hidden.

### 3. Memory Recall & Context Injection

| Key | Settings Title | Type / Range | Default | Description |
| --- | --- | --- | --- | --- |
| `injectMemory` | Inject recalled memories | boolean *(Live toggle)* | `true` | Master switch for recalling and invisibly injecting expert persona, memories, and asset catalogues before each turn. |
| `layers` | Pre-injected layers | string (`L0,L1,L2,L3`) | `"L3,L2,L1"` | Comma- or space-separated memory layers to enable. `L3` (core persona) and `L2` (scene index) are injected into system context; `L1` (and optional `L0`) are dynamically recalled per turn. |
| `topK` | Max memories per layer | integer string (`1–10`) | `"4"` | Maximum number of memory items recalled per layer (clamped to `1–10`). |
| `skillIndex` | Inject bound skill catalogue | boolean | `true` | Includes the expert's bound cloud skill catalogue (`<agent-memory-skills>`) alongside recalled memories. |
| `knowledgeIndex` | Pre-inject Wiki & Code-Graph catalogue | boolean *(Live toggle)* | `true` | Includes a compact summary (`<knowledge_tools>`) of the expert's bound Wiki & Code-Graph resources in system context. |
| `includeBorrowedMemories` | Include borrowed shared memories | boolean *(Live toggle)* | `true` | Merges up to 2 read-only borrowed team shared `chat_memory` assets (`<borrowed_memory>`) during `L3/L2/L1` recall. |
| `loadTeamSharedExperts` | Load team-shared experts | boolean | `false` | Include teammates' team-shared (visibility=team) experts in expert lists. Off by default; the Hub memory data plane currently allows only the expert owner to read/write memories, so shared experts carry name and description only. |

### 4. Asset Tools & Write Gates

| Key | Settings Title | Type / Range | Default | Description |
| --- | --- | --- | --- | --- |
| `enableTools` | Register asset tools | boolean | `true` | Registers the 15 built-in expert, knowledge, memory, and skill tools (`am_*`). Requires a new session to take effect. |
| `respectBindings` | Respect Hub asset bindings | boolean | `true` | Restricts Wiki, Code-Graph, and Skill tools strictly to assets bound to the selected expert in Agent Memory Hub. |
| `allowSkillWrite` | Allow model to create/patch cloud skills | boolean *(Live toggle)* | `false` | Safety gate enabling `am_skill_create`, `am_skill_patch`, and `am_skill_files_write`. Disabled by default. |
| `allowWikiWrite` | Allow model to write team Wiki docs | boolean *(Live toggle)* | `false` | Safety gate enabling `am_wiki_write` to write and ingest Markdown docs into bound team Wikis. Disabled by default. |
| `assetReflection` | Asset reflection mode (evaluation) | boolean *(Live toggle)* | `false` | Appends `<asset_reflection>` guidance asking the model to briefly report which cloud memory/skill/wiki assets helped at the end of its reply. Also toggleable via `/expert reflect on|off`. |

### 5. Memory Write-Back & Skill Learning

| Key | Settings Title | Type / Range | Default | Description |
| --- | --- | --- | --- | --- |
| `writeMemory` | Write turns back to memory | boolean *(Live toggle)* | `true` | Asynchronously imports completed turns back into the selected expert's `L0` memory via `chat-memory/import`. |
| `writeMinChars` | Write-back minimum characters | integer string (`0–500`) | `"5"` | Minimum user prompt character length required to trigger `L0` write-back (filters out trivial greetings like `hi`/`ok`; short approval turns that trigger tool calls or substantive `>= 80`-char replies are still written back). Set to `"0"` for no length limit. |
| `writeAssistant` | Include assistant reply in write-back | boolean | `true` | Pairs the assistant's final answer with the user message when writing back to `L0`. |
| `skillLearning` | Enable skill learning | boolean *(Live toggle)* | `false` | Asynchronously sends completed turns (user prompt, tool calls/results, and assistant reply) to kernel `/v3/skill/conversation/add` for skill extraction. |

### 6. UI, Workspace / Model Filtering & Performance

| Key | Settings Title | Type / Range | Default | Description |
| --- | --- | --- | --- | --- |
| `showSelectorBar` | Show selector bar above prompt | boolean *(Live toggle)* | `true` | Displays the inline Team / Expert selector bar directly above the input box (`AbovePrompt`). |
| `allowedWorkspaces` | Enabled workspaces / directories (allowlist) | string (`,`, `;`, newline, or full-width `，` `、` `；` list) | `""` | Workspace paths (matching subdirectories automatically), `~/` paths, folder names, or wildcard patterns (e.g. `fe-*`, `dir/*` also matches the `dir` root). Paired quotes are stripped automatically. Leave empty to enable on all workspaces; when set, only matching workspaces connect to Memory Hub and show the card. Also editable live in the Panel. |
| `ignoredWorkspaces` | Ignored workspaces / directories (blocklist) | string (`,`, `;`, newline, or full-width `，` `、` `；` list) | `""` | Workspace paths, folder names, or wildcard patterns where Agent Memory stays completely idle (no Hub calls, no injection, no write-back, no card). **Always takes precedence over `allowedWorkspaces`**. Also editable live in the Panel. |
| `ignoreModelPatterns` | Ignored models (blacklist) | string (`,`, `;`, or newline list) | `""` | Model IDs, prefixes (e.g. `deepseek/`, `auto/`), or label keywords where the selector bar and memory injection stay hidden/inactive. Leave empty to stay active on all models; individual models can also be ignored via `/expert ignore`. |
| `requireMatchingBaseUrl` | Require ANTHROPIC_BASE_URL domain match (direct mode) | boolean *(Live toggle)* | `false` | Optional strict check: when `ANTHROPIC_BASE_URL` points to a non-loopback host whose domain differs from `hubUrl`, hides the plugin. Behind local loopback gateways (`127.0.0.1` / `localhost`), automatically falls back to `ignoreModelPatterns`. |
| `language` | Language | `"Auto"` \| `"中文"` \| `"English"` | `"Auto"` | UI language for the selector bar, side Panel, and command outputs. `Auto` follows `LC_ALL` / `LC_MESSAGES` / `LANG` (defaults to English if unset on macOS Desktop GUI). |
| `timeoutMs` | Request timeout (ms) | integer string (`1000–8000`) | `"5000"` | Per-request HTTP timeout in milliseconds (clamped to `1000–8000` to stay safely within Claude Code's 10 s hook budget). |
| `refreshMs` | List cache TTL (ms) | integer string (`5000–600000`) | `"10000"` | Cache duration in milliseconds for team & expert list requests (clamped to `5000–600000`). Use `/expert sync` or the **Refresh** button to bypass cache immediately. |

## Built-in Asset & Expert Tools (15)

| Category | Tool | Gate / Notes |
| --- | --- | --- |
| Experts | `am_expert_list` | Lists teams, owned experts, and current session binding (ideal for Orca / T3 Code / headless hosts) |
| Experts | `am_expert_switch` | Switches or disconnects (`"none"`) the active expert mid-session and returns its `<session_context>` |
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
| `/expert clear` | Disconnect expert and hide card for the current session (plain session) |
| `/expert sync` | Force-refresh teams, experts, bindings, tasks, and profile caches |
| `/expert task [list \| use <id> \| clear \| new <title> [\| desc] \| done [id]]` | View, bind, create, or complete a Task context |
| `/expert create-skill [hint]` | Extract a cloud skill from the current session's recent turns |
| `/expert lock` / `/expert unlock` | Set or clear the account-level server default expert (`user-session-default`) |
| `/expert prompt [show \| set <text> \| desc <text>]` | View or update the active expert's system prompt / description |
| `/expert import-local [list \| skills \| sessions \| all]` | Scan & import local `.claude/skills` and recent `~/.claude/projects` JSONL sessions |
| `/expert reflect [on \| off]` | Toggle `<asset_reflection>` evaluation mode |
| `/expert workspace` | Show current workspace status and active allowlist/ignorelist rules |
| `/expert allow [dir\|pattern]` / `/expert unallow [dir\|all]` | Add or remove a runtime workspace allowlist rule |
| `/expert ignore-dir [dir\|pattern]` / `/expert unignore-dir [dir\|all]` | Add or remove a runtime workspace ignorelist rule |
| `/expert ignore [show \| add \| remove]` | Hide/re-enable the plugin for specific model IDs |
| `/expert status` | Probe Hub / Kernel / Knowledge health and show active expert, task & bindings |
| `/expert help` | Show command reference |

## FAQ & Host Notes

- **Claude Desktop works, but new sessions in Orca / T3 Code / terminal CLI show no expert picker and inject no memory**: These hosts use the marketplace install identity, whose User Key is empty. A common trigger is switching marketplaces or reinstalling the plugin: `userKey` is a sensitive option, so the host stores it in system secure storage per install identity — it is neither migrated from the old install nor written to `settings.json`.
  - **How to confirm**: run the following in a terminal to inspect the most recent session initialization for that host in the plugin flight-recorder log (Orca shown as the example):

    ```sh
    grep '"entrypoint":"orca"' ~/.agent-memory-debug.log | grep 'init-done' | tail -n 1
    ```

    The log `~/.agent-memory-debug.log` is shared by all hosts and appended in chronological order, so filter by host; when checking another host, replace the filter value (`cli` for Terminal CLI, `t3-code` for T3 Code, `claude-desktop-3p` for Claude Desktop). If the output shows `"configured":false` and `"keyHint":""`, this install identity has no User Key yet (or Hub URL is empty); `"active":true` does not mean connected — when the User Key is missing you can see `"configured":false` together with `"active":true`. That line never contains the key itself; `keyHint` only shows its last 4 characters. If that host has no `init-done` line in the log, the plugin has not loaded in any session of that host yet (not installed, not enabled, or the session has not initialized); go back to the "Install" section first.
  - **How to fix**:
    1. Open a terminal in any directory and run `claude`.
    2. Run `/plugin`.
    3. In the plugin list, find `agent-memory@claude-code-mods` (the marketplace name for this repository is `claude-code-mods`) and press Enter to open the plugin's detail page.
    4. On the detail page, select **Settings** to open the settings page.
    5. Fill in your business user key (`sk-mem-...`) under **User Key**.
    6. After saving, **open a new session** inside an allowed workspace directory (already-open sessions do not reload the configuration). On the first message of the new session, the expert picker appears and memory is injected.
    7. Optional alternative: when headless / Bot setups cannot open `/plugin`, fall back to the `AGENT_MEMORY_USER_KEY` (and `AGENT_MEMORY_HUB_URL`) environment variables; see the "Why this plugin?" section. The fallback only applies when no User Key is configured in Settings, and the variables must be visible to the target host's process; sessions launched by hosts such as Orca may not read variables exported in shell profile files (e.g. `~/.zshrc`), so set them in the host itself or use the steps above.
  - **Still not working after entering the key**: check the most recent `init-done` line for that host (using the host-filtered command above) and go through these in order:
    - Still `"configured":false`: the key was not saved successfully; repeat the entry steps above.
    - `"configured":true` but `"active":false`: look at the `reason` field:
      - `workspace-not-allowed:<dir>`: the current directory is not in the allowed range; add it to the plugin's allowlist (`allowedWorkspaces`), or open a new session in an allowed directory. Directory allow/ignore rules are merged across install identities.
      - `local-config:disabled`: `.agent-memory.json` in the project or Bot directory sets `enabled` to `false`.
      - `workspace-ignored:<rule>`: the current directory matched an ignore rule.
      - `ignored:<model>`: the current model is on the ignore list.
      - `pattern:<pattern>`: the current model matches an ignore pattern.
      - `base=<...> != hub=<...>`: `requireMatchingBaseUrl` is enabled, but `ANTHROPIC_BASE_URL` does not match `hubUrl`.
    - `"configured":true` and `"active":true`: connected; the expert picker will appear when you send the first message.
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
