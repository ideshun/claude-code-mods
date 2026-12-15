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

```bash
rsync -a --delete \
  --exclude='.git' \
  --exclude='.claude-plugin/types' \
  --exclude='.claude-plugin/marketplace.json' \
  --exclude='.gitignore' \
  --exclude='scripts' \
  plugins/agent-memory/ \
  ../claude-plugin-agent-memory/

claude plugin marketplace update claude-plugin-agent-memory
claude plugin update agent-memory@claude-plugin-agent-memory
```

## 4. Claude Desktop 实测冒烟项

1. `+ New` 新开空白会话发送消息（含普通文本及 `@目录/@文件`）→ 输入框上方弹出首次关联确认条 → 点击推荐专家后自动发出并正确注入记忆。
2. 打开历史旧会话继续发消息 → 不再弹出首次确认条，直接回复。
3. 顶栏展开专家下拉 → 头部与搜索框固顶，滚轮滚动无抖动。
4. 侧边面板 4 个 Tab（专家 / 记忆 / 资产 / 诊断与开关）展示与操作正常。
5. `/expert status` 返回三服务连通状态与当前专家/任务绑定信息。
