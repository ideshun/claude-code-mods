# claude-code-mods 维护交接文档

> 交接对象：接手维护本仓库（重点：`agent-memory` 插件）的 Agent / 工程师。
> 最后更新：2026-12-21（v1.0.4 发布时）。事实均以当时代码为准，接手后请随变更同步修订。

## 1. 仓库结构与双仓关系

| 仓库 | 角色 | 说明 |
|---|---|---|
| `claude-code-mods`（本仓库） | **开发仓** | 所有插件的源码、测试、文档在这里开发。`github.com/ideshun/claude-code-mods`。每个插件位于 `plugins/<name>/`，同时携带仓库级 `marketplace.json`（远程 marketplace 用） |
| `claude-plugin-agent-memory`（本地 `~/Data/Project/claude-plugin-agent-memory`） | **镜像仓 = 本地 directory marketplace** | agent-memory 插件的发布快照 + 仓库级 `.claude-plugin/marketplace.json`。本机 Claude 从这个本地目录 marketplace 安装插件。**它应该始终是开发仓 `plugins/agent-memory/` 的忠实拷贝**（除仓库级 LICENSE/.gitignore/marketplace.json/icon 等镜像仓独有文件） |

**为什么有两套**：开发仓面向 GitHub（远程 marketplace，服务外部用户），镜像仓面向本机（directory marketplace，本机装的是本地版，可先行 beta）。两仓 **独立 git 历史**，各自提交。

## 2. agent-memory 插件架构（`plugins/agent-memory/`）

```
.claude-plugin/plugin.json   插件清单：版本号、userConfig（宿主设置界面的字段定义）
.claude-plugin/types/        宿主类型基座（claude-code 引擎 d.ts，只读，勿改）
hooks/register.tsx           入口：全部事件挂钩（session/prompt/render/ui）、初始化流程、首轮确认、飞行记录仪
hooks/config.ts              纯函数层：配置归一化、workspace 规则解析与匹配、evaluateActivation、跨身份合并、拒绝原因翻译
hooks/state.ts               $.store 持久化封装（键名常量见下）
hooks/api.ts                 Hub/Kernel HTTP API（$.http.fetch，createApiContext）
hooks/prompt.ts              注入拼装（session_context/L3/L2/L1/角标）与 L0 写回
hooks/tools.ts               15 个 am_* 工具注册（记忆/技能/Wiki/专家切换等）
hooks/ui-bar.tsx             AbovePrompt 选择器条 + Team/Expert 下拉 + 首轮确认卡渲染
hooks/ui-pane.tsx            右侧 Pane（诊断/资产/记忆/专家 4-Tab 治理面板）
hooks/i18n.ts               msg（中英双语）、truncate、truncateVisual（CJK 显示宽度截断）
hooks/local-import.ts        本地会话/技能扫描导入
agent-memory.test.tsx        harness 单测（claude-code/testing，`test(name, {options}, async ($, on) => …)`）
scripts/verify.sh（仓库级）  验证入口（见 §6）
```

**初始化关键流程**（register.tsx `session.start`）：env 读取 → workspaceKey 解析（spare 检测）→ loadPersistedState(store) → **跨身份合并**（读 `~/.claude/settings.json` 的所有 `agent-memory@*` 键的 allow/ignore 规则取并集）→ `evaluateActivation` → 恢复 selection → resolve `initReady` gate → 写 `init-done` 飞行日志 → （stale 时）启动延迟恢复。`prompt.submit/compose` 开头会 `waitForInitReady` 等初始化完成再判定，避免冷启动竞态。

**激活判定链**（config.ts `evaluateActivation`，顺序即优先级）：`.agent-memory.json enabled:false` → ignorelist → **allowlist（非空即白名单模式）** → ignoredModels → ignoreModelPatterns → requireMatchingBaseUrl。

