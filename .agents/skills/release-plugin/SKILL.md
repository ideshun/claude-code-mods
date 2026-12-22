---
name: release-plugin
description: 执行 claude-code-mods 插件的本地测试迭代或正式 GitHub Release 发布流程。
---

# 插件迭代与发布流程

执行前先确认本次属于 **A. 本地开发与 Beta 测试** 还是 **B. 正式发布**（未明确要求正式发版时一律走 A）。

## A. 本地开发与 Beta 测试（默认）

1. 本仓库是唯一仓库，直接修改 `plugins/<name>/`；本机从仓库根目录的本地 directory marketplace 原地加载，改完代码在下次会话开始或 `/reload-plugins` 后生效，不需要复制文件或同步到任何副本。
2. 每次改动先运行 `sh scripts/verify.sh`，确认 0 errors / 0 warnings 且全部单测通过，并如实报告命令与通过数。
3. 在开发仓做**本地** `git commit`（不 `git push`、不打 Tag、不发 Release）。
4. 提示用户新开会话或执行 `/reload-plugins` 测试；日常本地测试无需改版本号，确需预发布标记时可在 `plugin.json` 使用 `X.Y.Z-beta.N`。

## B. 正式发布（仅用户明确要求时）

顺序：按需整理提交 → 隐私检查 → 提交 → 推送 → 打 tag → 发布 GitHub Release。

1. 按需整理提交：只整理该插件尚未推送到远程的本地提交，按语义分组重新提交；已推送的提交一律不动，不以 tag 作为重置基准；拿不准范围时不整理，保持原样提交。详见 `.agents/rules/versioning-and-release.md`。
2. 将 `plugin.json` 版本号升级为正式 SemVer（去掉 `-beta.N`），补齐并核对全部文档与元数据：
   - `plugins/<name>/README.md`、`README.zh-CN.md`、`CHANGELOG.md`（配置项/默认值/命令与代码完全一致）
   - 根目录 `README.md`、`README.en.md`、`README.zh-CN.md`、`README.ja-JP.md`（更新版本号与 Release 直链）
   - `.claude-plugin/marketplace.json`
3. 运行 `sh scripts/verify.sh` 确认全绿，并逐项完成 `.agents/knowledge/verification.md` 中的隐私检查清单（真实团队名、专家名、本机用户路径、内网地址、密钥）。
4. 将改动提交到开发仓。
5. 推送 `main` 到 `origin`。
6. 在开发仓打带注释 Tag（`<plugin>-v<version>`），并推送该 Tag 至 `origin`。
7. 使用 `gh release create <plugin>-v<version>` 创建 Release：
   - 标题：`<plugin> v<version>`
   - 正文严格遵循 `.agents/rules/versioning-and-release.md` 的中英双语 + `---` 分隔 + 验证行 + 说明文档直链格式。
8. 发版后再次核对 Release notes 与 tag 内容无敏感信息；核对并同步 GitHub 仓库 About / Topics（`gh repo edit`）；本机新开会话或 `/reload-plugins` 验证。
