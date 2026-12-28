# 个人 Skill 库

把个人工程经验、判断方法和协作习惯沉淀为 AI 编程助手可复用的规则与技能。

## 设计理念

- **按需介入**。日常任务直接处理。遇到跨领域问题，再协调多项专长。
- **用问题传递经验**。把容易遗漏的判断写成简短提示。例如，审查接口变更时，先问“哪些调用方依赖了这个默认值？”
- **保留独立判断**。明确目标和授权边界，允许助手质疑前提，也允许它在证据充分时建议维持现状。
- **检验实际效果**。用相同任务对照不同配置，观察技能能否减少遗漏，以及是否引入了额外工作。

## 体系架构

[全局规则](rules/AGENTS.md) 约定所有任务的协作方式。具体任务可以直接处理、调用单项技能，或由 [s-mode](skills/s-mode) 协调。技能按需组合，任务可以在方案、审查或实施等任一阶段结束。

```mermaid
flowchart TD
    E["个人工程经验、认知方式与价值判断"] --> R["全局规则 · AGENTS.md"]
    R --> T{"当前任务"}
    T -->|日常任务| D["直接处理"]
    T -->|目标明确| S["直接调用单项技能"]
    T -->|需要协调| M["认真模式 · s-mode"]
    M --> D
    M --> K["按需选用技能"]
    S --> K
    K --> A["通用方法<br/>需求探索、设计、诊断"]
    K --> W["写作陪练"]
    K --> B["专项审查<br/>方案、架构、代码、API、图形"]
    K --> C["工程实践<br/>调试、测试、代码简化"]
    K --> F["工作流与知识管理<br/>知识、发布、部署、周报"]
```

[验证与评估](#验证与评估)覆盖规则、技能与调度行为。各阶段如何衔接，见[调度设计](design/s-mode.md)。

## 如何使用

以一次接口变更为例，根据希望助手做到哪一步选择入口。

```text
给这个接口的文档补一个调用示例。

$api-review 检查这次导出变更会影响哪些调用方。

$s-mode 设计一套兼容旧调用方的新接口，审查后给出方案，先不改代码。
```

## 能力地图

需要多项专长协作时可点名 [s-mode](skills/s-mode)。下表按任务目标列出可单独调用的技能，标有“上游”的技能来自 [agent-skills](https://github.com/addyosmani/agent-skills)。

### 通用方法

| 我想做什么 | 技能 |
| --- | --- |
| 通过追问澄清需求和约束 | [interview-me](agent-skills/skills/interview-me)（上游） |
| 自己写文章，练习提炼观点、组织材料和修改初稿 | [writing-coach](skills/writing-coach) |
| 比较可行方案，权衡成本与收益 | [design-anything](skills/design-anything) |
| 从异常现象追查根因 | [diagnose-anything](skills/diagnose-anything) |

### 专项审查

| 我想做什么 | 技能 |
| --- | --- |
| 在实施前找出方案中的漏洞 | [plan-review](skills/plan-review) |
| 评估已有系统的依赖关系与职责边界 | [arch-review](skills/arch-review) |
| 检查代码变更中的缺陷与回归风险 | [code-review](skills/code-review) |
| 检查公共接口契约与调用方兼容性 | [api-review](skills/api-review) |
| 审查渲染管线、图形算法与 GPU 实现 | [graphics-review](skills/graphics-review) |

### 工程实践

| 我想做什么 | 技能 |
| --- | --- |
| 在浏览器中复现和定位前端运行时问题 | [frontend-debug](skills/frontend-debug) |
| 根据项目风险和维护成本设计测试 | [test-design](skills/test-design) |
| 在保持行为的前提下简化代码 | [code-simplification](agent-skills/skills/code-simplification)（上游） |

### 工作流与知识管理

| 我想做什么 | 技能 |
| --- | --- |
| 检索、复核和沉淀项目知识 | [living-context](skills/living-context) |
| 发布 npm 包 | [npm-release](skills/npm-release) |
| 部署站点 | [site-deploy](skills/site-deploy) |
| 根据 Git 记录生成工作周报 | [weekly-report](skills/weekly-report) |

## 安装与同步

在 Windows PowerShell 中执行。已克隆仓库但子模块为空时先运行 `git submodule update --init`。

```powershell
git clone --recurse-submodules https://github.com/cyanfish-x/skills.git
Set-Location skills
.\sync-skills.ps1 -DryRun
.\sync-skills.ps1
```

[同步脚本](sync-skills.ps1) 的 `$EnabledSkills` 是启用清单的唯一来源，也可双击 [sync-skills.bat](sync-skills.bat) 调用脚本。同步涉及三处。

- `~/.agents/skills/` 使用 NTFS Junction。脚本清理指向本仓库且已停用的链接。遇到同名实体目录会输出 `[SKIP]`，先确认归属和保留方案再处理。
- AGY 通过 `~/.gemini/config/skills.json` 中的 `path` 和 `include_only` 挂载源码。脚本会按清单重写该配置。
- [全局规则模板](rules/AGENTS.md) 替换仓库路径后分发到 `~/.gemini/GEMINI.md`、`~/.zcode/AGENTS.md`、`~/.codex/AGENTS.md` 和 `~/.claude/CLAUDE.md`。各客户端能否自动选择技能还取决于其发现机制。

## 开发与维护

1. 自研技能放在 `skills/<name>/SKILL.md`，目录与技能同名。描述写清适用场景和易混边界。按需增加 `agents/openai.yaml`、`references/`、`scripts/`、`assets/` 或 `tests/`。
2. [agent-skills](https://github.com/addyosmani/agent-skills) 为上游子模块，保留原目录。需要跟进上游时运行 `git submodule update --remote agent-skills` 并审查指针变化。
3. 启停技能时更新 `$EnabledSkills` 和 README 中的体系架构与能力地图。设计取舍放入 [design/](design)，跨技能行为变化补充[路由回归场景](tests/routing.md)。
4. 修改技能、全局规则或清单后从仓库根目录运行 `.\sync-skills.ps1`。只改源文件。仓库维护规范见 [AGENTS.md](AGENTS.md)。

### ZCode 子 Agent

[agents/](agents) 中每个文件定义一个子 Agent。可参考 [fast-worker](agents/fast-worker.md)，将文件查找、按指令修改和测试结果汇总等机械性任务交给轻量模型。

Frontmatter 必填 `name`、`description` 和 `model`，可选 `thoughtLevel` 和 `tools`。主模型根据 `description` 判断何时分派，正文为系统提示词。

子 Agent 模板需单独复制到 `~/.zcode/agents/`，并将 `model` 改为本机可用的模型 ID。更新模板后手动同步本机实例。

## 验证与评估

修改仓库后，在根目录运行 [`.\tests\check-repo.ps1`](tests/check-repo.ps1) 完成 L1 和 L2。L3 按变更范围单独抽检。

| 层级 | 要回答的问题 | 验证方式 |
| --- | --- | --- |
| L1 结构自检 | 技能声明、清单和文档是否一致？ | 检查启用清单、元数据、相对链接和全局规则模板 |
| L2 脚本测试 | 同步和配套脚本能否按预期运行？ | 在临时沙盒实测同步，运行 Node.js 单元测试 |
| L3 行为评估 | 助手能否选对技能、适时停止？判断质量有无提升？ | 调度规则或技能描述变更时做[路由回归](tests/routing.md)，大改探针或更换主力模型时做[探针抽检与盲评](tests/probe-eval.md) |

## License

自研部分见 [MIT License](LICENSE)。`agent-skills/` 子模块遵循上游仓库的分发许可。
