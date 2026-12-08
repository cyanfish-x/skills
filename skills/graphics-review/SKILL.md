---
name: graphics-review
description: 面向 Three.js / WebGPU / TSL / WebGL2 实时渲染与计算机图形学代码的六维专项审查清单。覆盖坐标系与 UV 约定、色彩空间与能量守恒、数值稳定性与信号滤波、渲染状态与阴影几何、GPU 显存与帧预算、WebGPU/WebGL2 双端兼容。用于审查 Shader、TSL 节点、LUT / 后处理 Pass、体积云、大气散射、光照/IBL/阴影系统，与通用 code-review-and-quality 互补。在用户说"图形学审查""渲染审查""查一下 shader/pass/管线""graphics review"或提交渲染核心代码前使用。
---

# 实时渲染与图形学专项审查（graphics-review）

面向 Three.js（WebGPU + TSL / WebGL2）与实时图形学研究的专业代码审查清单，专抓**编译通过、单测绿灯、但上屏画面直接翻车或显存崩溃**的图形学暗坑。

> **职责边界**：通用软件工程审查（命名、可读性、安全/XSS、通用单测、JS 逻辑）交给 `code-review-and-quality`；本 skill 聚焦 GPU 渲染管线、物理光照、数值计算与显存生命周期。

---

## 六维审查清单（逐项过筛）

### 1. 坐标系与 UV 约定（Coordinate & UV Hygiene）

防止上下翻转、空间错位、深度穿模、法线反向：

- [ ] **RenderTarget 离屏写入与采样坐标系一致**：WebGPU + TSL 全屏离屏 Pass 统一用 `screenUV`（避免直接用 `PlaneGeometry` 的 `uv()` 导致 `RenderTarget` 纹理在 WebGPU 下 Y 轴上下颠倒）。
- [ ] **深度范围约定统一**：从 Depth Texture 重建世界坐标时，确认 WebGPU NDC 深度为 `[0, 1]`、WebGL 为 `[-1, 1]`，不混用硬编码公式。
- [ ] **坐标手性与方向约定一致**：明确 Y-up（Three.js 标准）还是 Z-up / ECEF；方位角（Azimuth）、球面 UV 映射的正逆变换在“写入 Pass”和“采样 Shader”中必须严格互逆。
- [ ] **法线空间与朝向一致**：区分切线空间/世界空间/视图空间法线；法线贴图确认 OpenGL (+Y) vs DirectX (-Y) 约定；球体内部天空穹顶确认 `BackSide`。

### 2. 色彩空间与能量守恒（Color Space & Energy Conservation）

防止发灰、过曝、穿山漏光、塑料感：

- [ ] **离屏物理/LUT Pass 必须关闭 ToneMapping**：烘焙线性 HDR 数据（Transmittance、Multi-Scattering、Sky-View、Irradiance、Aerial Perspective）时，必须临时设 `renderer.toneMapping = NoToneMapping` 且材质 `toneMapped = false`，渲染后还原。
- [ ] **光源不重复计算（No Double-Counting）**：烘焙 IBL / PMREM 环境贴图时，**不要把高 HDR 太阳圆盘（Sun Disk）烘进环境贴图**；太阳直射高光统一交给带 Shadow Map 的 `DirectionalLight`，避免山体/建筑遮挡太阳后仍从 IBL 穿墙漏出镜面反光。
- [ ] **Linear vs sRGB 边界清晰**：Shader 内物理计算全部在线性空间完成；`HalfFloatType` / `FloatType` 物理 LUT 保持 `NoColorSpace`。
- [ ] **物理归一化与地表反弹**：瑞利/米氏相函数确保球面积分为 1；球形行星大气在视线击中虚拟地表时需叠加 `GroundAlbedo` 受光反射，避免地平线以下落入纯黑断层。

### 3. 数值稳定性与信号滤波（Numerical Stability & Signal Filtering）

防止 `NaN` 扩散整屏黑块、步进条纹、远景莫尔纹与贴纸感：