**store 键**（`$.store`，按插件身份隔离，见 §4 双身份）：`selections-v1`（按 sessionId）、`workspace-selections-v1`（按目录）、`last-selection-v1`、`cleared-sessions-v1`、`toggles-v1`（运行时开关）、`allowed-workspaces-v1`/`ignored-workspaces-v1`（运行时规则）、`ignored-models-v1`（模型黑名单；早期版本曾误命名 `allowed-models-v1`，1.0.x 起不再读取，历史残留无害）。

## 3. 支持场景矩阵

| 宿主 | entrypoint / 判定 | UI 形态 | 行为 |
|---|---|---|---|
| Claude Desktop | `claude-desktop-3p` | Native：AbovePrompt 卡片 + $.ui.ask 原生弹窗 + Pane | 首轮 2 选项单步确认（关联已选资产并继续 / 不关联）；**spare 工作区场景见 §4.3** |
| 终端 REPL / claude -p | `cli` / `-p` 无 surface | 同上（headless -p 走 Ask-Only fail-open） | -p 下 `session.root()` 不可用 → workspaceKey 用 e.cwd |
| Orca（Bot Chat / 会话） | `orca`、`ORCA_*` env | **Ask-Only**：只渲染 $.ui.ask 弹窗 | 首轮 4 选项选择器（推荐/常用/更多/跳过）+ 分页/切团队/搜索 + 单轮状态角标 `> Agent Memory · Connected: …` |
| T3 Code 等第三方 SDK | `T3_ACP_MCP_NODE` / 非 desktop entrypoint | Ask-Only | 同 Orca |
| Bot 无交互任务 | $.ui.ask 被拒 | headless fail-open | 沿用 .agent-memory.json 固化专家或自动推荐，绝不 drop 消息 |
| 项目级固化 | — | — | 目录放 `.agent-memory.json`：`{enabled, expert/agentId, team, pickOnFirstTurn, injectMemory, writeMemory, headless}`；Git worktree 自动继承主仓库规则 |

**配置来源优先级**：`.agent-memory.json`（目录级，`enabled:true` 可豁免 allowlist）> settings.json `pluginConfigs`（宿主设置界面）> `AGENT_MEMORY_HUB_URL/USER_KEY/INSTANCE_ID` 环境变量兜底（CLI 场景 keychain 不共享时）。

## 4. 必须理解的四个机制

### 4.1 双身份体系（一切怪象的总根源）
Claude Desktop 的插件系统把 agent-memory 按 **inline 身份**加载（配置键 `agent-memory@inline`、store `agent-memory_inline-*`）；CLI / Orca 按 **marketplace 身份**加载（`agent-memory@claude-plugin-agent-memory`、store `agent-memory_claude-plugin-agent-memory-*`）。**同一台机器上两个身份并存：配置、密钥、store、（历史上）代码版本全部隔离**。后果：
- Desktop 设置界面写的 allowlist 只落 inline 键 → 1.0.4 起 `parseCrossIdentityWorkspaceRules` 在初始化时读 settings.json 把所有 `agent-memory@*` 身份的黑白名单取并集，保证任一宿主配置全局生效。
- 排查时永远先确认"这个会话是哪个身份"（看 store 写入归属 / `init-done` 日志的 cfgAllow 值）。

### 4.2 Desktop spare 备用工作区（v1.0.4 最重要的修复）
Claude Desktop 3p 的会话先在 `~/.claude/spares/spare-*` 内部工作区启动，relocate 到真实项目目录**之前**，`session.start` 的 `e.cwd` **和** `$.session.root()` 都指向 spare。allowlist 一旦非空，spare 路径永不匹配 → **Desktop 全部会话被静默拒绝（卡片不弹、无注入）**，而面板事后显示 active（relocate 后重新判定）——自相矛盾的现象全由此来。修复链：
1. `safeGetWorkspacePath`：root 命中 spare 正则 → fallback e.cwd；
2. 两者都是 spare 时标记 `workspaceKeyStale`，通过 `$.session.cwd()` 自动纠正，触发点 = init 后 1.5s/4s 定时器 + `session.attach` + `prompt.change`（打字即恢复）+ `prompt.submit/compose` + `ui.render(AbovePrompt)`；
3. 恢复后重跑激活判定并 `invalidateUi`。**此机制勿删**，删除即复现"配 allowlist 就不弹卡片"。

