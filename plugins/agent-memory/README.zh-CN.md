# agent-memory

面向 **Claude Code**（Desktop 桌面端、Terminal CLI 及 Orca / T3 Code 等 Agent SDK 聊天宿主）的 **腾讯 Agent Memory** 直连插件，提供输入框上方搜索直选**团队 / 专家 / 任务**、全新会话原生就地确认（及面向无卡片宿主的 4 选项交互式专家选择器）、`.agent-memory.json` 项目/Bot 固化与 Git worktree 自动继承、首轮无感全量记忆与资产目录注入、15 个内置工具、4-Tab 治理面板与本地 Claude Code 资产一键导入。

[English README](./README.md) · [变更日志](./CHANGELOG.md)

## 核心特性

相比传统走 `MemoryProxy (:8096)` + 代理侧分页提问的方式，本插件基于 Claude Code 原生函数钩子 API 直连自部署的 **Hub (`:8125`)**、**Kernel (`:8420`)** 与 **Knowledge (`:8424`，自动发现)** 服务：

- **输入框正上方直选团队与专家（`AbovePrompt`）**：
  - 点击团队或专家展开**头部与搜索框固顶、内部列表滚轮/翻页滚动**的下拉面板，支持多词模糊搜索（名称 / 简介 / ID）、回车直选首项、跨团队命中与一键「不使用专家」。
  - **按项目目录自动匹配与记忆（`projectAutoMatch`）**：首次打开某项目目录时自动按目录名匹配本人名下专家，并记住该目录的手动选择。
  - **服务端默认专家同步（`useServerDefault`）**：支持自动同步 `user-session-default/get`，并支持通过 `/expert lock` / `/expert unlock` 或面板一键锁定/解除账号默认专家。
- **全新会话单步就地确认（`pickOnFirstTurn`）与无卡片宿主交互选择器**：
  - 在 **Claude Desktop / 终端 TUI** 的**全新空白会话**发送首条消息时，自动在下方展开完整可搜索专家列表，同时通过原生 `$.ui.ask` 就地弹出两项确认（0 模型 Token 消耗）：**关联已选资产并继续** 或 **不关联（普通会话）**（选择后自动隐藏本会话卡片，随时可通过 `/expert` 重新启用）——**无 `Prompt blocked by a hook` 提示、消息不会重复发送，首轮即注入专家画像与记忆，且完整保留原生 `@文件/@目录` 与附件**。
  - 在 **Orca / T3 Code 等 Ask-Only Agent SDK 宿主**（不渲染 `AbovePrompt` / `Pane`）中，自动切换为 4 选项 `$.ui.ask` 选择器（**推荐专家** / **常用专家** / **更多专家（列表 / 切团队 / 搜索）** / **不关联**），支持原地分页、跨团队关键词检索、目录拉取异常一键重试（**Retry / Skip**）以及首轮/切换专家时的单次极简状态角标（`> Agent Memory · 已关联/已切换：...`，写回 `L0` 时自动剥离）。
  - 已有历史消息的恢复会话自动跳过首次确认。
- **项目 / Bot 级 `.agent-memory.json` 固化与 Git worktree 自动继承**：
  - 支持在项目根目录或 Orca Bot 目录放置 `.agent-memory.json`，固化 `agentId` / `expert` 并独立控制 `enabled` / `pickOnFirstTurn` / `injectMemory` / `writeMemory` / `headless`；Git worktree 会话自动识别主仓库路径并继承白名单与 `.agent-memory.json`。
  - 支持通过 `AGENT_MEMORY_HUB_URL`、`AGENT_MEMORY_USER_KEY`、`AGENT_MEMORY_INSTANCE_ID` 环境变量兜底鉴权，适配无法共享桌面端 Keychain 的无头 CLI / Bot 场景。兜底只在设置里未录入 User Key 时生效，设置里已录入的值优先；环境变量必须对目标宿主的进程可见，由 Orca 等宿主启动的会话不一定会读取 shell 配置文件（如 `~/.zshrc`）里导出的变量。
