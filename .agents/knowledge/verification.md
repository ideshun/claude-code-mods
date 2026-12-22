# 验证与隐私检查清单

## 1. 自动化全量验证（每次改动必做）

在 `claude-code-mods` 根目录执行：

```bash
sh scripts/verify.sh
```

必须同时满足：
- `claude plugin validate`（marketplace + `turn-timing` + `agent-memory`，含 `--strict`）：**0 errors, 0 warnings**
- `claude plugin test`：`turn-timing` 全部通过，`agent-memory` 全部通过
- `tsc --noEmit`：两个插件均 **0 errors**

报告时如实写明实际运行的命令、退出码与各部分通过数/失败数。

## 2. 隐私检查清单（发版前后逐项核对）

只有主人明确要求正式发版、准备推送或发布 GitHub Release 时才需要走完本清单；发版前、发版后各核对一次。

**发版前：**
- [ ] 核对将要提交/推送的文件清单（`git status --short`、`git diff --cached --name-only`），确认没有误带的个人配置或备份目录（如 `~/Data/Project/_archive/merge-backup-20261222/`）。
- [ ] 无真实团队名、专家名、客户或业务项目名（测试与示例使用占位值，如 `/Users/example/…`、`数据库团队`、`MySQL专家`）。
- [ ] 无本机用户目录路径（文档中本机路径写 `~/Data/Project/...`，测试写 `/Users/example/...`）。
- [ ] 无内网地址（`192.168.*`、`10.*`、`172.16-31.*`）或内部域名。
- [ ] 无密钥与凭据（真实 `sk-mem-*`、token 等）。
- [ ] `sh scripts/verify.sh` 全绿，并已记录命令与通过数。
- [ ] 已扫过本次更改：对改动文件执行关键词搜索，确认命中项均为虚构占位值：

```bash
grep -rn -E "192\.168\.|10\.[0-9]+\.[0-9]+\.|172\.(1[6-9]|2[0-9]|3[01])\.|sk-mem-[A-Za-z0-9]{10,}" \
  plugins --exclude-dir=.claude-plugin/types --exclude-dir=node_modules --exclude='*.png'
```

**发版后：**
- [ ] 核对新建的 GitHub Release 正文、tag 与推送的提交内容同样不含上述敏感信息。
- [ ] 本机新开会话或 `/reload-plugins` 后确认插件从开发仓原地加载正常。

## 3. 本机加载与 beta 测试

本仓库是唯一仓库；本机已将仓库根目录注册为本地 directory marketplace，`agent-memory` 与 `turn-timing` 都从 `plugins/<插件名>/` 原地加载，不需要同步脚本或复制文件，也不需要为本地测试改版本号。改完代码后：

- 新开会话，或在当前会话执行 `/reload-plugins`，改动即生效。
- 日常迭代只做本地 `git commit`；不推送、不打 tag、不发 Release。
- 正式发版仅在主人明确要求时执行，顺序为：按需整理提交 → 隐私检查（见上节）→ 提交 → 推送 → 打 tag → 发 GitHub Release；规则详见 `.agents/rules/versioning-and-release.md`。

## 4. Claude Desktop 实测冒烟项

1. `+ New` 新开空白会话发送消息（含普通文本及 `@目录/@文件`）→ 输入框上方弹出首次关联确认条 → 点击推荐专家后自动发出并正确注入记忆。
2. 打开历史旧会话继续发消息 → 不再弹出首次确认条，直接回复。
3. 顶栏展开专家下拉 → 头部与搜索框固顶，滚轮滚动无抖动。
4. 侧边面板 4 个 Tab（专家 / 记忆 / 资产 / 诊断与开关）展示与操作正常。
5. `/expert status` 返回三服务连通状态与当前专家/任务绑定信息。
