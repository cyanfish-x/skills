---
name: frontend-debug
description: 前端浏览器 bug 的假设驱动调试。用户描述问题（界面不显示/消失、数据不对、交互不响应、UI 闪烁/滚动错乱、行为不符合预期等）时，读取相关代码提出多个可证伪猜想，自动生成埋点代码注入可疑位置（fetch 上报到本地服务），复现问题后读取落盘日志验证/证伪猜想，迭代定位根因。在用户说"调试前端""排查前端 bug""界面消失了""为什么没生效""这个 bug 怎么回事"等时使用。仅覆盖浏览器端，不支持 Node 后端。
---

# Frontend Debug（前端假设驱动调试）

## 用途

把"反复截图问用户、靠图像识别读 console、来回猜测"的低效调试，升级为**结构化的假设驱动 + 埋点取证**：

1. 先把模糊现象拆成**多个互斥、可证伪**的猜想（H1/H2/H3）
2. 每个猜想配一个**埋点**，采集能区分该猜想的数据
3. 埋点通过 `fetch`（自带 `keepalive: true`，防跳转/关闭丢日志）上报到本地日志服务，落盘成 JSONL
4. 复现一次问题，agent 直接读日志文件用**数值**验证/证伪猜想
5. 迭代直到锁定根因，最后一键清理所有埋点并停服

核心优势：日志是**结构化数值/状态**而非截图，agent 可精确判断，避免人工描述和图像识别的误差。

## 工作流程

### 第 1 步：读代码 + 提猜想

读用户指出的相关代码（或主动搜索定位）。把"现象"翻译成**互斥、可证伪**的猜想，每条写明：**如果是这个原因，日志里会看到什么；如果不是，会看到什么**。

举例（现象："红线跑两轮后消失"）：
- H1 DOM 被清除 → 日志 `document.contains(line)` 出现 `false`
- H2 位置算错 → 日志 `visibleLeft` 超出 `[0, clientWidth]` 或为负
- H3 滚动不同步 → 日志 `scrollLeft` 设置后读回的值不一致

详见 `references/hypothesis_guide.md`。

### 第 2 步：生成并注入埋点

对每个猜想调用 `probe.js` 生成埋点代码（路径相对本 skill 目录）：

```bash
node <skill目录>/scripts/probe.js gen --probe-id H1 --location "setPlaybackDate" \
  --message "cursor position" --fields "absoluteLeft,scrollLeft,visibleLeft" --port 7559
```

常用可选参数：
- `--raf`：额外在 `requestAnimationFrame` 下一帧采样（`H1-nextframe`），排查异步/重渲染
- `--throttle 100` / `--max-hits 20`：高频事件（滚动/拖拽）限流，防止刷屏卡顿
- `--session r1`：标记复现轮次，多轮迭代无需清空旧日志也能区分

stdout 输出带 `// #region probe H1 ... // #endregion` 标记的 JS 片段。**用 Edit 工具把它注入到代码的可疑位置**。

**埋点位置原则**：只埋能区分猜想的关键点，不要满屏埋点。一条猜想 1 个埋点即可。

### 第 3 步：启动日志服务

**必须**在**目标项目根目录**下后台启动服务（日志写到该目录的 `.frontend-debug/logs.jsonl`）：

```bash
node <skill目录>/scripts/log_server.js --port 7559 --reset
```

读 stdout 的 JSON（含 `url`/`port`/`logFile`/`pid`），把 `url`（如 `http://127.0.0.1:7559`）告诉用户。

> 端口冲突会自动 +1 重试，以实际 stdout 的 `port` 为准。生成埋点或停服时如端口非 7559，传对应的 `--port`。

### 第 4 步：复现 → 读日志验证

- **优先自动复现**：若本地页面无需人工登录且当前环境有浏览器子代理/自动化工具，agent 可直接打开页面触发操作，无需打断用户。
- **否则请用户复现**：请用户在浏览器操作触发埋点后，agent 直接用脚本读日志验证（跨平台，无需依赖 `cat`/`grep`）：

```bash
# 读全部日志
node <skill目录>/scripts/probe.js read
# 按 probe_id / 轮次 / 条数过滤
node <skill目录>/scripts/probe.js read --probe-id H1 --session r1 --limit 50
```

每行是一条 JSON：`{ts, probe_id, location, message, data, session_id}`。用 `data` 里的数值对照第 1 步的预期，判定每个猜想证实/证伪。

### 第 5 步：迭代或定位并清理

- 全部证伪 → 缩小范围或提新猜想，回到第 2 步补埋点（服务不用重启）
- 某猜想证实 → 锁定根因，修代码
- 修复后 → **清理所有埋点**、停止服务并删除 `.frontend-debug/` 目录（临时调试产物不留存、不入 git）：

```bash
# 清理单文件全部埋点（加 --probe-id H1 则仅清 H1）
node <skill目录>/scripts/probe.js clean src/pages/xxx/index.vue

# 全项目扫描清理残留埋点（推荐收尾必跑）
node <skill目录>/scripts/probe.js clean-all

# 优雅停止日志服务并删除 .frontend-debug/ 目录
node <skill目录>/scripts/probe.js stop --port 7559
```

## 埋点原则

1. **catch 静默 + keepalive**：内置 `try/catch`、`.catch(() => {})` 与 `keepalive: true`，服务未开或页面跳转/关闭都不影响业务且不丢日志。
2. **region 标记**：用 `// #region probe <id>` / `// #endregion` 包裹，便于 `clean` / `clean-all` 精确清理。
3. **调完即清**：定位并修复后，务必执行 `clean-all` + `stop`，绝不把埋点或 `.frontend-debug/` 提交进 git。
4. **采集最小集**：只采能区分猜想的字段；避免采集大对象/敏感数据。

## 脚本依赖

- 仅依赖 `node`（`log_server.js` 与 `probe.js` 均只用 Node 内置模块，**零第三方依赖、跨 Windows/macOS/Linux**）。

## 边界

- 仅浏览器端调试。Node/后端日志请用 console/文件直接写，不走本 skill。
- 埋点是临时调试代码，不替代正式日志/监控。
