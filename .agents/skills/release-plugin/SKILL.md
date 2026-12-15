---
name: release-plugin
description: 执行 claude-code-mods 插件的本地 beta 测试迭代或正式 GitHub Release 发布流程。
---

# 插件迭代与发布流程

执行前先确认本次属于 **A. 本地 Beta 迭代** 还是 **B. 正式发布**（未明确要求正式发版时一律走 A）。

## A. 本地 Beta 迭代（默认）

1. 在 `plugins/<name>/.claude-plugin/plugin.json` 升级版本号为 `X.Y.Z-beta.N`。
2. 运行 `./scripts/verify.sh`，确认 0 errors / 0 warnings 且全部单测通过。
3. 若修改了 `agent-memory`，按 `.agents/knowledge/verification.md` 中的 `rsync` 命令同步到 `../claude-plugin-agent-memory/`。
4. 分别在 `claude-code-mods` 与镜像仓做**本地** `git commit`（不 `git push`、不打 Tag、不发 Release）。
5. 执行 `claude plugin marketplace update claude-plugin-agent-memory && claude plugin update agent-memory@claude-plugin-agent-memory`，提示用户重启 Claude Desktop 或新开会话测试。

## B. 正式发版（仅用户明确要求时）

1. 将 `plugin.json` 版本号升级为正式 SemVer（去掉 `-beta.N`）。
2. 补齐并核对全部文档与元数据：
   - `plugins/<name>/README.md`、`README.zh-CN.md`、`CHANGELOG.md`（配置项/默认值/命令与代码完全一致）
   - 根目录 `README.md`、`README.en.md`、`README.zh-CN.md`、`README.ja-JP.md`（更新版本号与 Release 直链）
   - `.claude-plugin/marketplace.json`（主仓与镜像仓）
3. 运行 `./scripts/verify.sh` 与敏感信息扫描，确认全绿且无私网 IP/密钥/内部项目名。
4. 同步镜像仓、分别提交主仓与镜像仓，并更新本地插件安装。
5. 在 `claude-code-mods` 打带注释 Tag（`<plugin>-v<version>`），推送 `main` 与 Tag 至 `origin`。
6. 使用 `gh release create <plugin>-v<version>` 创建 Release：
   - 标题：`<plugin> v<version>`
   - 正文严格遵循 `.agents/rules/versioning-and-release.md` 的中英双语 + `---` 分隔 + 验证行 + 说明文档直链格式。
7. 核对并同步 GitHub 仓库 About / Topics（`gh repo edit`）。