### 4.3 飞行记录仪（诊断首选工具）
`amDebugLog`（register.tsx）把关键事件追加到 `~/.agent-memory-debug.log`（`$.fs.read`+`write` 实现，无敏感信息）：`init-done`（初始化全量状态：entrypoint/cwd/e_cwd/stale/configured/keyHint/cfgAllow/runtimeAllow/active/reason/selection/firstTurnConfirmed）、`prompt.submit`、`ask:enter`/`ask:error`（首轮弹窗进入与被引擎拒绝的具体报错）、`render:AbovePrompt`（每次渲染判定：surface/supports/active/reason/barPicker）、`workspace-recovered`/`recover-attempt`（spare 恢复）。**任何"卡片不弹/不注入"问题先读这个文件**，正常样例（CLI 跑一次）与异常样例对照即可定位断点。

### 4.4 冷启动竞态
消息可能先于 `session.start` 初始化到达（实测 Desktop 冷启动 2 秒内可达）。`prompt.submit/compose` 以 `waitForInitReady`（initReady gate，8s 兜底超时）等待基础状态就绪，避免首轮确认被静默跳过。init 里的 `hasHistory` 分支兜底恢复被抢先的会话。

## 5. 发版规则

1. **版本号**：`MAJOR.MINOR.PATCH`（本仓插件），beta 阶段 `1.0.4-beta.N`。beta 只更新本地（mirror + marketplace/plugin update），**不推远程、不发 GitHub Release**。
2. **beta 流程**：改代码 → `./scripts/verify.sh` 全绿 → 改 `plugin.json`/`CHANGELOG.md`（及 README 如涉及行为/配置变化，中英两份）→ 开发仓 commit → 同步镜像仓（见下）→ `claude plugin marketplace update claude-plugin-agent-memory && claude plugin update agent-memory@claude-plugin-agent-memory`（"Restart to apply"= 需新会话生效）。
3. **镜像仓同步**：用 `sh scripts/sync-agent-memory-mirror.sh`（默认演练，只打印将要做的改动；加 `--apply` 才写入镜像仓；镜像仓路径用首个参数或环境变量 `MIRROR_REPO_DIR` 传入，默认同级 `../claude-plugin-agent-memory`）。脚本以开发仓 `plugins/agent-memory/` 为准同步镜像仓根（镜像仓根 = 插件目录根，注意镜像仓根**没有** register.tsx 等源文件，hooks/ 下才有），保留镜像仓独有的 `.claude-plugin/marketplace.json`、`.gitignore`、`scripts/verify.sh`（`scripts/` 目录整体排除），其余镜像仓多余文件会被删除；同步后只读校验两份 `marketplace.json` 中 agent-memory 条目的 `category` 与 `keywords`，不一致时打印 diff 并以非 0 退出。脚本不执行 `git add`/`commit`/`push`/`tag`，同步后仍需在镜像仓手工检查并提交。镜像仓 beta 期可多提交，**正式发版时 reset --soft 到上一 release 同步点，压成单次 `release: sync agent-memory vX.Y.Z`**。
4. **正式发版**：
   - `plugin.json` → 正式版本；CHANGELOG 的 beta 条目合并为正式条目；
   - 根目录 4 份 README（README.md / README.zh-CN.md / README.en.md / README.ja-JP.md）中该插件的 release 链接更新为 `[vX.Y.Z](https://github.com/ideshun/claude-code-mods/releases/tag/agent-memory-vX.Y.Z)`；
   - **commit 归类**（用户硬性要求）：`git reset --soft <上一版 release tag>` 后按语义分组重提（文件级分组即可），典型分组：大特性组 / 修复组 / UI 修复组 / `release(agent-memory): prepare vX.Y.Z docs, changelog, and manifests`；
   - push 开发仓 + `git tag agent-memory-vX.Y.Z` + push tag；
   - `gh release create agent-memory-vX.Y.Z --title "agent-memory vX.Y.Z" --notes-file <notes>`。**notes 格式有硬性惯例（对照上一版 release 逐字学习，勿直接粘贴 CHANGELOG）**：英文要点清单（每条 `**标题**：详述`，无 Added/Fixed 小节标题）→ `Verified with N agent-memory tests, M turn-timing tests, claude plugin validate --strict, TypeScript checks, and privacy scan.` → `Documentation: [README (English)](…) · [Settings & Defaults](…) · [中文文档](…) · [Changelog](…)`（链接指向**本 tag 的 blob 路径**）→ `---` 分隔线 → 中文镜像要点 → `已通过 N 项 … 测试 … 及敏感信息扫描。` → `说明文档：…`；
   - 发 release notes 前先用 `gh release view <上一版> --json body` 核对格式惯例；
   - 镜像仓单次 release commit + push（若有远程）；
   - `marketplace update` + `plugin update`，最终 `claude plugin list` 确认版本。
