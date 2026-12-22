# 合并镜像仓到开发仓方案（仅方案，未执行）

> 目标终态：只保留开发仓 `~/Data/Project/claude-code-mods`；本机 agent-memory 从开发仓根目录的本地 directory marketplace 安装；镜像仓 `~/Data/Project/claude-plugin-agent-memory` 归档后不再使用。
>
> 本方案所有结论来自 2026-12-22 的只读调查（读仓库文件、`~/.claude` 下的记录文件、Claude Code 官方文档、`claude plugin ... --help`）。凡未实际验证的标为“推测”。方案本身未执行任何 `/plugin`、安装、卸载或 `~/.claude` 写入操作。

## 0. 现状事实（只读核实）

| 项目 | 事实 |
| --- | --- |
| 开发仓 | `~/Data/Project/claude-code-mods`，远程 `github.com/ideshun/claude-code-mods`；插件 `plugins/agent-memory`（1.0.4）、`plugins/turn-timing`（0.1.5） |
| 开发仓根 marketplace | `.claude-plugin/marketplace.json`，`name` 为 `claude-code-mods`；agent-memory 条目 `source: "./plugins/agent-memory"`，`category: memory`，9 个关键词 |
| 镜像仓 | `~/Data/Project/claude-plugin-agent-memory`，仅 `main` 分支，**33 个提交**（`cbebea4` → `f296567`），无 remote、无 tag；工作区干净，根下有被 `.gitignore` 忽略的 tsc 产物（`hooks/*.js`、`agent-memory.test.js`） |
| 镜像仓 marketplace | `.claude-plugin/marketplace.json`，`name` 为 `claude-plugin-agent-memory`；agent-memory 条目 `source: "./"`，`category: productivity`，6 个关键词（缺 `desktop`、`terminal`，与开发仓不一致） |
| 已安装插件 | `agent-memory@claude-plugin-agent-memory` 1.0.4（`claude plugin list`：Read from 镜像仓目录）、`turn-timing@claude-code-mods` 0.1.5（来自 GitHub marketplace） |
| `known_marketplaces.json` | `claude-code-mods` → `github: ideshun/claude-code-mods`；`claude-plugin-agent-memory` → `directory: ~/Data/Project/claude-plugin-agent-memory` |
| `settings.json` `extraKnownMarketplaces` | 键名同上，`claude-code-mods` 为 github 来源，`claude-plugin-agent-memory` 为 directory 来源 |
| `settings.json` `enabledPlugins` | `agent-memory@claude-plugin-agent-memory: true`、`turn-timing@claude-code-mods: true` 等 |
| `settings.json` `pluginConfigs` 键名 | `agent-memory@claude-plugin-agent-memory`、`agent-memory@inline`、`turn-timing@claude-code-mods`、`desktop-statusline@centminmod`（每项结构为 `{options: {...}}`；未记录/未输出任何值） |
| agent-memory `userConfig` | 32 项，仅 `userKey` 标记 `sensitive: true`；因此 `userKey` 不在 settings.json，按官方文档存于 macOS Keychain（或回退 `~/.claude/.credentials.json`） |
| turn-timing `userConfig` | 9 项，无 `sensitive` 字段，配置均在 settings.json `pluginConfigs` |
| `~/.claude/plugins/store/` | 有 `agent-memory_claude-plugin-agent-memory-53b4a2e5b20c.json` 与 `agent-memory_inline-7a89b237f3e5.json`（按插件身份分文件）；无 `data/agent-memory@.../` 目录 |
| 本机工具 | `claude 2.1.353`；`rsync` 为 openrsync；`git subtree` 不可用（`git subtree --help` 退出码 1） |

## 1. 合并后本机如何安装

### 1.1 能否按 `agent-memory@claude-code-mods` 安装