- [ ] **防 `NaN` / `Inf` 域保护**：所有 `sqrt(x)` 做 `max(x, 0.0)`，所有 `acos(x)`/`asin(x)` 做 `clamp(x, -1.0, 1.0)`，所有分母做 `max(denom, 1e-4)`（单个 `NaN` 像素经过 Bloom / TAA / Mipmap 会扩散成整屏黑块）。
- [ ] **`HalfFloat16` 溢出检查**：`HalfFloat` 最大值约 `65504`，最小正规数约 `6.1e-5`；避免中间乘积溢出或下溢为 0。
- [ ] **指数衰减介质使用非均匀步长**：Raymarching 穿过近地高密度介质（如大气米氏层 $H_m = 1.2\text{ km}$、低空雾）时，优先用二次方/指数步长分布替代等距步长，消除地平线积分过曝与条带。
- [ ] **高频信号必须滤波**：
  - 程序化几何图案（棋盘格、网格线、条纹）必须用 `fwidth` 解析滤波（如盒式积分），防止低掠射角莫尔纹；
  - 写实细节贴图必须开启 Mipmap 与各向异性过滤（Anisotropic Filtering）。
- [ ] **高频光斑不交给低分辨率 LUT**：太阳圆盘、紧贴太阳的日冕峰值等亚纹素高频特征应在逐像素穹顶 Shader 中解析叠加（带日面边缘昏暗），不要指望低分 Sky-View LUT 表达。

### 4. 渲染状态与阴影/视锥几何（Render State & Shadow Geometry）

防止状态污染、视锥裁切消失、阴影锯齿与漏光：

- [ ] **离屏 Pass 状态严格保存与恢复**：凡修改 `renderer.getRenderTarget()`、`toneMapping`、`autoClear`、`xr.enabled` 的工具类，必须在 `render()` 结束后原样恢复。
- [ ] **无穷远物体标志位正确**：天空穹顶 / 星空球关闭 `depthWrite: false`、设置 `frustumCulled = false`、并跟随相机位置 `followCamera(camera.position)`。
- [ ] **阴影相机几何包住所有遮挡体**：`DirectionalLight` 的 `lightDistance` 与 `shadow.camera` 视锥必须落在外围山脉/建筑之外，避免低仰角时遮挡体掉到阴影相机背面。
- [ ] **大场景阴影防马赛克**：跨度超过百米的场景避免用单张 Shadow Map 硬扛，优先使用 `CSMShadowNode` 级联阴影 + `normalBias`（治斜坡条纹）+ 适度 `radius`，并在 `resize` 时调用 `updateFrustums()`。

### 5. GPU 显存与帧预算（GPU Lifecycle & Frame Budget）

防止掉帧卡顿、GC 抖动与 `WebGPU Device Lost`：

- [ ] **脏标记按需烘焙**：LUT、PMREM、噪声纹理必须按依赖参数拆分脏标记（如大气介质脏 vs 太阳角度脏），保证静态帧 0 重烘开销。
- [ ] **热路径零分配**：`setAnimationLoop` / 每帧 `update()` 内禁止 `new Vector3()`、`clone()`、新建材质/几何体/对象字面量；复用类内缓存字段或提供零分配只读 getter。
- [ ] **`dispose()` 全链路闭环**：每个创建 GPU 资源的类都必须实现 `dispose()`，逐一释放 `Geometry`、`Material`、`RenderTarget`、`Texture`、`PMREMGenerator`、`CSMShadowNode`、`Light`，尤其检查 `resize` 与动态重建时的旧资源释放。
- [ ] **分辨率与步数预算合理**：高开销屏幕空间 Pass（体积云、SSAO、多步 Raymarching）评估分辨率缩放、Blue Noise 抖动与时域重投影，避免 4K 屏打满填充率。

### 6. WebGPU + WebGL2 双端兼容（Backend Portability）

防止“本机 WebGPU 正常，用户 WebGL2 回退黑屏”：

- [ ] **TSL 节点类型严谨**：避免依赖隐式标量/向量广播（如对 `vec3` 直接调标量 `exp`/`smoothstep`），通过 `tsc --noEmit` 严查。
- [ ] **Compute Shader 回退策略**：若阶段性引入 WebGPU Compute Shader / `StorageTexture`，需明确提供 WebGL2 Fragment 回退路径或显式降级提示。
- [ ] **纹理与 RenderTarget 格式双端安全**：确认 `HalfFloatType`、`LinearFilter`、`ClampToEdgeWrapping` 等组合在 WebGPU 与 WebGL2 下均可滤波且可作为渲染目标。

---

## 审查输出格式

按严重度分级输出，每条给出**文件路径 + 行号 + 画面/显存后果 + 具体修法**：

- **Blocker（必改）**：会导致画面错误（翻转/黑块/NaN/漏光）、显存泄漏或 WebGL2 崩溃的问题。
- **Major（建议提交前改）**：明显的画质瑕疵（锯齿、莫尔纹、过曝、热路径每帧分配）或架构隐患。
- **Minor（可后续迭代）**：可微调的艺术参数、精度优化或结构整理。