5. **提交信息**：`feat/fix/release(agent-memory): …`，一行说清行为而非文件。
6. **隐私红线（硬性）**：任何推送到远程或发布到 GitHub Release 的内容——代码、测试、文档、release notes——**严禁出现真实团队名 / 专家名 / 用户路径（如 `/Users/<who>/Data/Code/<业务名>`）/ 内网地址**。测试与示例一律使用虚构数据（`/Users/example/…`、`数据库团队`、`MySQL专家`、`某某公司技术平台建设项目小组` 这类）。发布前对变更文件执行：`grep -rn "<真实业务关键词>" --include="*.md" --include="*.tsx" --include="*.json" .` 清零才可推送。使用者本地 Hub 的真实团队/专家名只存在于其本机（settings/store/飞行记录仪），永远不进仓库。

## 6. 验证方式

**L1（每次改动必做）**：`/bin/sh scripts/verify.sh`（= `claude plugin validate --strict --profile directory` + `claude plugin test`（harness 单测）+ `tsc --project tsconfig.json`，轮询所有插件）。全绿标准：validate 0 warning、tsc 0 error、单测 N pass 0 fail。

**无头实机探测**（验证激活/注入/allowlist 端到端，模板）：
```sh
/bin/bash -c 'cd <白名单内目录> && "$HOME/.local/bin/claude" -p "Reply with exactly: ok" 2>&1 | tail -2'
# 期望末行: > Agent Memory · Connected: <团队> / <专家>
/bin/bash -c 'cd <白名单外目录> && …同上'   # 期望: 无 Connected 行（静默拒绝）
```
**必须用 `/bin/bash -c` 包裹**：默认 zsh 有 zsh-z 插件，非交互 shell 会报 `command not found: _zshz_realpath` 导致 `claude -p` 形似"秒退"（曾误判为环境故障）。另：本 Agent 环境的沙箱会拦截 `claude -p`（0 秒退出），需非沙箱执行。

**Desktop 场景验证**：飞行记录仪是唯一可靠观测。让使用者新开会话发一条消息，读 `~/.agent-memory-debug.log` 对照 §4.3 字段。注意 Desktop 会话加载的代码 = 最新安装版本（无独立缓存滞后），但**已运行的会话进程不会热更新**。

**类型环境限制**（改代码前必知，verify 会拦）：
- hooks 模块只能 `import` 相对路径文件和 `claude-code`，**不能 import `node:*`**（曾踩：fs）；
- `$` 只能传给**顶层 function 声明或本文件 import**，不能传局部闭包（validate 报 "not a function declared at the top of this file"）；
- 无 DOM/node 全局类型，需要 `setTimeout` 时已有 `types/timers.d.ts` 声明（勿删）；
- 写文件用宿主 `$.fs.write(path, text)`（覆盖语义，追加需先 `$.fs.read`）；`fs.read/exists/list` 同族。

## 7. 排查 Playbook（现象 → 定位）