- **工作空间启用 / 忽略清单（黑白名单）**：
  - 支持通过插件设置（`allowedWorkspaces` / `ignoredWorkspaces`）、侧边面板「诊断与开关」目录选择器或 `/expert allow` / `/expert ignore-dir` 按目录/路径/通配符精细控制是否启用 Memory Hub 与显示卡片；忽略清单始终优先于启用清单。
  - 解析容错：自动识别全角分隔符（`，`、`、`、`；`）与成对引号；`dir/*` 同时匹配 `dir` 根目录及其子目录；任一安装身份（Claude Desktop 的 `agent-memory@inline`、CLI / Orca 的 marketplace 身份）下配置的规则会自动合并、在所有宿主下一致生效。
- **首轮即生效的多层记忆与资产上下文注入**：
  - 自动注入 `<session_context>`（团队、专家、当前 `[Task]`）、`L3` 核心人设、`L2` 场景索引、最多 2 个只读**借用共享记忆**（`<borrowed_memory>`）、**Wiki & Code-Graph 静态目录**（`<knowledge_tools>`）、绑定 **Skills 目录**（`<agent-memory-skills>`）及可选**资产自评反思引导**（`<asset_reflection>`）。
  - 每轮通过隐藏上下文通道（`e.context`）动态召回 `L1`（及可选 `L0`）记忆，不污染聊天气泡、不破坏 Prompt Cache；首轮未触发 `prompt.compose` 时也会立即在 `prompt.submit` 注入专家画像，`/compact` 压缩后自动重注。
- **15 个内置资产与专家工具（`enableTools`）**：
  - 新增 `am_expert_list` / `am_expert_switch`，在无顶部卡片的聊天宿主中可直接通过自然语言列出或切换专家；并完整覆盖知识库/代码图谱查询与 Wiki 写入、记忆检索/更新/删除、云端技能检索/读取/资源文件/提炼/创建/补丁；严格遵循 Hub 绑定范围（`respectBindings`），绝不向 Knowledge 服务泄漏 `userKey`；高风险写操作由 `allowSkillWrite` / `allowWikiWrite` 默认关闭门控。
- **4-Tab 侧边交互面板（`Pane`）**：
  - **专家**：团队与专家搜索切换、Task 任务上下文绑定与快速新建、快捷操作（`同步资产`、`提炼技能`、`设为/解除默认`、`改Prompt`）。
  - **记忆**：`L0–L3` Markdown 卡片浏览、自有/借用共享记忆源切换、`全部 / 24h / 7d / 30d` 时间范围过滤、语义检索、`L1/L2/L3` 内联编辑、`L0/L1` 二次确认删除、记忆提炼日志观测。
  - **资产**：团队 Wiki 与 Code-Graph 绑定/解绑、Code-Graph 一键重新索引（`Sync`）、云端 Skills 列表与会话提炼、团队共享记忆借用/解绑、**本地 `.claude/skills` 与最近 JSONL 会话扫描导入**。
  - **诊断与开关**：Hub / Kernel / Knowledge 三服务健康检测、Hub 多实例发现、工作空间启用/忽略清单目录选择器、模型黑名单管理、MemoryProxy 冲突告警与全部运行时开关。
- **异步 L0 写回与技能自学习**：
  - 每轮结束后异步写回 L0 对话记忆（`writeMemory` 默认开启，最小长度阈值 `writeMinChars` 默认 `5`，设 `0` 不限制；短确认指令如「开始实施」若产生了实质工具调用或 `>= 80` 字回复仍会自动写回）；可选开启 `skillLearning` 归档完整工具调用轨迹用于技能提炼。

## 安装

在 Claude Code 终端会话中执行：

```bash
/plugin marketplace add ideshun/claude-code-mods
/plugin install agent-memory@claude-code-mods
```

后续更新：

```bash
/plugin marketplace update claude-code-mods
/plugin update agent-memory@claude-code-mods
```

本地开发加载：

```bash
claude --plugin-dir /path/to/claude-code-mods/plugins/agent-memory
```

## 设置与配置项说明

### 如何配置

