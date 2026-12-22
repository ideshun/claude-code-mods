# 仓库架构说明

## 目录总览

```text
claude-code-mods/
├── .claude-plugin/marketplace.json   # 主仓 Marketplace 清单
├── .agents/                          # AI 代理规则、知识与技能
├── AGENTS.md                         # AI 入口指引
├── scripts/verify.sh                 # 全量校验脚本（validate + test + tsc）
├── README*.md                        # 根目录多语言总览（EN / ZH / JA）
└── plugins/
    ├── turn-timing/                  # 回复耗时与 Token 统计插件
    └── agent-memory/                 # 腾讯 Agent Memory 直连插件
```

## `plugins/agent-memory` 模块划分

| 文件 | 职责 |
| --- | --- |
| `.claude-plugin/plugin.json` | 插件清单、版本号与 30 个 `userConfig` 定义 |
| `types/index.d.ts` | 插件共享状态 `PluginState['agent-memory']` 与领域类型定义 |
| `hooks/config.ts` | 配置规范化、URL 清洗、数值钳制、模型黑名单与 `effectiveFlags` |
| `hooks/state.ts` | Atom 初始状态与 `$.store` 持久化（会话/目录/全局选人、运行时开关、黑名单） |
| `hooks/api.ts` | Hub (`:8125`) / Kernel (`:8420`) / Knowledge (`:8424`) 客户端与 TTL 缓存 |
| `hooks/prompt.ts` | `<session_context>`、`[Task]`、`L3/L2/L1`、借用共享记忆、静态知识/技能目录与反思提示拼装 |
| `hooks/tools.ts` | 13 个资产工具注册与执行（绑定范围校验 + 写门控） |
| `hooks/local-import.ts` | 扫描本地 `.claude/skills` 与 `~/.claude/projects/*/*.jsonl` 并导入云端 |
| `hooks/ui-bar.tsx` | `AbovePrompt` 团队/专家栏、首次确认条与固顶搜索下拉列表 |
| `hooks/ui-pane.tsx` | 4-Tab 侧边面板（专家 / 记忆 / 资产 / 诊断与开关） |
| `hooks/register.tsx` | 全部生命周期钩子、`/expert` 命令路由与 UI 交互动作编排 |
| `agent-memory.test.tsx` | 全链路模拟测试套件（当前 36 项用例） |

## 本地开发与加载（单仓库）

- 本仓库（开发仓）是唯一仓库，插件源码位于 `plugins/<插件名>/`。
- 本机把仓库根目录 `~/Data/Project/claude-code-mods` 注册为本地 directory marketplace，`agent-memory` 与 `turn-timing` 均从 `plugins/` 原地加载；改完代码在下次会话开始或 `/reload-plugins` 后生效，无需复制文件，也无需为本地测试改版本号。
- 旧镜像仓已不再使用，它的提交历史存放在 `~/Data/Project/_archive/merge-backup-20261222/` 下的 bundle 文件里。