可以。开发仓根 `.claude-plugin/marketplace.json` 的 `name` 是 `claude-code-mods`，其中 agent-memory 条目 `source: "./plugins/agent-memory"`；以本地 directory 方式注册开发仓后，安装 id 就是条目名 + `@` + marketplace 名，即 `agent-memory@claude-code-mods`。开发仓根当前通过 `claude plugin validate .`（实跑，`Validation passed`）。

官方文档《Install and manage plugins》说明：本地路径通过 `claude plugin marketplace add ./path`（或绝对路径）注册；《Plugin loading reference》说明**本地 directory marketplace 中相对路径插件为原地加载（loads in place）**，改动在下次会话开始或 `/reload-plugins` 生效，无需改版本号。也就是说合并后改 `plugins/agent-memory/` 无需再同步镜像仓。

### 1.2 同名 marketplace 的本地与远程来源能否并存

**不能并存，必须二选一。** 依据：

- 官方文档《Marketplace reference》：`Each user registers one marketplace per name, so a user can't have two marketplaces with the same name registered at once.`
- 官方错误说明《Marketplace is already added from a different source》：`Claude Code keeps the existing marketplace instead of replacing it, and the plugin isn't installed.`，提示先 `remove` 旧 marketplace 再重试。
- 本机实测：`known_marketplaces.json` 与 `extraKnownMarketplaces` 都以 marketplace 名为键，`claude-code-mods` 已被 `github: ideshun/claude-code-mods` 占用。

因此把开发仓本地目录注册为 `claude-code-mods` 前，必须先移除现有 GitHub 来源的 `claude-code-mods` marketplace。**副作用（官方文档明示）**：移除 marketplace 会卸载从它安装的所有插件（本机为 `turn-timing@claude-code-mods`），并在可行时删除这些插件保存的 options/secrets/data。turn-timing 无敏感配置，其非敏感 options 在 `settings.json` 备份中可恢复。移除后若要临时用回 GitHub 来源，得先移除本地来源再 `marketplace add ideshun/claude-code-mods`（两者不能同时注册）。

备选方案与代价：

- **A（推荐，符合目标终态）**：切换 `claude-code-mods` 为本地 directory 来源；备份后重装并恢复 turn-timing 配置。代价：本机暂时没有 GitHub 来源的 `claude-code-mods` marketplace。
- **B**：保留 GitHub 来源，给开发仓换一个 marketplace 名（改根 `marketplace.json` 的 `name` 或另建本地清单）。若改根清单：远程用户已有 `turn-timing@claude-code-mods` 等安装 id 全部变化，`enabledPlugins`/`pluginConfigs` 不迁移，属破坏性变更；若另建本地清单：开发仓根 marketplace 不再是唯一真相，违背“只保留开发仓根 marketplace”的目标。不推荐。
- **C**：只对 agent-memory 用 `--plugin-dir` 临时加载。不产生持久安装，不是目标形态。

## 2. 已安装 1.0.4 的切换与配置保留

### 2.1 新旧 ID 与先后顺序

- 旧 id：`agent-memory@claude-plugin-agent-memory`（1.0.4，镜像仓目录）；新 id：`agent-memory@claude-code-mods`。二者是**不同插件 ID**，安装记录、`enabledPlugins`、`pluginConfigs`、store 文件互不覆盖，可同时存在于 `installed_plugins.json`。
- **不要同时启用两者**：官方《Plugin loading reference / Hooks when two enabled plugins share a name》说明同 manifest `name` 的两个已启用插件会共存于列表，但只有一个能注册 hooks（另一个的 hooks module 不加载）。建议顺序：**先 `disable` 旧插件 → 安装新插件 → 迁移配置 → 新会话验证 → 视决定卸载/保留旧插件**。`disable` 不删除任何配置或数据，是零成本回滚点。

### 2.2 配置是否随切换迁移