| 现象 | 第一跳 | 说明 |
|---|---|---|
| Desktop 卡片不弹 / 不注入 | 读 `~/.agent-memory-debug.log` 最新 `init-done` | `active:false` + `reason:workspace-not-allowed:<spare>` → spare 恢复未触发（查 `recover-attempt` 缺失原因）；`reason:workspace-not-allowed:<真实目录>` → allowlist 规则问题；`configured:false` → userKey（Desktop 设置界面重新粘贴保存）；无 `ask:enter` 但发了消息 → 冷启动竞态（gate 应拦截，查 init-done 时间与 prompt.submit 时间差） |
| 配置了 allowlist 后"所有目录都不弹" | 检查规则解析 | 全角逗号/顿号/全角分号/引号已容错；仍要确认规则写法（`dir/*` 现已匹配根目录） |
| Desktop 配置对 Orca/终端不生效 | 双身份 | Desktop 写 `agent-memory@inline` 键，marketplace 身份读自己的键；1.0.4+ 有跨身份合并，先确认两边版本 ≥1.0.4 |
| CLI 正常、Desktop 异常（或相反） | 对比两侧 `init-done` 日志 | 差异字段（cfgAllow/model/entrypoint）即线索；CLI 探测见 §6 |
| Orca/SDK 宿主首轮弹窗异常 | `ask:error` 日志 | `$.ui.ask` 被拒时 Ask-Only 走 4 选项卡片、headless fail-open，不 drop 消息 |
| 卡片按钮被挤出 | ui-bar.tsx 截断预算 | Team/Expert 触发器用 `truncateVisual`（CJK 按 2 宽度）；新场景按显示宽度调预算 |
| `claude -p` 秒退无输出 | zsh-z / 沙箱 | 见 §6 |
| 面板显示 active 但卡片不弹 | spare 机制 | 见 §4.2；面板判定发生在 relocate 后，卡片判定发生在 init 时，两者时点不同 |

## 8. 已知遗留与注意

- `~/.claude/settings.json` 的 `agent-memory@inline` 键里有 `matchModelEndpoint: true` 等 0.1.x 时代字段：1.0.x 代码不读取，**无害但勿仿其语义**；旧 store 键 `allowed-models-v1` 同理。
- Desktop 插件管理界面显示的版本号来自 marketplace 元数据，与运行代码一致（每次新会话进程取最新安装）；"Restart to apply" 提示指需新开会话。
- GitHub 远程 marketplace（仓库根 `.claude-plugin/marketplace.json`）与本地镜像仓是两个安装通道，发版时两者都要顾及（远程用户靠 push + GitHub Release）。
- 用户硬性偏好：发版 commit 必须归类合并；beta 不推远程；正式版才 push + GitHub Release。

## 9. turn-timing 插件（`plugins/turn-timing/`）

与 agent-memory 完全独立（无共享脚本/类型/代码依赖），仅共用仓库级 `scripts/verify.sh` 与 `.agents/` 规则。

### 9.1 结构与入口

```
plugins/turn-timing/
.claude-plugin/plugin.json   清单与版本号（当前 0.1.5）；9 个 userConfig 字段
.claude-plugin/icon.png      插件图标（当前 plugin.json 未引用 icon 字段）
hooks/hooks.json             只声明 modules: ["./register.tsx"]
hooks/register.tsx           入口：全部 hook（session.start, turn.start, session.end,
                             session.append{response}, turn.step, tool.call, turn.complete,
                             ui.render{AssistantMessage}）
hooks/history.ts             历史持久化（文件存储、旧 store 键迁移、maxSessions/maxTurns 裁剪）
types/index.d.ts             Timing / TimingRow 与 PluginState['turn-timing'].rows 声明
turn-timing.test.tsx         harness 单测（36 项）
tsconfig.json                extends 宿主生成的 .claude-plugin/types/tsconfig.json
README.md / README.zh-CN.md / README.en.md / README.ja-JP.md   使用与配置文档
assets/effect.png            效果截图
LICENSE
```

**无自定义斜杠命令、无技能、无 MCP 工具**，纯 hooks 插件。

