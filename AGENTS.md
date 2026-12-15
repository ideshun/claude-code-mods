# Claude Code Mods — AI 工作入口

## 工作边界

本仓库是 `ideshun` 维护的 Claude Code 插件合集与 Marketplace 仓库，当前包含：

- [`plugins/turn-timing`](plugins/turn-timing/)：回复末尾耗时与 Token 指标插件
- [`plugins/agent-memory`](plugins/agent-memory/)：腾讯 Agent Memory 直连插件（本地同步镜像位于同级目录 `../claude-plugin-agent-memory`）

核心硬性约束：
1. **本地调试默认使用 `-beta.N` 预发布版本号**（如 `1.0.2-beta.1`）：未明确要求正式发版时，仅同步本地镜像并更新本地插件测试，**不打正式 Tag、不 `git push`、不发布 GitHub Release**。
2. **禁止提交敏感与内网信息**：代码、文档和测试中禁止出现真实 `sk-mem-*` 密钥、私网 IP（`192.168.*` / `10.*` / `172.16-31.*`）或真实业务/客户仓库名（测试请使用 `198.51.100.10`、`acme-ui` 等占位值）。
3. **分仓独立提交**：`claude-code-mods` 与本地镜像 `../claude-plugin-agent-memory` 各自独立 Git 历史，改动后分别检查并提交。

## 按需读取

| 任务 | 先读 |
| --- | --- |
| 版本号、本地 beta 迭代与正式发版 | [`.agents/rules/versioning-and-release.md`](.agents/rules/versioning-and-release.md) |
| Claude Code Hooks / Desktop SDK 约束与避坑 | [`.agents/rules/claude-code-hooks.md`](.agents/rules/claude-code-hooks.md) |
| 仓库结构与插件模块分布 | [`.agents/knowledge/architecture.md`](.agents/knowledge/architecture.md) |
| 验证、隐私扫描与本地同步命令 | [`.agents/knowledge/verification.md`](.agents/knowledge/verification.md) |
| 执行本地 beta 更新或正式 Release 流程 | [`.agents/skills/release-plugin/SKILL.md`](.agents/skills/release-plugin/SKILL.md) |

规则正文集中在 `.agents/rules/`，事实性项目文档集中在 `.agents/knowledge/`；更新长期事实前须以源码或实际验证结果为准。

## 常用命令

```bash
# 全量验证（validate --strict + 全部插件测试 + TypeScript 类型检查）
./scripts/verify.sh

# 单独校验或测试某插件
claude plugin validate plugins/agent-memory
claude plugin test plugins/agent-memory
```

## 安全与交付

- 报告实际运行的命令与测试通过数，不以静态阅读代替运行验证。
- 每次改动插件配置项、命令或行为后，正式发版前必须同步更新插件中英文 `README`、`CHANGELOG.md`、根目录 4 份 `README*.md`、`.claude-plugin/marketplace.json` 及 GitHub 仓库 About/Topics。