- `pluginConfigs` 按**插件 ID（`插件名@marketplace名`）**为键（官方 `settings-reference#pluginconfigs`：`keyed by plugin ID`，示例 `deployer@acme-tools`）。现有配置在 `agent-memory@claude-plugin-agent-memory.options`（21 个键名，含 `hubUrl`、`instanceId` 等），**不会**自动迁移到 `agent-memory@claude-code-mods`；需要把非敏感 options 复制到新 ID 键下（用 `claude plugin configure agent-memory@claude-code-mods --values-stdin` 或从备份恢复）。
- 敏感项 `userKey` 按官方文档存于 macOS Keychain（失败时 `~/.claude/.credentials.json`），按插件 ID 关联且不在 settings.json；新 ID 需要**重新录入**，不能从旧键自动带出。
- store 按身份隔离：现有 `~/.claude/plugins/store/agent-memory_claude-plugin-agent-memory-53b4a2e5b20c.json`；新身份会产生 `agent-memory_claude-code-mods-*.json`，选人/会话选择等 store 状态不自动迁移（HANDOVER §4.1 记录 1.0.4 会跨 `agent-memory@*` 身份合并 settings.json 里的 allow/ignore 工作区规则，但其余 store 状态预计需重选；标“推测”，以实测为准）。

### 2.3 卸载会不会删除配置

会。官方《CLI reference / What an uninstall deletes and keeps》：卸载插件**最后一个**安装时，Claude Code 删除 options、secrets 和 data 目录；`--keep-data` 明确只保证 data 目录保留，未承诺保留 options/secrets。`plugin marketplace remove` 也会卸载其插件并删除 options/secrets/data。
因此：**验证新插件通过之前，不要卸载旧插件、不要移除 `claude-plugin-agent-memory` marketplace**。验证通过后若卸载旧插件，先备份 `~/.claude/settings.json` 中的旧 `pluginConfigs` 条目；旧 `userKey` 一旦被删需主人重新录入。最稳妥做法是旧插件保持 `disabled` 安装态（不卸载），直到主人确认放弃回滚。

## 3. 镜像仓 33 个提交历史的保留

事实：镜像仓 33 个提交仅在本地 `main`，无 remote/tag；`.git` 约 5.6M；本机无 `git subtree`。

### 方案 A：bundle 存档（推荐，对开发仓历史零影响）

```bash
mkdir -p ~/Data/Project/merge-backup
git -C ~/Data/Project/claude-plugin-agent-memory bundle create \
  ~/Data/Project/merge-backup/claude-plugin-agent-memory-20261222.bundle --all
git -C ~/Data/Project/claude-plugin-agent-memory bundle verify \
  ~/Data/Project/merge-backup/claude-plugin-agent-memory-20261222.bundle
# 恢复验证（可选，到临时目录）：
git clone ~/Data/Project/merge-backup/claude-plugin-agent-memory-20261222.bundle /tmp/restore-check
```

- 影响：对开发仓 git 历史**无影响**（不新增提交/对象）；bundle 是自包含存档，放在两仓之外，可随时 `git clone` 还原全部 33 个提交。
- 注意：不要把 bundle 提交进开发仓（约数 MB 二进制会永久进入历史），除非主人明确要求随仓库存档。

### 方案 B：作为子目录合并进开发仓，保留 33 个提交（需要主人明确同意）

本机无 `git subtree`，用 git 原生 plumbing（在开发仓执行；记录当前 HEAD 以便回滚）：

```bash
cd ~/Data/Project/claude-code-mods
git rev-parse HEAD   # 记为 <pre-merge>
git fetch ~/Data/Project/claude-plugin-agent-memory main:mirror-history
git merge --allow-unrelated-histories -s ours --no-commit mirror-history
git read-tree --prefix=archive/claude-plugin-agent-memory/ -u mirror-history
git commit -m "chore: archive claude-plugin-agent-memory history under archive/"
```