- **功能**：每次主会话回复完成后，在最终 `AssistantMessage` 文本块末尾追加一行耗时（总耗时/思考/回答/工具；`showTokens` 开启且有 usage 时再拼总量/输入/缓存命中%/输出）；仅展示，不进 transcript 与模型上下文；子代理轮次忽略。
- **测量**：`turn.complete.durationMs` 为总耗时；`turn.step` 流式 chunk 区分思考/回答；`tool.call` 计工具墙钟时间（并发只算一次）；历史行按 message id 绑定渲染块，无 id 时用唯一文本匹配，歧义则不给该块加行。
- **配置**（`plugin.json` 的 `userConfig`）：`language`（`Auto`/`中文`/`English`/`日本語`/`Custom`，默认 `English`，兼容旧值 `auto`/`zh-CN`/`en`/`ja-JP`/`custom`；`Auto` 读 `LC_ALL`/`LC_MESSAGES`/`LANG`）、`showTokens`（默认 `true`）、`prefix`、`totalLabel`、`thinkingLabel`、`respondingLabel`、`toolsLabel`、`maxSessions`（默认 `"20"`，`0` = 不限）、`maxTurns`（默认 `"50"`，`0` = 不限）。仅 `Custom` 且四个标签都非空时使用自定义标签。
- **历史存储**：每条完成回复一行 JSON，位于 `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/turn-timing/history/<encodeURIComponent(sessionId)>=<encodeURIComponent(turnId)>.json`；`/clear` 清空当前会话；旧 `$.store` 键 `history-v1:<sessionId>` 首次读取时迁移。回答超过 1,000,000 字符时只保留计时与 message id（不存正文）；宿主无 unlink，裁剪靠写空文件。实时行状态在 `$.store` 的 `turn-timing.rows`（`shape: 'rows-10'`）。
- **与 agent-memory 的关系**：仅共用仓库根 `scripts/verify.sh`、`.agents/` 规则与各自路径下宿主生成的 `.claude-plugin/types/`（git 忽略、不入库）。turn-timing 只存在于开发仓 `plugins/turn-timing/`，**镜像仓 `claude-plugin-agent-memory` 不含 turn-timing**；本机从 `claude-code-mods` marketplace 安装（缓存位于 `$HOME/.claude/plugins/cache/claude-code-mods/turn-timing/<version>/`）。

### 9.2 验证方式

- **全量**：本仓根目录 `./scripts/verify.sh`（可用 `CLAUDE_BIN`/`TSC_BIN` 覆盖二进制）。2026-12-21 实测（Claude Code 2.1.347）：turn-timing `validate --strict --profile directory` 通过、`36 pass 0 fail`、`tsc` 0 error；agent-memory `55 pass 0 fail`；脚本退出码 0。
- **单独验证**：
```sh
claude plugin validate --strict --profile directory plugins/turn-timing
claude plugin test plugins/turn-timing
tsc --project plugins/turn-timing/tsconfig.json
```
- **测试独立**：`turn-timing.test.tsx` 只依赖宿主 `claude-code/testing` harness，不依赖 agent-memory；覆盖逐回复绑定、进行中不显示、中断/子代理、并发与串行工具计时、语言优先级、Token 统计、渲染追踪、历史持久化/裁剪/迁移等 36 项。
- **类型前置**：`tsconfig.json` `extends ./.claude-plugin/types/tsconfig.json`，该目录由宿主引擎在从本地目录加载插件时生成（本机当前文件首行为 `// Written by Claude Code 2.1.317.`），不入库；`claude plugin validate` / `claude plugin test` 不会生成它（实测），缺失时 `tsc` 报 TS5083 + 一串 TS2307。
- **Desktop 实机验收**（单测不能替代）：README 要求先递增版本号与 tag、从干净 marketplace 检出安装候选版本，在**新开的 Desktop 会话**连续验证两轮回复，并在 `update`/重装后重复验证。注：插件 README 中 `./scripts/verify.sh <已安装目录>` 的写法当前仓库脚本不读取位置参数，实际以脚本源码为准。

### 9.3 发版注意事项

