# agent-memory (`claude-plugin-agent-memory`)

面向 **Claude Code**（Desktop 桌面端与 Terminal CLI）的 **腾讯 Agent Memory** 直连插件，提供输入框上方搜索直选**团队 / 专家 / 任务**、全新会话原生就地确认、首轮无感全量记忆与资产目录注入、13 个资产工具、4-Tab 治理面板与本地 Claude Code 资产一键导入。

[English README](./README.md) · [变更日志](./CHANGELOG.md)

## 核心特性

相比传统走 `MemoryProxy (:8096)` + 代理侧分页提问的方式，本插件基于 Claude Code 原生函数钩子 API 直连自部署的 **Hub (`:8125`)**、**Kernel (`:8420`)** 与 **Knowledge (`:8424`，自动发现)** 服务：

- **输入框正上方直选团队与专家（`AbovePrompt`）**：
  - 点击团队或专家展开**头部与搜索框固顶、内部列表滚轮/翻页滚动**的下拉面板，支持多词模糊搜索（名称 / 简介 / ID）、回车直选首项、跨团队命中与一键「不使用专家」。
  - **按项目目录自动匹配与记忆（`projectAutoMatch`）**：首次打开某项目目录时自动按目录名匹配本人名下专家，并记住该目录的手动选择。
  - **服务端默认专家同步（`useServerDefault`）**：支持自动同步 `user-session-default/get`，并支持通过 `/expert lock` / `/expert unlock` 或面板一键锁定/解除账号默认专家。
- **全新会话就地确认（`pickOnFirstTurn`）**：
  - 仅在**全新空白会话**发送首条消息时，通过原生 `$.ui.ask` 就地询问（0 模型 Token 消耗）：关联推荐专家、不关联（普通对话）或切换其他专家——**无 `Prompt blocked by a hook` 提示、消息不会重复发送，且完整保留原生 `@文件/@目录` 展开与图片/文件附件**。
  - 已有历史消息的恢复会话自动跳过首次确认。
- **首轮即生效的多层记忆与资产上下文注入**：
  - 自动注入 `<session_context>`（团队、专家、当前 `[Task]`）、`L3` 核心人设、`L2` 场景索引、最多 2 个只读**借用共享记忆**（`<borrowed_memory>`）、**Wiki & Code-Graph 静态目录**（`<knowledge_tools>`）、绑定 **Skills 目录**（`<agent-memory-skills>`）及可选**资产自评反思引导**（`<asset_reflection>`）。
  - 每轮通过隐藏上下文通道（`e.context`）动态召回 `L1`（及可选 `L0`）记忆，不污染聊天气泡、不破坏 Prompt Cache；首轮未触发 `prompt.compose` 时也会立即在 `prompt.submit` 注入专家画像，`/compact` 压缩后自动重注。
- **13 个内置资产工具（`enableTools`）**：
  - 覆盖知识库/代码图谱查询与 Wiki 写入、记忆检索/更新/删除、云端技能检索/读取/资源文件/提炼/创建/补丁；严格遵循 Hub 绑定范围（`respectBindings`），绝不向 Knowledge 服务泄漏 `userKey`；高风险写操作由 `allowSkillWrite` / `allowWikiWrite` 默认关闭门控。
- **4-Tab 侧边交互面板（`Pane`）**：
  - **专家**：团队与专家搜索切换、Task 任务上下文绑定与快速新建、快捷操作（`同步资产`、`提炼技能`、`设为/解除默认`、`改Prompt`）。
  - **记忆**：`L0–L3` Markdown 卡片浏览、自有/借用共享记忆源切换、`全部 / 24h / 7d / 30d` 时间范围过滤、语义检索、`L1/L2/L3` 内联编辑、`L0/L1` 二次确认删除、记忆提炼日志观测。
  - **资产**：团队 Wiki 与 Code-Graph 绑定/解绑、Code-Graph 一键重新索引（`Sync`）、云端 Skills 列表与会话提炼、团队共享记忆借用/解绑、**本地 `.claude/skills` 与最近 JSONL 会话扫描导入**。
  - **诊断与开关**：Hub / Kernel / Knowledge 三服务健康检测、Hub 多实例发现、模型黑名单管理、MemoryProxy 冲突告警与全部运行时开关。
- **异步 L0 写回与技能自学习**：
  - 每轮结束后异步写回 L0 对话记忆（`writeMemory` 默认开启，最小长度阈值 `writeMinChars` 默认 `5`，设 `0` 不限制）；可选开启 `skillLearning` 归档完整工具调用轨迹用于技能提炼。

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

## 配置项

