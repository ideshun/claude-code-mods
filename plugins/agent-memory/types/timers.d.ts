/**
 * 插件运行环境（Claude Code 引擎）不携带 DOM/Node 全局定时器声明，
 * `waitForInitReady` 的超时兜底需要 setTimeout，在此显式声明。
 */
declare function setTimeout(callback: () => void, timeout: number): unknown
