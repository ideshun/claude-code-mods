# Claude Code Hooks 与 Desktop SDK 约束

本仓库插件基于 Claude Code 2.1.321+ 函数钩子 API（已在 2.1.332 / 2.1.345 实测），开发与改动必须遵守以下已验证约束：

## 1. Claude Desktop 冷启动与恢复会话行为

- **冷启动首轮（`spawn=cold`）**：在 Claude Desktop 点 `+ New` 并发送第一条消息时才拉起 CLI 子进程。此时：
  - `session.start` 的 `e.isInteractive` 为 **`false`**（仅终端 REPL 为 `true`）；
  - `session.start` 的 `e.surface` 为 **`null`**；
  - 首轮 `prompt.submit` 触发瞬间，`ui.render(AbovePrompt)` 可能尚未执行，`$.session.surfaces()` 也仍为 `[]`。
  - **严禁**以 `!e.isInteractive` 或 `!hasSurface` 拦截 `prompt.submit` 的桌面端交互功能（如 `pickOnFirstTurn`）。
- **历史会话恢复检测**：通过 `$.session.messages()` 判断会话是否已有历史记录时，**只在 `session.start` 和 `command.run(clear|resume|branch)` 中检测**，不要在 `prompt.submit` 内再次把当轮首条消息误判为历史消息。
- **退出重开懒加载**：Claude Desktop 退出重开停留在历史会话页时，仅静态展示缓存记录，不会拉起底层 CLI 进程，所有插件 UI 会在用户发消息或 `+ New` 唤醒后渲染——属于宿主行为，不要在插件侧做无效重试。

## 2. UI 渲染（`AbovePrompt` / `Pane`）约束

- **`AbovePrompt` 高度控制**：Claude Desktop 对 `AbovePrompt` 容器有最大高度限制；下拉列表窗口必须严格控制在容器内（`agent-memory` 使用 `BAR_LIST_WINDOW = 4` + 紧凑 `xs` 间距），且 `ui.scroll` 每次滚轮事件钳制为 `±1`，避免原生滚动与 `ui.scroll` 互相打架导致抖动。
- **严格 JSX Props 类型**：`<Button plain />` 的 `plain` 类型为 `true | undefined`（不是 `boolean`），条件渲染须拆分为两个 JSX 分支。
- **状态快照隔离**：`$.state` 在单次 hook 派发内使用快照隔离，逻辑状态以模块内 `rt` 为权威实时镜像，同时同步写入 `atom` 驱动 `ui.render` 重绘。

## 3. Hook 预算、卸载安全与数据隔离

- **10 秒 Hook 预算**：所有同步/门控 hook 运行时间受 10,000 ms 预算约束；单次 HTTP 请求 `timeoutMs` 必须钳制在 `1000–8000 ms` 内，且对 `prompt.submit` / `prompt.compose` / `tool.call` 挂 `.catch` 兜底（fail-open），绝不阻塞正常对话。
- **卸载安全**：后台异步任务（目录同步、记忆分页加载、资产加载等）必须把 `read($, ...)` / `update($, ...)` 包裹在 `try/catch` 内，并在每次 `await` 后检查 `gen !== rt.generation || rt.ended`，防止会话结束或测试卸载时抛出未捕获拒绝。
- **密钥与服务隔离**：`userKey`（`X-Tdai-User-Key`）只发往 Hub/Kernel，**绝不**发送给 Knowledge 服务；外部写工具（`am_skill_create`、`am_skill_patch`、`am_skill_files_write`、`am_wiki_write`）必须默认关闭并受运行时门控保护。
