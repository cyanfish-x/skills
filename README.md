# 个人 Skill 库

用 `$s-mode` 协调复杂任务。目标明确时可直接点名专业技能，普通任务照常处理。

```text
$s-mode 设计一套兼容旧调用方的新接口，审查后给出方案，先不改代码。
$diagnose-anything 升级打包器后只有 Windows 上的断点漂移，帮我定位根因。
$api-review 检查这次导出变更会影响哪些调用方。
```

## 能力地图

需求探索 → 方案设计 → 工程实施 → 验证验收 → 发布交付。任务可从任意阶段进入或结束。审查、诊断和知识检索可以贯穿多个阶段。详见[调度设计](design/s-mode.md)。

| 用途 | 技能 | 来源 |
| --- | --- | --- |
| 统一调度 | [s-mode](skills/s-mode) | 自研 |
| 通用方法 | [design-anything](skills/design-anything) 设计与取舍、[diagnose-anything](skills/diagnose-anything) 根因诊断 | 自研 |
| 需求探索 | [interview-me](agent-skills/skills/interview-me) | 上游 |
| 方案与架构 | [plan-review](skills/plan-review) 待实施方案、[arch-review](skills/arch-review) 已有系统 | 自研 |
| 专项审查 | [api-review](skills/api-review) 公共契约、[graphics-review](skills/graphics-review) 渲染与 GPU | 自研 |
| 代码质量 | [code-review-and-quality](agent-skills/skills/code-review-and-quality) 变更审查、[code-simplification](agent-skills/skills/code-simplification) 简化重构 | 上游 |
| 调试与测试 | [frontend-debug](skills/frontend-debug) 浏览器运行时、[test-design](skills/test-design) 测试体系 | 自研 |
| 项目知识 | [living-context](skills/living-context) 检索、复核与沉淀 | 自研 |
| 发布与交付 | [npm-release](skills/npm-release) 包发布、[site-deploy](skills/site-deploy) 站点部署 | 自研 |
| 工作报告 | [weekly-report](skills/weekly-report) Git 周报 | 自研 |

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

## 新增与维护

1. 自研技能放在 `skills/<name>/SKILL.md`，目录与技能同名。描述写清适用场景和易混边界。按需增加 `agents/openai.yaml`、`references/`、`scripts/`、`assets/` 或 `tests/`。
2. [agent-skills](https://github.com/addyosmani/agent-skills) 为上游子模块，保留原目录。需要跟进上游时运行 `git submodule update --remote agent-skills` 并审查指针变化。
3. 启停技能时更新 `$EnabledSkills` 和能力地图。设计取舍放入 [design/](design)，跨技能行为变化补充[路由回归场景](tests/routing.md)。
4. 修改技能、全局规则或清单后从仓库根目录运行 `.\sync-skills.ps1`。只改源文件。仓库维护规范见 [AGENTS.md](AGENTS.md)。

## 子 agent（agents/）

[agents/](agents) 每个文件定义一个子 agent，格式与 ZCode 插件内置 agent 一致：
frontmatter 含 `name`、`description`（主模型靠它判断何时分派）、`model`、
`thoughtLevel`、`tools`，正文为系统提示词。[fast-worker](agents/fast-worker.md)
是通用模板——把机械性任务（查找/读取/按指令改文件、跑命令汇总输出）交给轻量
快速模型执行。

用户级接入路径为 `~/.zcode/agents/`。junction 只能链接目录、无法链接单个文件，
所以本目录内容需手动复制过去，并把模板里的 `model`（现为 `haiku`）改成本机可用的
模型 ID；`~/.zcode/agents/` 下是绑定本机模型的实例，改模板后记得同步实例。

## License

自研部分见 [MIT License](LICENSE)。`agent-skills/` 子模块内容归上游仓库所有，
遵循其自身的分发许可。
