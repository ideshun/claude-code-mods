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
3. **镜像仓同步**：把 `plugins/agent-memory/` 的改动文件 cp 到镜像仓对应路径（镜像仓根 = 插件目录根；注意镜像仓根**没有** register.tsx 等源文件，hooks/ 下才有）。镜像仓 beta 期可多提交，**正式发版时 reset --soft 到上一 release 同步点，压成单次 `release: sync agent-memory vX.Y.Z`**。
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
6. **隐私红线（硬性）**：任何推送到远程或发布到 GitHub Release 的内容——代码、测试、文档、release notes——**严禁出现真实团队名 / 专家名 / 用户路径（如 `/Users/<who>/Data/Code/<业务名>`）/ 内网地址**。测试与示例一律使用虚构数据（`/Users/dev/…`、`数据库团队`、`MySQL专家`、`某某公司技术平台建设项目小组` 这类）。发布前对变更文件执行：`grep -rn "<真实业务关键词>" --include="*.md" --include="*.tsx" --include="*.json" .` 清零才可推送。使用者本地 Hub 的真实团队/专家名只存在于其本机（settings/store/飞行记录仪），永远不进仓库。

## 6. 验证方式

**L1（每次改动必做）**：`/bin/sh scripts/verify.sh`（= `claude plugin validate --strict --profile directory` + `claude plugin test`（harness 单测）+ `tsc --project tsconfig.json`，轮询所有插件）。全绿标准：validate 0 warning、tsc 0 error、单测 N pass 0 fail。

**无头实机探测**（验证激活/注入/allowlist 端到端，模板）：
```sh
/bin/bash -c 'cd <白名单内目录> && /Users/deshun/.local/bin/claude -p "Reply with exactly: ok" 2>&1 | tail -2'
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
