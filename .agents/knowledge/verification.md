# 验证与同步清单

## 1. 自动化全量验证

在 `claude-code-mods` 根目录执行：

```bash
./scripts/verify.sh
```

必须同时满足：
- `claude plugin validate`（marketplace + `turn-timing` + `agent-memory`，含 `--strict`）：**0 errors, 0 warnings**
- `claude plugin test`：`turn-timing` 全部通过，`agent-memory` 全部通过
- `tsc --noEmit`：两个插件均 **0 errors**

## 2. 敏感信息与脱敏检查（正式发版前必跑）

```bash
grep -rn -E "192\.168\.|10\.[0-9]+\.[0-9]+\.|172\.(1[6-9]|2[0-9]|3[01])\.|sk-mem-[A-Za-z0-9]{10,}" \
  plugins/agent-memory --exclude-dir=.claude-plugin/types
```

若命中真实私网 IP、密钥或内部业务项目名，先替换为 RFC 5737 示例 IP（如 `198.51.100.10`）与通用示例名后再提交。

## 3. 同步本地镜像并刷新本机插件

用同步脚本（默认演练，只打印将要做的改动；加 `--apply` 才真正写入）。镜像仓路径可用首个位置参数或环境变量 `MIRROR_REPO_DIR` 传入，默认同级目录 `../claude-plugin-agent-memory`：

```bash
# 演练（只读）：打印将要同步/删除的条目，并校验 marketplace 条目
sh scripts/sync-agent-memory-mirror.sh

# 实际同步：保留镜像仓独有的 .claude-plugin/marketplace.json、.gitignore、scripts/verify.sh
sh scripts/sync-agent-memory-mirror.sh --apply

# 显式指定镜像仓路径（二选一）
sh scripts/sync-agent-memory-mirror.sh --apply ~/Data/Project/claude-plugin-agent-memory
MIRROR_REPO_DIR=~/Data/Project/claude-plugin-agent-memory sh scripts/sync-agent-memory-mirror.sh --apply
```

脚本以开发仓 `plugins/agent-memory/` 为准，删除镜像仓里多出来的插件文件；同步后只读比对开发仓与镜像仓 `.claude-plugin/marketplace.json` 中 agent-memory 条目的 `category` 与 `keywords`，不一致时打印 diff 并以非 0 退出。脚本不执行 `git add`/`commit`/`push`/`tag`，同步后手工在镜像仓检查并提交，再刷新本机插件：

```bash
claude plugin marketplace update claude-plugin-agent-memory
claude plugin update agent-memory@claude-plugin-agent-memory
```

## 4. Claude Desktop 实测冒烟项

1. `+ New` 新开空白会话发送消息（含普通文本及 `@目录/@文件`）→ 输入框上方弹出首次关联确认条 → 点击推荐专家后自动发出并正确注入记忆。
2. 打开历史旧会话继续发消息 → 不再弹出首次确认条，直接回复。
3. 顶栏展开专家下拉 → 头部与搜索框固顶，滚轮滚动无抖动。
4. 侧边面板 4 个 Tab（专家 / 记忆 / 资产 / 诊断与开关）展示与操作正常。
5. `/expert status` 返回三服务连通状态与当前专家/任务绑定信息。