打开 Claude Code 插件设置（`/plugin` 或桌面端 **Plugins → Agent memory → Settings**）：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `hubUrl` | `""` | Memory Panel / Hub 地址，如 `http://127.0.0.1:8125`（留空则插件静默待机） |
| `instanceId` | `"default"` | 实例 ID，通过请求头 `X-Tdai-Service-Id` 发送 |
| `userKey` | `""` | 业务用户密钥（`sk-mem-...`，存入安全存储），通过 `X-Tdai-User-Key` 发送 |
| `kernelUrl` | `""` | 可选 MemoryCore Kernel 地址（留空默认按 Hub 主机 + `:8420` 推断） |
| `defaultAgentId` | `""` | 无服务端默认专家时的本地兜底专家 ID |
| `useServerDefault` | `true` | 新会话自动同步 Agent Memory 服务端默认专家（项目目录命中时优先目录匹配） |
| `projectAutoMatch` | `true` | 按工作区目录记住上次手动选择的专家，首次进入自动按目录名匹配专家 |
| `pickOnFirstTurn` | `true` | 全新空白会话发首条消息时就地确认是否关联团队资产（0 Token 消耗） |
| `autoSelectExpert` | `true` | 无服务端默认与本地记录时自动选入首个本人名下专家 |
| `injectMemory` | `true` | 每轮无感召回并注入记忆与专家上下文 |
| `layers` | `"L3,L2,L1"` | 启用的记忆层级（`L3/L2` 进系统提示，`L1` 每轮动态召回） |
| `topK` | `"4"` | 每层最大召回条数（`1–10`） |
| `skillIndex` | `true` | 注入专家绑定的云端技能目录 |
| `knowledgeIndex` | `true` | 预注入专家绑定的 Wiki 与 Code-Graph 静态目录摘要 |
| `includeBorrowedMemories` | `true` | 召回时合并最多 2 个借用的团队共享记忆（只读） |
| `enableTools` | `true` | 注册 13 个知识 / 记忆 / 技能工具 |
| `respectBindings` | `true` | 严格限制工具仅访问 Hub 中绑定给当前专家的资产 |
| `writeMemory` | `true` | 每轮完成后异步写回 L0 对话记忆（`chat-memory/import`） |
| `writeMinChars` | `"5"` | 触发 L0 写回的最小用户消息字数（`0` 表示不限制） |
| `writeAssistant` | `true` | L0 写回时一并保存助手最终回复 |
| `skillLearning` | `false` | 将本轮对话及工具调用轨迹归档至 `/v3/skill/conversation/add` |
| `allowSkillWrite` | `false` | 允许模型调用 `am_skill_create` / `am_skill_patch` / `am_skill_files_write` |
| `allowWikiWrite` | `false` | 允许模型调用 `am_wiki_write` 向绑定 Wiki 写入 Markdown 文档 |
| `assetReflection` | `false` | 资产自评反思模式：注入 `<asset_reflection>` 要求回复末简述命中的有效资产 |
| `showSelectorBar` | `true` | 在输入框正上方显示团队与专家选择栏 |
| `ignoreModelPatterns` | `""` | 黑名单模型 ID 或标签关键词（逗号分隔），命中时自动隐藏卡片并暂停注入 |
| `requireMatchingBaseUrl` | `false` | 直连模式可选域名校验：非本机代理下要求 `ANTHROPIC_BASE_URL` 与 Hub 同域 |
| `language` | `"Auto"` | 界面语言：`Auto`、`中文` 或 `English` |
| `timeoutMs` | `"5000"` | 单次请求超时毫秒数（`1000–8000`） |
| `refreshMs` | `"10000"` | 团队与专家列表缓存时长毫秒数（`5000–600000`） |

> 仅可选择当前 `userKey` 名下（`owner_user_id` 匹配）的专家，非本人专家会自动隐藏。

## 13 个内置资产工具

| 类别 | 工具名 | 说明 / 门控 |
| --- | --- | --- |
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
| `/expert clear` | 取消关联当前会话专家（进入普通对话） |
| `/expert sync` | 强制刷新团队、专家、绑定关系、Task 与画像缓存 |
| `/expert task [list \| use <id> \| clear \| new <标题> [\| 描述] \| done [id]]` | 查看、绑定、新建或完成 Task 任务上下文 |
| `/expert create-skill [提示]` | 按当前会话近期对话立即提炼云端技能 |
| `/expert lock` / `/expert unlock` | 锁定或解除账号级服务端默认专家（`user-session-default`） |
| `/expert prompt [show \| set <内容> \| desc <简介>]` | 查看或在线修改当前专家的 Prompt / 简介 |
| `/expert import-local [list \| skills \| sessions \| all]` | 扫描并导入本地 `.claude/skills` 与近期 JSONL 会话 |
| `/expert reflect [on \| off]` | 开关资产自评反思模式（`<asset_reflection>`） |
| `/expert ignore [show \| add \| remove]` | 管理模型黑名单（按模型隐藏插件） |
| `/expert status` | 检测 Hub / Kernel / Knowledge 连通性并查看当前专家、任务与绑定摘要 |
| `/expert help` | 显示完整命令帮助 |

## 常见问题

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
