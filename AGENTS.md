# Claude Code Mods — AI 工作入口

## 工作边界

本仓库是 `ideshun` 维护的 Claude Code 插件合集与 Marketplace 仓库，当前包含：

- [`plugins/turn-timing`](plugins/turn-timing/)：回复末尾耗时与 Token 指标插件
- [`plugins/agent-memory`](plugins/agent-memory/)：腾讯 Agent Memory 直连插件

核心硬性约束：
1. **单仓库本地迭代**：只维护本仓库；本机把仓库根目录注册为本地 directory marketplace，插件从 `plugins/<插件名>/` 原地加载，改完代码在下次会话开始或 `/reload-plugins` 后生效。未明确要求正式发版时，**不 `git push`、不打正式 Tag、不发布 GitHub Release**；每次改动先跑 `sh scripts/verify.sh` 并如实报告命令与通过数。
2. **禁止提交敏感与内网信息**：代码、文档和测试中禁止出现真实 `sk-mem-*` 密钥、私网 IP（`192.168.*` / `10.*` / `172.16-31.*`）、真实团队名/专家名、本机用户路径或用真实业务/客户仓库名（文档中本机路径用 `~/Data/Project/...` 代替，测试请使用 `198.51.100.10`、`acme-ui` 等占位值）。
3. **本地提交、按需发版**：所有改动在本仓库本地提交；只有在主人明确要求发布 release 时，才按需整理提交、做隐私检查、提交、推送、打 tag 并发布 GitHub Release。

## 按需读取

| 任务 | 先读 |
| --- | --- |
| 版本号、本地 beta 迭代与正式发版 | [`.agents/rules/versioning-and-release.md`](.agents/rules/versioning-and-release.md) |
| Claude Code Hooks / Desktop SDK 约束与避坑 | [`.agents/rules/claude-code-hooks.md`](.agents/rules/claude-code-hooks.md) |
| 仓库结构与插件模块分布 | [`.agents/knowledge/architecture.md`](.agents/knowledge/architecture.md) |
| 验证、隐私检查与本地加载说明 | [`.agents/knowledge/verification.md`](.agents/knowledge/verification.md) |
| 执行本地 beta 更新或正式 Release 流程 | [`.agents/skills/release-plugin/SKILL.md`](.agents/skills/release-plugin/SKILL.md) |

规则正文集中在 `.agents/rules/`，事实性项目文档集中在 `.agents/knowledge/`；更新长期事实前须以源码或实际验证结果为准。

## 常用命令

```bash
# 全量验证（validate --strict + 全部插件测试 + TypeScript 类型检查）
sh scripts/verify.sh

# 单独校验或测试某插件
claude plugin validate plugins/agent-memory
claude plugin test plugins/agent-memory
```

## 安全与交付

- 报告实际运行的命令与测试通过数，不以静态阅读代替运行验证。
- 每次改动插件配置项、命令或行为后，正式发版前必须同步更新插件中英文 `README`、`CHANGELOG.md`、根目录 4 份 `README*.md`、`.claude-plugin/marketplace.json` 及 GitHub 仓库 About/Topics。
