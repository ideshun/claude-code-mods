# claude-plugin-agent-memory

Direct **Tencent Agent Memory** integration for **Claude Code** (Desktop & Terminal CLI) with an inline **Team & Expert selector** right above the prompt box.

[中文文档](./README.zh-CN.md)

## Why this plugin?

With the proxy-based integration, every new Claude Code session requires stepping through paginated `AskUserQuestion` prompts (`team → agent → task`, max 4 options per page) and routing all LLM traffic through `MemoryProxy (:8096)`.

`claude-plugin-agent-memory` connects directly to your self-hosted Agent Memory **Hub (`:8125`)**, **Kernel (`:8420`)**, and **Knowledge (`:8424`, auto-discovered)** services using Claude Code's native function hooks API:

- **Searchable Team & Expert dropdowns above the input box (`AbovePrompt`)**: Click Team or Expert on Claude Desktop or Terminal CLI to open an auto-focused searchable dropdown supporting multi-token matching (name / description / ID), Enter-to-pick, and cross-team hits — no pagination, no proxy hijack, instant mid-session switching.
- **Server default sync & local fallback**: Reads Agent Memory's server-side default (`user-session-default/get`) with a `useServerDefault` toggle (enabled: always switch new sessions to server default; disabled: prefer last local choice and fall back to server default).
- **Invisible per-turn recall (`prompt.submit`)**: Recalls `L3,L2` memories and the expert's bound skill catalogue into hidden model context (`e.context`), preserving prompt cache and keeping your chat transcript clean.
- **6 built-in asset tools**: `am_knowledge_resources`, `am_knowledge_call`, `am_memory_search`, `am_memory_update`, `am_skill_search`, and `am_skill_read`, scoped to the expert's Hub bindings.
- **Interactive Panel (`Pane`) & `/expert` command**: Search teams & experts, browse `L0 → L3` memory cards rendered in Markdown (with expand/collapse and semantic search), run 3-service health diagnostics (`hub` / `kernel` / `knowledge`), inspect recent recall/write-back activity, and toggle runtime flags.
- **Optional L0 write-back & skill learning**: Asynchronously imports completed turns (`chat-memory/import`) and archives tool-call traces (`/v3/skill/conversation/add`).

## Install

In a Claude Code terminal session:

```bash
/plugin marketplace add ideshun/claude-code-mods
/plugin install agent-memory@claude-code-mods
```

For local development:

```bash
claude --plugin-dir /path/to/claude-code-mods/plugins/agent-memory
```

## Configure

Open Claude Code plugin settings (`/plugin`) and set:

| Option | Default | Description |
| --- | --- | --- |
| `hubUrl` | `""` | Memory Panel / Hub URL, e.g. `http://127.0.0.1:8125` |
| `instanceId` | `"default"` | Instance ID sent as `X-Tdai-Service-Id` |
| `userKey` | `""` | User key (`sk-mem-...`) sent as `X-Tdai-User-Key` (stored securely) |
| `kernelUrl` | `""` | Optional MemoryCore kernel URL (defaults to Hub host on `:8420`) |
| `defaultAgentId` | `""` | Optional fallback default expert ID |
| `useServerDefault` | `true` | Auto-switch new sessions to Agent Memory's server-configured default Team/Agent (when off, prefers last locally selected expert and falls back to server default) |
| `autoSelectExpert` | `true` | Auto-pick first owned expert when no server default or local choice exists |
| `injectMemory` | `true` | Recall memories & inject invisibly before each turn |
| `layers` | `"L3,L2"` | Pre-injected memory layers |
| `topK` | `"4"` | Max memories recalled per layer (`1–10`) |
| `skillIndex` | `true` | Inject bound skill catalogue alongside memories |
| `enableTools` | `true` | Register the 6 knowledge / memory / skill tools |
| `respectBindings` | `true` | Restrict tools to assets bound to the selected expert |
| `writeMemory` | `false` | Import completed turns back into L0 memory |
| `writeAssistant` | `true` | Include assistant reply in L0 write-back |
| `skillLearning` | `false` | Archive completed turns to kernel for skill extraction |
| `showSelectorBar` | `true` | Show the team & expert selector bar above the prompt |
| `language` | `"Auto"` | `Auto`, `中文`, or `English` |

## Commands

- `/expert` — Open the Agent Memory panel (`Pane`)
- `/expert list` — List visible teams and owned experts
- `/expert use <name-or-id>` — Switch expert for the current session
- `/expert clear` — Clear expert selection for the current session
- `/expert status` — Probe Hub / Kernel / Knowledge connectivity and show active expert

## Development & Verification

```bash
# From the claude-code-mods repository root:
./scripts/verify.sh
```

## License

MIT — see [LICENSE](./LICENSE).