- 效果：33 个提交以无关历史被一个 merge commit 接入开发仓，文件落在 `archive/claude-plugin-agent-memory/`；不修改既有提交。
- 影响：开发仓历史永久多出一条 33 提交的无关链（`git log --graph` 可见）；仓库体积增加约 5.6M；**一旦推送，这 33 个提交会进入 GitHub 远程**。推送前可 `git reset --hard <pre-merge>` 完全回滚；推送后只能 revert（历史仍在，硬删除需改写历史，不建议）。
- 注意：`archive/` 下的 `.claude-plugin/marketplace.json`（名字 `claude-plugin-agent-memory`）只是静态存档，不要再被注册为 marketplace；避免与后续本地源混淆。

### 方案 C：仅把镜像仓目录改名归档，不另存历史

`mv ~/Data/Project/claude-plugin-agent-memory ~/Data/Project/archive/...`，历史只存在于该目录的 `.git`，单点丢失风险高。建议 C 与 A 同时做。

**推荐：A（必做）+ 视主人意见决定是否再做 B。**

## 4. 分步执行清单

> 前置约定：以下所有步骤**现在都未执行**。带 `~/.claude` 写入的步骤需要主人确认（见第 5 节）。全程不 push、不打 tag、不改写历史。所有回滚都以“镜像仓目录仍在原路径 + 旧插件仍安装（禁用）+ 备份存在”为前提；只有第 6 步之后才放弃自动回滚。

