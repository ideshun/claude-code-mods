# claude-plugin-agent-memory

面向 **Claude Code**（Desktop 桌面端与 Terminal CLI）的 **腾讯 Agent Memory** 直连插件，在输入框正上方提供直观的**团队与专家选择器**。

[English README](./README.md)

## 核心特性

相比传统走 `MemoryProxy (:8096)` + `AskUserQuestion` 逐页翻选的方式，本插件参考 `whalezhao/dsh-plugin-agent-memory` 的直连模式，基于 Claude Code 2.1.321+ 原生函数钩子 API 实现：

- **输入框正上方直选团队与专家（`AbovePrompt`）**：团队与专家两个带搜索过滤的下拉选择器一步到位切换（支持多词模糊搜索、按名称/简介/ID 过滤、回车选中首项及跨已加载团队检索），无 2～4 选项翻页限制，不劫持 `ANTHROPIC_BASE_URL`，会话中途随时切换立即生效。
- **新会话默认选入与服务端默认专家同步**：支持读取 Agent Memory 服务端配置的默认会话专家（`user-session-default/get`），提供「是否使用 Agent Memory 默认专家」开关（`useServerDefault`，可在面板即时切换）：
  - **开启时**：每次新建会话自动切到 Agent Memory 服务端设置的默认 Team/Agent；
  - **关闭时**：优先沿用本地上次手动选择的专家，若本地从未选过则自动回退到 Agent Memory 服务端默认专家。
- **每轮无感召回与技能目录注入（`prompt.submit`）**：自动召回专家的 `L3,L2` 记忆与绑定技能目录，通过隐藏上下文通道（`e.context`）注入模型，不污染用户聊天气泡、不破坏 Prompt Cache，并做 XML 隔离清洗。
- **6 个按需资产工具**：自动注册 `am_knowledge_resources`、`am_knowledge_call`、`am_memory_search`、`am_memory_update`、`am_skill_search`、`am_skill_read`，严格遵循 Hub「原子能力」绑定范围，且不向知识服务泄漏 `userKey`。
- **交互面板（`Pane`）与 `/expert` 命令**：支持专家关键词搜索、L0→L3 记忆卡片式 Markdown 浏览（支持展开/收起与语义检索）、Hub/Kernel/Knowledge 三服务健康检测、最近召回/写回/学习活动观测及运行时开关。
- **可选记忆写回与技能自学习**：每轮结束后异步写回 L0 对话记忆（`chat-memory/import`）或按会话串行归档工具轨迹用于技能抽取（`/v3/skill/conversation/add`）。
- **Proxy 冲突检测**：若环境变量 `ANTHROPIC_BASE_URL` 仍指向 MemoryProxy，将在面板与选人条提示避免重复注入。

## 安装

在 Claude Code 终端会话中执行：

```bash
/plugin marketplace add ideshun/claude-code-mods
/plugin install agent-memory@claude-code-mods
```

本地开发加载：

```bash
claude --plugin-dir /path/to/claude-code-mods/plugins/agent-memory
```

## 配置

打开 Claude Code 插件设置（`/plugin`），填写基础连接信息：

- **Memory Hub URL (`hubUrl`)**：例如 `http://127.0.0.1:8125`
- **Instance ID (`instanceId`)**：默认 `default`（对应 `X-Tdai-Service-Id`）
- **User Key (`userKey`)**：业务用户 `sk-mem-...`（标记为 `sensitive`，存入安全存储）
- **Kernel API URL (`kernelUrl`)**：选填，留空默认按 Hub 主机名 + `:8420` 推断

> 注意：仅可选择属于当前 `userKey` 名下（`owner_user_id` 匹配）的专家；非本人专家会自动隐藏。

## 快捷命令

- `/expert`：打开 Agent Memory 交互面板（专家 / 记忆 / 诊断）
- `/expert list`：列出可见团队与本人名下专家
- `/expert use <名称或ID>`：快速切换当前会话专家
- `/expert clear`：清除当前会话已选专家
- `/expert status`：检测 Hub / Kernel / Knowledge 连通性并查看当前专家

## 开发与验证

```bash
# 在 claude-code-mods 仓库根目录执行：
./scripts/verify.sh
```

## 许可证

MIT，详见 [LICENSE](./LICENSE)。