**版本号与元数据位置（逐个列出，当前值 0.1.5）**：

| 文件 | 当前值 / 说明 |
|---|---|
| `plugins/turn-timing/.claude-plugin/plugin.json` | `"version": "0.1.5"`（唯一版本号来源） |
| 根 `README.md`（第 25 行）、`README.zh-CN.md`（23）、`README.en.md`（23）、`README.ja-JP.md`（23） | Plugins 表 Release 直链，当前均指 `.../releases/tag/turn-timing-v0.1.5` |
| `.claude-plugin/marketplace.json` | turn-timing 条目无 `version` 字段（`source: ./plugins/turn-timing`）；仅描述/关键词变化时同步 |
| `plugins/turn-timing/README*.md`（4 份） | 正文不含版本号；行为/配置变化时 4 份同步 |
| CHANGELOG | turn-timing **没有**独立 CHANGELOG（仓库唯一的 `CHANGELOG.md` 是 `plugins/agent-memory/CHANGELOG.md`，属于 agent-memory） |

**Tag 与 Release**：命名 `<plugin>-v<version>` → `turn-timing-vX.Y.Z`（与 `agent-memory-vX.Y.Z` 同规则；规范要求带注释 tag，注意历史上 `v0.1.2`/`v0.1.3`/`v0.1.5` 为轻量 tag），标题 `turn-timing vX.Y.Z`，正文遵循 `.agents/rules/versioning-and-release.md` 的中英双语 + `---` 分隔格式，验证行如 `Verified with 55 agent-memory tests, 36 turn-timing tests, …`（以当次实测数为准）。镜像仓不涉及 turn-timing。

**当前 0.1.5 与游离 tag `turn-timing-v0.2.0` 的关系（接手必读）**：
- 本地有带注释 tag `turn-timing-v0.2.0`，指向孤立提交 `d2346ec`（2026-11-07，无父提交的历史根，与 main **无 merge-base**，不在 main 上，未推远程）。该提交是 turn-timing 早期一次被放弃的重写：`plugin.json` 写着 `0.2.0`，配置只有 `language`（`zh-CN`/`en`/`ja-JP`/`custom`）等 6 项，渲染挂在收起态 `ToolGroup` 活动摘要上，仅 6 个测试；与当前 0.1.x 线无继承关系，**不是已发布功能**。
- 主干最新仍是 `0.1.5`（tag `turn-timing-v0.1.5` 在 main 上）。另：`turn-timing-v0.1.0`/`v0.1.1` 也指向其他历史重写留下的孤立根提交，`v0.1.2` 起才在 main 祖先链上。
- 误判风险：`git tag -l 'turn-timing-*' | sort -V | tail -1` 或遍历 tag 会读到 `0.2.0` 误以为已发版；`git push --tags` 会把游离 tag 推上远程；`git log <tag>..main` 因无共同祖先会把整个 main 历史算成差异。`git describe` 从 main 不经过该 tag，发版脚本以 `plugin.json` 为准。
- 处理：版本以 `plugins/turn-timing/.claude-plugin/plugin.json` 为准；发版前检查 `git tag -l 'turn-timing-*'`，不要盲目 `git push --tags`。**主人已于 2026-12-21 拍板：有意保留该游离 tag**——它指向孤立根提交 `d2346ec`（早期被放弃的重写，`plugin.json` 为 `0.2.0`，从未发布）；**不得删除、移动或重打**；不要执行 `git push --tags`（会把 `0.2.0` 占上远程，影响将来真正的 `0.2.0`）；不要用最高 tag 推断当前版本（当前已发布版本是 `0.1.5`）。

**发版前必须确认**：`./scripts/verify.sh` 全绿；升级 `plugin.json` 版本；同步根 4 份 README 的 Release 直链；确认新 tag 不与现有 tag（尤其 `turn-timing-v0.2.0`）冲突；按 README 做干净 marketplace 检出 + 新 Desktop 会话两轮实机验收；隐私扫描（无真实团队/专家名、私网 IP、真实用户路径）；tag 与 Release 格式对齐上一版。
