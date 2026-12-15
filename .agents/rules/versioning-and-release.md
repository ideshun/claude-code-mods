# 版本号迭代与发布规范

## 1. 本地调试 / 测试阶段（默认）

只要用户**未明确要求正式发版**：

1. **必须使用 `-beta.N` 预发布版本号**，例如：`1.0.2-beta.1` → `1.0.2-beta.2`。
2. 仅修改 `plugins/<name>/.claude-plugin/plugin.json` 的 `version`（不要急着改根 README 的「最新版本」Release 链接）。
3. 通过 `./scripts/verify.sh` 后，仅同步到本地镜像仓并刷新本地安装（`claude plugin marketplace update` + `claude plugin update`），供桌面端/终端实测。
4. **禁止**在 beta 迭代阶段执行 `git push`、打正式 Tag 或 `gh release create`。

## 2. 正式发布阶段（仅在用户明确确认后）

1. **版本号升级**：将 `-beta.N` 转为正式 SemVer（如 `1.0.2`）。
2. **文档与元数据全量对齐**：
   - 插件目录：`plugins/<name>/README.md`、`plugins/<name>/README.zh-CN.md`、`plugins/<name>/CHANGELOG.md`、`.claude-plugin/plugin.json`。
   - 根目录：`README.md`、`README.en.md`、`README.zh-CN.md`、`README.ja-JP.md`（Plugins 表版本直链 + Quick start 同步）、`.claude-plugin/marketplace.json`。
   - 本地镜像仓（如 `agent-memory`）：同步插件文件并保持镜像仓 `.claude-plugin/marketplace.json` 描述一致。
   - GitHub 仓库元信息：核对并同步仓库 `About`（Description）与 `Topics`（`gh repo edit`）。
3. **验证与隐私扫描**：
   - 运行 `./scripts/verify.sh` 全绿（0 errors, 0 warnings）。
   - 执行敏感信息扫描，确认无真实 Key、内网 IP 或真实业务项目名。
4. **Tag 与 GitHub Release 规范**（严格对齐 `turn-timing` 风格）：
   - Tag 命名：`<plugin>-v<version>`（带注释 Tag，例如 `agent-memory-v1.0.2`）。
   - Release Title：`<plugin> v<version>`。
   - Release Notes 结构（**中英双语，用 `---` 分隔**）：
     - 上半部分：英文要点列表 → `Verified with ...` 行 → `Documentation:` 直链（含 README、Settings & Defaults、中文文档、Changelog）。
     - 分隔线：`---`
     - 下半部分：对应中文要点列表 → `已通过 ...` 行 → `说明文档：` 直链（含中文文档、设置与默认值说明、README、变更日志）。
   - 说明：GitHub 侧边栏「Releases」每次仅能展示 1 个 `Latest` Release，多插件仓库通过根 README 顶部的 Plugins 表展示各插件最新 Release 直链。
