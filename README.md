# Claude Code Mods

[中文](README.zh-CN.md) · [日本語](README.ja-JP.md)

A categorized collection of Claude Code plugins, mods, and related tools by ideshun.

## Repository layout

```text
plugins/        Installable Claude Code plugins (each has .claude-plugin/plugin.json)
  turn-timing/  UI plugin: compact, configurable reply timing
  agent-memory/ Memory plugin: direct Tencent Agent Memory integration with searchable team & expert selector
mods/           Session-scoped function-hook experiments (future)
skills/         Standalone skills (future)
agents/         Standalone agent definitions (future)
docs/           Shared documentation and screenshots (future)
```

Each installable plugin lives in its own folder under `plugins/`. The root `.claude-plugin/marketplace.json` lists published plugins. New work should be added to its matching category rather than the repository root.

## Plugins

| Plugin | Category | What it does | Latest Release |
| --- | --- | --- | --- |
| [turn-timing](plugins/turn-timing/README.en.md) | UI / timing | Adds compact, configurable per-reply timing to Claude Desktop's end of the reply body | [v0.1.5](https://github.com/ideshun/claude-code-mods/releases/tag/turn-timing-v0.1.5) |
| [agent-memory](plugins/agent-memory/README.md) | Memory / workflow | Direct Tencent Agent Memory integration with searchable team/expert/task selection, single-step in-place first-turn confirmation & Ask-Only SDK picker (Orca / T3 Code), `.agent-memory.json` pinning & worktree inheritance, workspace allowlist/ignorelist, L3/L2/L1 & borrowed-memory recall, 15 asset/expert tools, 4-tab governance pane, and local import | [v1.0.5](https://github.com/ideshun/claude-code-mods/releases/tag/agent-memory-v1.0.5) |

`turn-timing` has [English](plugins/turn-timing/README.en.md), [中文](plugins/turn-timing/README.zh-CN.md) and [日本語](plugins/turn-timing/README.ja-JP.md) documentation; `agent-memory` has [English](plugins/agent-memory/README.md) and [中文](plugins/agent-memory/README.zh-CN.md) documentation.

## Install from this marketplace

In a Claude Code terminal session:

```bash
/plugin marketplace add ideshun/claude-code-mods
/plugin install turn-timing@claude-code-mods
/plugin install agent-memory@claude-code-mods
```

Choose the user scope when prompted, then complete the plugin's configuration screen. The plugin is active in the current session; newly started sessions load it automatically from the user scope.

To update later:

```bash
/plugin marketplace update claude-code-mods
/plugin update turn-timing@claude-code-mods
/plugin update agent-memory@claude-code-mods
```

Claude Desktop's Code tab does not offer `/plugin install`; configure installed plugins from a terminal Claude Code session, or see each plugin's README for `--plugin-dir` development instructions.

## Quick start

### turn-timing

After installing, finish any reply. Its end of the reply body gets a compact suffix like:

![Timing and token metrics](plugins/turn-timing/assets/effect.png)

```text
Worked 7m23s · Thought 2m18s · Responded 1m57s · Tools 3m8s & Tokens 9.5M · Input 9.5M · Cache 9.2M (98%) · Output 40k
```

Token metrics are enabled by default (`showTokens`). The Plugins settings expose `Auto`, `中文`, `English`, `日本語` and `Custom`. The default is `English`; `Auto` follows an explicit Chinese or Japanese `LANG` / `LC_ALL` / `LC_MESSAGES`, and `Custom` uses the four label fields.

### agent-memory

Open plugin settings (`/plugin` or Desktop **Plugins → Agent memory → Settings**) and fill in `Memory Hub URL`, `Instance ID`, and `User Key` (`sk-mem-...`). A searchable **Team / Expert** selector bar appears directly above the prompt box; run `/expert` to open the 4-tab governance panel (**Experts / Memory / Assets / Diagnostics & Settings**). See the [agent-memory README](plugins/agent-memory/README.md) ([中文文档](plugins/agent-memory/README.zh-CN.md)) for full configuration, 13 asset tools, and `/expert` commands.

## Development

Use the Claude Code version that matches the target host. This repository targets the Claude Desktop Code tab's bundled Claude Code 2.1.321+ function-hook API (verified on 2.1.332).

```bash
./scripts/verify.sh
# or individually:
claude plugin validate plugins/turn-timing
claude plugin test plugins/turn-timing
claude plugin validate plugins/agent-memory
claude plugin test plugins/agent-memory
```

## License

MIT. See each plugin folder for its license.