1. **Claude Desktop 桌面端**：进入 **Plugins → Agent memory → Settings**，填写 `Memory Hub URL`、`Instance ID` 和 `User Key`，点击 **Save** 保存。
2. **Terminal CLI 终端**：在会话内执行 `/plugin`，选择 `agent-memory@claude-code-mods` 进行设置。
3. **手动编辑 `~/.claude/settings.json`（非敏感项）**：可在 `pluginConfigs["agent-memory@claude-code-mods"].options` 中配置非敏感选项；`userKey` 标记为 `sensitive: true`，建议始终在插件设置界面填写以存入系统安全存储。User Key 按**安装身份**分别保存，更换 marketplace、重新安装或更换安装来源之后，需要在新安装上重新录入一次。桌面版（`agent-memory@inline`）与 CLI / Orca 的 marketplace 安装是两个安装身份，密钥互不共享。因为密钥保存在系统安全存储里，`~/.claude/settings.json` 中该安装的 `userKey` 一直是空字符串，这是正常的，不能据此判断密钥是否已录入；是否已录入以 `/plugin` 设置页为准。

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
        "language": "中文"
      }
    }
  }
}
```

> **最小必填项**：只需填写 `hubUrl` 和 `userKey` 即可启用插件；任一留空时插件静默待机，不发起任何网络请求。
>
> **静态设置 vs. 运行时开关**：在桌面端 Settings 修改并保存的选项会在新建会话（或宿主触发配置热重载）时生效；下表标注 **支持面板即时切换** 的 13 个开关，也可在右侧面板「诊断与开关」Tab 中实时开关，无需重启会话且会自动持久化。

### 1. 连接与认证

| 配置键 | Settings 界面名称 | 类型 / 取值范围 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `hubUrl` | Memory Hub URL | string（URL） | `""` | **必填。** Agent Memory Panel / Hub 基础地址（如 `http://127.0.0.1:8125`）。支持直接粘贴带 `#/team/...` 路由的浏览器地址，会自动清洗 hash 与末尾斜杠。 |
| `instanceId` | Instance ID | string | `"default"` | 实例 ID，通过请求头 `X-Tdai-Service-Id` 传递。 |
| `userKey` | User Key | sensitive string | `""` | **必填。** 业务用户密钥（`sk-mem-...`），存入安全存储并通过 `X-Tdai-User-Key` 传递；绝不会发送给 Knowledge 服务。 |
| `kernelUrl` | Kernel API URL | string（URL） | `""` | 可选 MemoryCore Kernel 地址（如 `http://127.0.0.1:8420`）。留空时默认按 `hubUrl` 主机名 + `:8420` 自动推断；Knowledge 服务（`:8424`）由 Hub 自动发现。 |

### 2. 专家选择与会话行为

| 配置键 | Settings 界面名称 | 类型 / 取值范围 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `defaultAgentId` | Default Agent ID | string | `""` | 可选本地兜底专家 ID，仅在服务端未设置默认专家时生效。 |
| `useServerDefault` | Use Agent Memory default expert | boolean *（支持面板即时切换）* | `true` | 开启时，新建会话优先同步 Agent Memory 服务端默认专家（`user-session-default/get`，若项目目录已命中则优先目录匹配）；关闭时优先沿用本地上次手动选择的专家，未选过再回退到服务端默认。 |
| `projectAutoMatch` | Auto-bind & match expert per project directory | boolean *（支持面板即时切换）* | `true` | 按工作区目录记住上次手动选择的专家；首次进入某项目目录时，自动用目录名匹配本人名下专家的名称与简介，未命中再回退到默认专家。 |
| `pickOnFirstTurn` | Confirm team assets on first turn | boolean *（支持面板即时切换）* | `true` | 在**全新空白会话**发送首条消息时，自动展开下方专家搜索列表并通过原生 `$.ui.ask` 单步就地询问（0 Token 消耗；宿主不支持时回退到上方确认条）：**关联已选资产并继续** 或 **不关联（普通会话）**（跳过后自动隐藏本会话卡片）。已有历史消息的恢复会话自动跳过。 |
| `autoSelectExpert` | Auto-select fallback expert | boolean | `true` | 当无服务端默认、无项目匹配且无本地历史记录时，自动选入首个本人名下可用专家。 |

