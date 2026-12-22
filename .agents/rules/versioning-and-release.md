# 版本号迭代与发布规范

## 1. 本地开发 / 测试阶段（默认）

只要用户**未明确要求正式发版**：

1. **单仓库原地加载**：本仓库是唯一仓库，插件源码在 `plugins/<插件名>/`；本机从仓库根目录的本地 directory marketplace 原地加载，改完代码在下次会话开始或 `/reload-plugins` 后生效，不需要复制文件、不需要同步到任何副本，也不需要为本地测试改版本号（确需预发布标记时可用 `-beta.N`，仅改 `plugins/<name>/.claude-plugin/plugin.json` 的 `version`）。
2. 每次改动先运行 `sh scripts/verify.sh`，并如实报告命令与通过数/失败数。
3. 改动只做本地 `git commit`；**禁止**在未明确要求发版时执行 `git push`、打 Tag 或 `gh release create`。

## 2. 正式发布阶段（仅在用户明确确认后）

顺序：**按需整理提交 → 隐私检查 → 提交 → 推送 → 打 tag → 发布 GitHub Release**。

1. **按需整理提交**：只整理该插件上次发版之后、且尚未推送到远程的本地提交，按语义分组重新提交；已推送过的提交一律不动，不改写已发布的历史。
   - 不以 tag 作为 reset 的基准点；提交是否属于该插件按路径判断：只有仅涉及 `plugins/<name>/` 以及属于该插件的文档和清单文件的提交，才属于这个插件。
   - 若待整理的提交与其他插件的改动混在同一次提交里，仅对该未推送提交按文件拆开重新提交。
   - 拿不准提交范围时不整理，保持原样提交，并在发版报告中说明。
2. **版本号与文档元数据全量对齐**：
   - 将 `-beta.N` 转为正式 SemVer（如 `1.0.2`）。
   - 插件目录：`plugins/<name>/README.md`、`plugins/<name>/README.zh-CN.md`、`plugins/<name>/CHANGELOG.md`、`.claude-plugin/plugin.json`。
   - 根目录：`README.md`、`README.en.md`、`README.zh-CN.md`、`README.ja-JP.md`（Plugins 表版本直链 + Quick start 同步）、`.claude-plugin/marketplace.json`。
   - GitHub 仓库元信息：核对并同步仓库 `About`（Description）与 `Topics`（`gh repo edit`）。
3. **验证与隐私检查**：
   - 运行 `sh scripts/verify.sh` 全绿（0 errors, 0 warnings）。
   - 逐项完成 `.agents/knowledge/verification.md` 的隐私检查清单：真实团队名、专家名、本机用户路径、内网地址、密钥。
4. **提交**：将上述改动提交到本仓库（本地 commit）。
5. **推送**：`git push origin main`。
6. **Tag 与 GitHub Release 规范**（严格对齐 `turn-timing` 风格）：
   - Tag 命名：`<plugin>-v<version>`（带注释 Tag，例如 `agent-memory-v1.0.2`）。
   - Release Title：`<plugin> v<version>`。
   - Release Notes 结构（**中英双语，用 `---` 分隔**）：
     - 上半部分：英文要点列表 → `Verified with ...` 行 → `Documentation:` 直链（含 README、Settings & Defaults、中文文档、Changelog）。
     - 分隔线：`---`
     - 下半部分：对应中文要点列表 → `已通过 ...` 行 → `说明文档：` 直链（含中文文档、设置与默认值说明、README、变更日志）。
   - 推送 Tag：`git tag <plugin>-v<version>` + `git push origin <plugin>-v<version>`。
   - 创建 Release：`gh release create <plugin>-v<version> --title "<plugin> v<version>" --notes-file <notes>`；发 notes 前先用 `gh release view <上一版> --json body` 核对格式惯例。
   - 说明：GitHub 侧边栏「Releases」每次仅能展示 1 个 `Latest` Release，多插件仓库通过根 README 顶部的 Plugins 表展示各插件最新 Release 直链。
7. **发版后**：再次核对 Release notes 与 tag 内容无敏感信息；本机新开会话或 `/reload-plugins` 验证原地加载生效。