| 步骤 | 命令 | 预期结果 | 回滚 |
| --- | --- | --- | --- |
| 0. 备份（只读） | `mkdir -p ~/Data/Project/merge-backup && cp ~/.claude/settings.json ~/.claude/plugins/installed_plugins.json ~/.claude/plugins/known_marketplaces.json ~/Data/Project/merge-backup/`；`claude plugin list > backup.txt`；`claude plugin marketplace list --json > backup-marketplaces.json`；复制 `~/.claude/plugins/store/agent-memory_claude-plugin-agent-memory-*.json` | 备份文件齐全；确认旧 `pluginConfigs` 条目存在（不打印值） | 不适用 |
| 1. bundle 存档 | 见 §3 方案 A 命令 | `bundle verify` 通过，含 33 个提交 | 删除 bundle 即可，无副作用 |
| 2. （可选）历史并入开发仓 | 见 §3 方案 B 命令 | 开发仓新增 1 个 merge commit，`archive/claude-plugin-agent-memory/` 出现 33 提交历史 | 未推送前 `git reset --hard <pre-merge>`；已推送则 revert |
| 3. 备份 turn-timing 配置 | `cp ~/.claude/settings.json ~/Data/Project/merge-backup/settings-pre-switch.json`；`claude plugin configure turn-timing@claude-code-mods --json > ~/Data/Project/merge-backup/turn-timing-config.json` | 备份含 turn-timing `options` 的键 | 不适用 |
| 4. 移除 GitHub 来源的 `claude-code-mods` marketplace（写 `~/.claude`） | `claude plugin marketplace remove claude-code-mods` | 输出 `Successfully removed marketplace`，并列出被卸载的 `turn-timing@claude-code-mods`（其 options/secrets/data 可能被删） | `claude plugin marketplace add ideshun/claude-code-mods` → `claude plugin install turn-timing@claude-code-mods` → 从 `settings-pre-switch.json` 恢复 `pluginConfigs["turn-timing@claude-code-mods"]`（或 `configure --values-stdin` 重填，共 9 项、无敏感项） |
| 5. 注册开发仓本地 marketplace（写 `~/.claude`） | `claude plugin marketplace add ~/Data/Project/claude-code-mods` | 输出 `Successfully added marketplace: claude-code-mods`；`marketplace list` 显示 Source: Folder (`~/Data/Project/claude-code-mods`) | `claude plugin marketplace remove claude-code-mods`（此时尚无插件从它安装），再执行步骤 4 回滚 |
| 6. 从本地源装回 turn-timing 并恢复配置（写 `~/.claude`） | `claude plugin install turn-timing@claude-code-mods`；再 `claude plugin configure turn-timing@claude-code-mods --values-stdin < <只含旧 options 的 JSON>`（或用 `/plugin` 设置界面重填） | `claude plugin list` 中 turn-timing enabled，Read from 开发仓 `plugins/turn-timing` | 执行步骤 4 回滚命令（回到 GitHub 源） |
| 7. 禁用旧 agent-memory（写 `~/.claude`） | `claude plugin disable agent-memory@claude-plugin-agent-memory` | `plugin list` 显示旧插件 disabled；配置、密钥、数据、镜像仓 marketplace 均未删 | `claude plugin enable agent-memory@claude-plugin-agent-memory`（新会话即恢复镜像仓 1.0.4） |
| 8. 安装新 agent-memory（写 `~/.claude`） | `claude plugin install agent-memory@claude-code-mods` | 输出安装成功；`plugin list` 显示 `agent-memory@claude-code-mods` enabled、Version 1.0.4、Read from 开发仓 `plugins/agent-memory` | `claude plugin uninstall agent-memory@claude-code-mods --keep-data`（若有弹窗/要求确认加 `-y`），然后 `claude plugin enable agent-memory@claude-plugin-agent-memory`；旧插件与旧配置全程未动 → 镜像仓 1.0.4 可用 |
| 9. 迁移配置到新 ID（写 `~/.claude` + Keychain） | 从步骤 0 备份的 `settings.json` 提取旧 `pluginConfigs["agent-memory@claude-plugin-agent-memory"].options` 中非敏感项，生成 JSON 文件（不打印值），执行 `claude plugin configure agent-memory@claude-code-mods --values-stdin < values.json`；再用 `claude plugin configure agent-memory@claude-code-mods` 交互录入敏感 `userKey`（由主人输入，不落日志） | `claude plugin configure agent-memory@claude-code-mods --json` 显示选项已设置、无 unset；不输出值 | 旧 ID 配置与 Keychain 项未动；`claude plugin disable agent-memory@claude-code-mods && claude plugin enable agent-memory@claude-plugin-agent-memory` → 新会话用回 1.0.4（镜像仓） |
| 10. 新会话验证（不写 `~/.claude` 配置，插件运行会写 store/飞行日志） | 新开 Claude Code 会话；按 HANDOVER §6 无头探测模板验证 Connected 行；查 `~/.agent-memory-debug.log` 的 `init-done` 身份；确认 `~/.claude/plugins/store/` 生成 `agent-memory_claude-code-mods-*.json` | 新 ID 正常工作并连上 Hub；旧配置/数据文件仍在 | 同步骤 9 回滚（禁用新、启用旧） |
| 11. 决定是否卸载旧插件（写 `~/.claude`，需主人确认） | `claude plugin uninstall agent-memory@claude-plugin-agent-memory`（若执行，先保留步骤 0 的 settings 备份；不要立即移除镜像仓 marketplace） | 旧插件从列表消失；注意其 options/secrets/data 会被删除 | `claude plugin install agent-memory@claude-plugin-agent-memory`（镜像仓目录/marketplace 仍在原处）→ 从备份恢复旧 `pluginConfigs` 条目非敏感 options → 重录 `userKey` → 禁用新、启用旧、新会话验证。**此回滚需要主人凭据，不再全自动** |
| 12. 归档镜像仓（需主人确认，不写 `~/.claude`） | 先确认步骤 4–11 稳定且不再需要旧插件；把镜像仓移入归档目录（如 `mv ~/Data/Project/claude-plugin-agent-memory ~/Data/Project/archive/claude-plugin-agent-memory-20261222`）；若 `claude-plugin-agent-memory` marketplace 仍注册，先移除或确认其已不指向使用中的插件 | 镜像仓目录不再位于原路径；bundle 存档可还原 | `mv` 移回原路径；若曾卸载旧插件，按步骤 11 回滚重装（镜像仓 1.0.4 文件完整） |
| 13. 开发仓提交（可选，仅本地） | `git status --short` 确认范围后本地 commit；推送需主人单独拍板 | 本地提交完成；不 push（除非主人同意，注意方案 B 会把 33 个镜像仓提交推到 GitHub） | 未推送前 `git reset --hard` |