> **新会话默认专家优先级**：
> 1. 当前会话已保存绑定（恢复历史会话）→
> 2. 项目目录记忆选择 / 目录名自动匹配（开启 `projectAutoMatch` 时）→
> 3. 服务端默认专家（`useServerDefault = true`）或本地上次选择（`useServerDefault = false`，未选过则回退服务端默认）→
> 4. `defaultAgentId` →
> 5. 首个本人名下可用专家（开启 `autoSelectExpert` 时）。
>
> 默认仅可选择属于当前 `userKey` 名下（`owner_user_id` 匹配）的专家；开启 `loadTeamSharedExperts` 后还包含团队共享专家，队友的私密专家始终隐藏。

### 3. 记忆召回与上下文注入

| 配置键 | Settings 界面名称 | 类型 / 取值范围 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `injectMemory` | Inject recalled memories | boolean *（支持面板即时切换）* | `true` | 记忆与专家上下文注入总开关；关闭后不再向模型注入人设、记忆与资产目录。 |
| `layers` | Pre-injected layers | string（`L0,L1,L2,L3`） | `"L3,L2,L1"` | 启用的记忆层级（逗号或空格分隔）。`L3`（核心人设）与 `L2`（场景索引）注入系统上下文，`L1`（及可选 `L0`）在每轮按问题动态召回。 |
| `topK` | Max memories per layer | 整数字符串（`1–10`） | `"4"` | 每层最大召回条数（超出范围会自动限制在 `1–10`）。 |
| `skillIndex` | Inject bound skill catalogue | boolean | `true` | 随记忆一并注入专家绑定的云端技能目录（`<agent-memory-skills>`）。 |
| `knowledgeIndex` | Pre-inject Wiki & Code-Graph catalogue | boolean *（支持面板即时切换）* | `true` | 在系统上下文中预注入专家绑定的 Wiki 与 Code-Graph 静态目录摘要（`<knowledge_tools>`）。 |
| `includeBorrowedMemories` | Include borrowed shared memories | boolean *（支持面板即时切换）* | `true` | 在 `L3/L2/L1` 召回时，合并最多 2 个借用的团队共享记忆（只读，输出于 `<borrowed_memory>`）。 |
| `loadTeamSharedExperts` | Load team-shared experts | boolean | `false` | 是否在专家列表中包含队友创建的团队共享（visibility=team）专家。默认关闭；注意当前 Hub 记忆数据面仅专家 owner 可读写，共享专家仅提供名称与简介。 |

### 4. 资产工具与安全写门控

| 配置键 | Settings 界面名称 | 类型 / 取值范围 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `enableTools` | Register asset tools | boolean | `true` | 是否注册 15 个内置专家 / 知识 / 记忆 / 技能工具（`am_*`）；修改后需新开会话生效。 |
| `respectBindings` | Respect Hub asset bindings | boolean | `true` | 严格限制 Wiki、Code-Graph 与 Skill 工具仅可访问 Hub 中绑定给当前专家的资产。 |
| `allowSkillWrite` | Allow model to create/patch cloud skills | boolean *（支持面板即时切换）* | `false` | 高风险写门控，默认关闭；开启后允许模型调用 `am_skill_create`、`am_skill_patch`、`am_skill_files_write`。 |
| `allowWikiWrite` | Allow model to write team Wiki docs | boolean *（支持面板即时切换）* | `false` | 高风险写门控，默认关闭；开启后允许模型调用 `am_wiki_write` 向绑定团队 Wiki 写入并入库 Markdown。 |
| `assetReflection` | Asset reflection mode (evaluation) | boolean *（支持面板即时切换）* | `false` | 资产自评反思模式：注入 `<asset_reflection>` 要求模型在回复末尾简述命中的有效云端资产；也可用 `/expert reflect on|off` 切换。 |

### 5. 记忆写回与技能学习

