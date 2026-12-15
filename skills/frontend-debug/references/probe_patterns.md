# 埋点模式参考

按问题类型选择采集什么数据。原则：**能区分猜想的最小数据集**。下面给出常见前端 bug 的埋点模板，调用 `probe.js gen` 生成后注入。

## 1. UI 不显示 / 消失 / 闪烁

核心怀疑：DOM 被移除、尺寸塌缩、被遮挡、定位跑出视口。

采集字段（注入到更新该元素的逻辑末尾）：
- `exists`: `document.contains(el)` —— DOM 是否还在文档里
- `w`, `h`: `el.getBoundingClientRect()` 的 width/height —— 是否塌缩为 0
- `x`, `y`: rect 的 x/y —— 是否跑出视口
- `parentH`: `el.parentElement && el.parentElement.clientHeight` —— 父容器是否塌缩（height:100% 依赖它）

判断：
- `exists=false` → DOM 被框架重渲染清除
- `h=0` 或 `parentH=0` → 高度塌缩
- `x/y` 超出视口 → 定位/滚动问题
- 若尺寸位置都正常但仍看不见/点不到 → 查遮挡与样式：采 `getComputedStyle(el)`（`display`/`visibility`/`opacity`/`zIndex`/`pointerEvents`）及 `document.elementFromPoint(x, y)?.tagName`

## 2. 交互不响应（点击/拖拽无效）

核心怀疑：事件没绑定、handler 没触发、入参异常、提前 return。

在 handler 入口埋：
- `triggered`: `1`（常量，确认 handler 被调用）
- 入参：`event.type`、`event.clientX/Y`、业务参数
- 关键条件判断后的标志位（确认走到了哪个分支）

在绑定处埋：`bound: 1`，确认 `addEventListener` / `onmousedown` 执行过。

## 3. 异步 / 时序 / 重渲染

核心怀疑：状态更新异步、框架重渲染清除了元素、滚动动画未完成就取值。

- **链路追踪**：在 async 各步骤前后埋同一 `probe_id`，用 `location` 区分 `step1_before` → `step1_after` → `step2_after`。
- **下一帧复查（最常用）**：生成埋点时直接加 `--raf`，自动在当前帧和 `requestAnimationFrame`（`<id>-nextframe`）各采一次；若 `nextframe` 的 `exists=false` 或坐标突变，即确诊被重渲染覆盖。
- **静默异常兜底**：怀疑异步报错被吞导致界面卡死时，临时挂 `window.onerror` / `unhandledrejection` 采 `e.message` 上报。

## 4. 滚动 / 定位错乱

核心怀疑：滚动条设置后未生效、滚动坐标系不一致、clamp 越界。

采集字段（高频 `scroll`/`mousemove` 事件记得加 `--throttle 100` 或 `--max-hits 20`）：
- `absoluteLeft`: 换算的绝对像素位置
- `scrollLeft` 与 `actualScrollLeft`（设置 `scroll.scrollLeft = x` 后立即读回，两者不等即滚动未生效）
- `clientWidth`、`computed`（最终 `left`）、`maxScroll`（`scrollWidth - clientWidth`）

## 5. 组件状态异常（Vue / React）

- Vue 2/3：在方法/computed 里直接采 `this.xxx`（注意只采值，避免触发无限递归 getter）。
- React：在函数组件体内直接采 `state`/`props`。

## 6. 数据流 / 接口返回

在接口回调里采结构特征（不采整个大对象）：`dataLen: data ? data.length : -1`、`hasField: data && 'uid' in data[0]`、首条关键字段。

## 通用技巧

- **每条猜想配一个 probe_id**（H1/H2/H3），读日志时用 `--probe-id` 过滤互不干扰。
- **多轮复现**：`gen` 时传 `--session r1` / `r2`，用 `probe.js read --session r2` 隔离查看。
- **避免采集超大对象**：只取长度/关键字段/布尔标志，不要 `JSON.stringify(this)`。