## 5. 会改动 `~/.claude` 的步骤（属于本机环境，需主人确认）

以下步骤会改本机 Claude 配置/状态，执行前须主人确认：

- **步骤 4**：`claude plugin marketplace remove claude-code-mods` → 改 `~/.claude/settings.json`（`extraKnownMarketplaces`、`enabledPlugins`、`pluginConfigs` 中 turn-timing 项可能被删）、`installed_plugins.json`、`known_marketplaces.json`、`~/.claude/plugins/cache/`。
- **步骤 5**：`claude plugin marketplace add ~/Data/Project/claude-code-mods` → 写 `extraKnownMarketplaces`、`known_marketplaces.json`。
- **步骤 6**：`claude plugin install/configure turn-timing@claude-code-mods` → 写 `enabledPlugins`、`pluginConfigs`、`installed_plugins.json`。
- **步骤 7**：`claude plugin disable agent-memory@claude-plugin-agent-memory` → 写 `enabledPlugins`。
- **步骤 8**：`claude plugin install agent-memory@claude-code-mods` → 写 `enabledPlugins`、`installed_plugins.json`、`known_marketplaces.json`（directory 源无 cache 拷贝，原地加载）。
- **步骤 9**：`claude plugin configure agent-memory@claude-code-mods` → 写 `settings.json` 的 `pluginConfigs["agent-memory@claude-code-mods"]` 及 macOS Keychain / `~/.claude/.credentials.json`（`userKey`）。
- **步骤 11**：`claude plugin uninstall agent-memory@claude-plugin-agent-memory` → 删除 `enabledPlugins` 项、`installed_plugins.json` 记录、旧 `pluginConfigs` 项、旧 Keychain 密钥、旧 data 目录（若有）。
- **步骤 10/12 附带**：新会话运行会在 `~/.claude/plugins/store/` 写入新身份的 store 文件；步骤 12 若仍保留 `claude-plugin-agent-memory` marketplace，其指向路径失效会影响后续使用。

## 6. 需要主人拍板的事项

1. **marketplace 同名冲突怎么取舍**：是否接受把 `claude-code-mods` 从 GitHub 来源换成开发仓本地目录来源（需要临时移除 GitHub 来源、重装并恢复 `turn-timing@claude-code-mods` 的 9 项非敏感配置）；若不接受，是否愿意承担改 marketplace 名的破坏性后果（影响远程用户与现有插件 ID）。
2. **敏感 `userKey` 重新录入**：新 ID 的 `userKey` 必须由主人重新粘贴/输入（无法自动迁移）；主人是否可配合在第 9 步现场录入。
3. **直接卸载旧插件还是先保留禁用态**：建议验证通过后先保持旧 `agent-memory@claude-plugin-agent-memory` 为 disabled（保留自动回滚），运行一段时间后再决定是否卸载；卸载会删除旧配置与密钥，回滚需重录 `userKey`。
4. **33 个提交历史的保留方式**：选 A（仅 bundle 存档，推荐）、B（合并进开发仓 `archive/` 子目录，会把 33 个提交带进开发仓历史并在下次 push 时推到 GitHub）或 A+C（bundle + 移目录归档）。
5. **合并后 marketplace.json 元数据对齐**：开发仓 `category: memory` + 9 关键词与镜像仓 `category: productivity` + 6 关键词不一致（同步脚本演练已报 diff 并返回 1）。归档镜像仓后以开发仓为准；是否需要此前先把镜像仓 marketplace.json 对齐后提交（本方案未改镜像仓）。
6. **后续是否推送开发仓**：本方案与本次任务只做本地提交；`archive/` 合并提交（若选方案 B）和后续改动是否推送 GitHub 需主人单独决定。
7. **镜像仓最终处置**：移动到归档目录（保留 `.git` 与目录）还是只保留 bundle 后删除目录；建议保留目录 + bundle 至少一个回滚窗口。