| 配置键 | Settings 界面名称 | 类型 / 取值范围 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `writeMemory` | Write turns back to memory | boolean *（支持面板即时切换）* | `true` | 每轮完成后异步将对话写回当前专家的 `L0` 记忆（`chat-memory/import`）。 |
| `writeMinChars` | Write-back minimum characters | 整数字符串（`0–500`） | `"5"` | 触发 `L0` 写回的用户消息最小字数阈值（过滤 `hi`、`好的` 等短寒暄；若该轮产生了实质工具调用或 `>= 80` 字回复仍会保留写回）；设为 `"0"` 表示不限制长度。 |
| `writeAssistant` | Include assistant reply in write-back | boolean | `true` | `L0` 写回时同时保存助手最终回复，与用户提问配对存储。 |
| `skillLearning` | Enable skill learning | boolean *（支持面板即时切换）* | `false` | 每轮完成后按会话串行归档用户提问、工具调用/结果与助手回复至 `/v3/skill/conversation/add`，用于云端技能抽取。 |

### 6. 界面、工作空间/模型过滤与性能

| 配置键 | Settings 界面名称 | 类型 / 取值范围 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `showSelectorBar` | Show selector bar above prompt | boolean *（支持面板即时切换）* | `true` | 是否在输入框正上方展示团队 / 专家选择栏（`AbovePrompt`）。 |
| `allowedWorkspaces` | Enabled workspaces / directories (allowlist) | string（`,` / `;` / 换行 / 全角 `，` `、` `；` 分隔） | `""` | 工作空间启用清单（白名单），支持绝对路径（自动覆盖子目录）、`~/`、目录名与通配符（如 `fe-*`、`dir/*` 同时匹配 `dir` 根目录）；成对引号自动剥离。留空默认全部工作空间启用；配置后仅匹配目录走 Memory Hub 并显示卡片。可在侧边面板实时增删。 |
| `ignoredWorkspaces` | Ignored workspaces / directories (blocklist) | string（`,` / `;` / 换行 / 全角 `，` `、` `；` 分隔） | `""` | 工作空间忽略清单（黑名单），命中目录完全停用（不请求 Hub、不注入、不写回、不显示卡片）。**始终优先于启用清单**；可在侧边面板实时增删。 |
| `ignoreModelPatterns` | Ignored models (blacklist) | string（`,` / `;` / 换行分隔） | `""` | 模型黑名单（支持模型 ID、前缀如 `deepseek/`、`auto/` 或标签关键词）。留空默认对所有模型生效；也可通过 `/expert ignore` 按单个模型快速屏蔽。 |
| `requireMatchingBaseUrl` | Require ANTHROPIC_BASE_URL domain match (direct mode) | boolean *（支持面板即时切换）* | `false` | 可选直连域名校验：当 `ANTHROPIC_BASE_URL` 为非本机地址且域名与 `hubUrl` 不一致时自动隐藏插件；经本机网关（`127.0.0.1` / `localhost`）代理时自动回退到黑名单策略。 |
| `language` | Language | `"Auto"` \| `"中文"` \| `"English"` | `"Auto"` | 顶栏、侧边面板与命令输出语言。`Auto` 读取 `LC_ALL` / `LC_MESSAGES` / `LANG`（macOS 桌面端未带 `zh` 环境变量时默认英文，可手动固定为 `中文`）。 |
| `timeoutMs` | Request timeout (ms) | 整数字符串（`1000–8000`） | `"5000"` | 单次 HTTP 请求超时毫秒数（上限钳制为 `8000`，确保严格低于 Claude Code 的 10 秒钩子预算）。 |
| `refreshMs` | List cache TTL (ms) | 整数字符串（`5000–600000`） | `"10000"` | 团队与专家列表的内存缓存时长毫秒数（`5000–600000`）；点顶栏「刷新」或执行 `/expert sync` 可立即强制刷新。 |

## 15 个内置资产与专家工具

| 类别 | 工具名 | 说明 / 门控 |
| --- | --- | --- |
| 专家切换 | `am_expert_list` | 列出可见团队、本人名下专家及当前会话绑定（适配 Orca / T3 Code / 无头宿主） |
| 专家切换 | `am_expert_switch` | 会话中途切换或解除（`"none"`）当前专家，并立即返回新专家 `<session_context>` |
| 知识与代码图谱 | `am_knowledge_resources` | 列出当前专家绑定的 Wiki 与 Code-Graph 资源 |
| 知识与代码图谱 | `am_knowledge_call` | 调用 Wiki 检索/读取或 Code-Graph 图谱查询（不传递 `userKey`） |
| 知识与代码图谱 | `am_wiki_write` | 需开启 `allowWikiWrite`；向绑定 Wiki 写入并入库 Markdown |
| 记忆治理 | `am_memory_search` | 语义检索 `L0/L1/L2/L3`（含借用记忆），或按路径读取 `L2` 场景文件 |
| 记忆治理 | `am_memory_update` | 更新 `L1` / `L2` / `L3` 记忆内容 |
| 记忆治理 | `am_memory_delete` | 删除指定 `L0` 或 `L1` 记忆条目 |
| 云端技能 | `am_skill_search` | 检索绑定云端技能 |
| 云端技能 | `am_skill_read` | 读取指定技能的完整 `SKILL.md` 正文 |
| 云端技能 | `am_skill_files_read` | 列出或读取技能目录内的参考文件/脚本 |
| 云端技能 | `am_skill_extract` | 基于当前会话记录立即触发技能提炼 |
| 云端技能 | `am_skill_create` | 需开启 `allowSkillWrite`；新建云端技能 |
| 云端技能 | `am_skill_patch` | 需开启 `allowSkillWrite`；修补/迭代现有云端技能 |
| 云端技能 | `am_skill_files_write` | 需开启 `allowSkillWrite`；写入技能附属资源文件 |

## `/expert` 快捷命令

| 命令 | 说明 |
| --- | --- |
| `/expert` | 打开 4-Tab Agent Memory 侧边面板 |
| `/expert list` | 列出可见团队与本人名下专家 |
| `/expert use <名称或ID>` | 切换当前会话专家 |
| `/expert clear` | 取消关联当前会话专家并隐藏本会话卡片（进入普通会话） |
| `/expert sync` | 强制刷新团队、专家、绑定关系、Task 与画像缓存 |
| `/expert task [list \| use <id> \| clear \| new <标题> [\| 描述] \| done [id]]` | 查看、绑定、新建或完成 Task 任务上下文 |
| `/expert create-skill [提示]` | 按当前会话近期对话立即提炼云端技能 |
| `/expert lock` / `/expert unlock` | 锁定或解除账号级服务端默认专家（`user-session-default`） |
| `/expert prompt [show \| set <内容> \| desc <简介>]` | 查看或在线修改当前专家的 Prompt / 简介 |
| `/expert import-local [list \| skills \| sessions \| all]` | 扫描并导入本地 `.claude/skills` 与近期 JSONL 会话 |
| `/expert reflect [on \| off]` | 开关资产自评反思模式（`<asset_reflection>`） |
| `/expert workspace` | 查看当前工作空间启用状态及启用/忽略清单 |
| `/expert allow [目录或模式]` / `/expert unallow [目录\|all]` | 将目录或通配符加入/移出运行时启用清单（白名单） |
| `/expert ignore-dir [目录或模式]` / `/expert unignore-dir [目录\|all]` | 将目录或通配符加入/移出运行时忽略清单（黑名单） |
| `/expert ignore [show \| add \| remove]` | 管理模型黑名单（按模型隐藏插件） |
| `/expert status` | 检测 Hub / Kernel / Knowledge 连通性并查看当前专家、任务与绑定摘要 |
| `/expert help` | 显示完整命令帮助 |

## 常见问题

- **Claude Desktop 正常，但 Orca / T3 Code / 终端 CLI 新开会话时不弹出专家选择、也不注入记忆**：这些宿主使用 marketplace 安装身份，其 User Key 为空。常见诱因是更换了 marketplace 或重新安装了插件；`userKey` 是敏感项，宿主把它保存在系统安全存储中并按安装身份分别保存，不会随旧安装迁移，也不写入 `settings.json`。
  - **确认方法**：在终端执行以下命令，查看插件飞行记录仪日志中该宿主最近一次会话初始化的结果（以 Orca 为例）：

    ```sh
    grep '"entrypoint":"orca"' ~/.agent-memory-debug.log | grep 'init-done' | tail -n 1
    ```

    日志 `~/.agent-memory-debug.log` 由所有宿主共用、按时间追加，所以需要按宿主过滤；换成其他宿主时替换过滤词（`cli` 为终端 CLI，`t3-code` 为 T3 Code，`claude-desktop-3p` 为 Claude Desktop）。输出中 `"configured":false` 且 `"keyHint":""`，即表示该安装身份尚未录入 User Key（或 Hub URL 未填）；`"active":true` 不代表已连接，缺少 User Key 时会出现 `"configured":false` 且 `"active":true`。该行不含密钥本身，`keyHint` 只显示末 4 位。如果该宿主在日志里没有 `init-done` 行，说明插件还没有在该宿主的会话里加载过（未安装、未启用或会话尚未初始化），请先回到「安装」一节。
  - **解决方法**：
    1. 在终端进入任意目录，运行 `claude`。
    2. 输入 `/plugin`。
    3. 在插件列表中找到 `agent-memory@claude-code-mods`（本仓库的 marketplace 名为 `claude-code-mods`），回车进入该插件的详情页。
    4. 在详情页选择 **Settings**（插件设置），进入设置页。
    5. 在 **User Key** 一栏填入业务用户密钥（`sk-mem-...`）。
    6. 保存后，在允许启用的工作区目录下**新开一个会话**（已经打开的会话不会重新读取配置）。新会话发送首条消息时会弹出专家选择并注入记忆。
    7. 可选的替代方式：无头 / Bot 场景无法打开 `/plugin` 时，可改用环境变量 `AGENT_MEMORY_USER_KEY`（及 `AGENT_MEMORY_HUB_URL`）兜底，详见「核心特性」一节。环境变量只在设置里未录入 User Key 时生效，且必须对目标宿主的进程可见；由 Orca 等宿主启动的会话不一定会读取 shell 配置文件（如 `~/.zshrc`）里导出的变量，可在宿主中直接设置环境变量或改用上面的录入步骤。
  - **录入后仍然不生效**：以该宿主最近一行 `init-done` 为准（即上面的按宿主过滤命令），按下面的顺序检查：
    - 仍是 `"configured":false`：密钥没有保存成功，重新执行上面的录入步骤。
    - `"configured":true` 但 `"active":false`：看 `reason` 字段：
      - `workspace-not-allowed:<目录>`：当前目录不在允许范围内，可把该目录加入插件设置的允许列表（`allowedWorkspaces`），或换到允许的目录下新开会话。目录允许/忽略规则会在各安装身份之间合并。
      - `local-config:disabled`：项目或 Bot 目录下的 `.agent-memory.json` 把 `enabled` 设为 `false`。
      - `workspace-ignored:<规则>`：当前目录被忽略规则命中。
      - `ignored:<模型名>`：当前模型在忽略列表里。
      - `pattern:<模式>`：当前模型匹配忽略模式。
      - `base=<...> != hub=<...>`：开启了「要求 API 地址与 Hub 一致」，但 `ANTHROPIC_BASE_URL` 与 `hubUrl` 不匹配。
    - `"configured":true` 且 `"active":true`：已连接，专家选择会在发送首条消息时出现。
- **退出 Claude Desktop 重新打开、停留在之前的历史会话时上方没有卡片**：这是 Claude Desktop 自身的惰性恢复策略——重启后桌面端先静态渲染缓存记录，不会立即拉起底层 Claude Code 会话子进程，因此所有插件都尚未加载。在该会话发一条消息或点击左侧 `+ New` 新开会话即可唤醒，卡片会立即显示；历史会话唤醒发消息时不会再弹首次确认。
- **macOS 桌面端语言变成英文**：当 `Language` 为 `Auto` 时，桌面端 GUI 进程的环境变量可能不含 `zh`，在插件 Settings 中把 **Language** 明确设为 **中文** 即可固定中文界面。
- **提示 MemoryProxy 冲突**：若 `ANTHROPIC_BASE_URL` 仍指向 `MemoryProxy (:8096)`，建议移除 Proxy 或关闭本插件的 `injectMemory`，避免记忆重复注入。

## 开发与验证

```bash
# 在 claude-code-mods 仓库根目录执行：
./scripts/verify.sh
```

## 许可证

MIT，详见 [LICENSE](./LICENSE)。
