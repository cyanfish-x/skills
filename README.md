# skills

个人 AI agent skill 集合，配合 Antigravity（AGY）、ZCode、Claude Code 等使用。
通过根目录的 [sync-skills.ps1](sync-skills.ps1)（或双击 [sync-skills.bat](sync-skills.bat)）一键同步：
- `~/.agents/skills/`：建立 NTFS Junction（通用 Agent 消费侧）
- `~/.gemini/antigravity/skills/`：`robocopy /MIR` 实体镜像（AGY 消费侧）
- `~/.gemini/GEMINI.md` 与 `~/.zcode/AGENTS.md`：分发全局用户规则（源文件 `rules/AGENTS.md`）

## 目录结构

```
skills/            自研 skill（每个子目录一个，含 SKILL.md）
agent-skills/      上游 addyosmani/agent-skills 的 git 子模块（只存指针，不复制内容）
sync-skills.ps1    一键同步脚本（维护 $EnabledSkills 清单，并分发全局规则）
sync-skills.bat    Windows 一键双击入口
AGENTS.md          本仓库的 agent 规范
rules/             全局用户规则源文件（分发到 AGY 与 ZCode）
agents/            子 agent 定义
design/            living-context 的版本设计笔记（非 skill）
```

## 自研 skill

| Skill                                     | 说明                                                                      |
| ----------------------------------------- | ----------------------------------------------------------------------- |
| [frontend-debug](skills/frontend-debug)   | 前端浏览器 bug 的假设驱动调试：注入埋点 → 用户复现 → 读日志验证/证伪猜想，迭代定位根因                       |
| [api-review](skills/api-review) | 盘点公共 API，审查调用体验、接口设计与版本兼容性 |
| [arch-review](skills/arch-review) | 只读架构体检与全库审计，追踪调用链、状态归属和演进风险 |
| [design-anything](skills/design-anything) | 从目标和约束出发，研究成熟范本、权衡长期成本并验证设计 |
| [test-design](skills/test-design) | 按项目风险设计、建设与精简测试体系，让测试资产随功能演进 |
| [graphics-review](skills/graphics-review) | 面向 Three.js / WebGPU / TSL / WebGL2 的图形学六维专项审查清单                        |
| [image-compress](skills/image-compress)   | 用 sharp 压缩图片；`--max-bytes` 时自动降质量逼近目标体积，格式转换与缩放仅在明确要求时进行                |
| [living-context](skills/living-context)   | 项目知识的检索、核验与局部维护：复用非显然约束与历史决策，按需沉淀高价值根因与结论                               |
| [npm-release](skills/npm-release)         | 通用 npm 发版助手：识别包管理器与发版脚本，bump semver、整理 CHANGELOG、打 tag、建 GitHub Release |
| [site-deploy](skills/site-deploy)         | 通用前端站点部署：可选构建后经 rclone 增量同步到服务器，支持 Cloudflare 或腾讯云 CDN 缓存刷新             |
| [weekly-report](skills/weekly-report)     | 按本机 git 账户上周（或指定区间）的提交生成中文工作周报，按功能模块分组润色                                |

## 引用上游 skill（agent-skills 子模块）

[agent-skills](agent-skills) 是指向 [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills)
的 git 子模块，仓库里只保存一个 commit 指针。实际启用的自研与上游 skill 清单统一在
[sync-skills.ps1](sync-skills.ps1) 的 `$EnabledSkills` 中维护，不在清单里的上游 skill 不会被同步。

## 全局规则（rules/）

[rules/AGENTS.md](rules/AGENTS.md) 是全局用户规则的源文件，`sync-skills.ps1` 会把它分发到
`~/.gemini/GEMINI.md`（AGY）和 `~/.zcode/AGENTS.md`（ZCode）。要调整规则只改源文件再重跑
`.\sync-skills.ps1`，不要直接改分发后的两个文件（下次同步会被覆盖）。
它与仓库根目录的 [AGENTS.md](AGENTS.md)（本仓库的 agent 规范）不是同一个文件。

## 常用操作

```powershell
# 新机器初始化（若 agent-skills/ 为空目录，先执行 git submodule update --init）
git clone --recurse-submodules https://github.com/cyanfish-x/skills.git
.\sync-skills.ps1              # 一键同步（或 .\sync-skills.ps1 -DryRun 预览变更）

# 新增/删除 skill：更新 skills/ 与 sync-skills.ps1 中的 $EnabledSkills 后同步
.\sync-skills.ps1

# 修改 rules/ 后重新分发全局规则
.\sync-skills.ps1

# 跟进上游更新
git submodule update --remote agent-skills
git add agent-skills && git commit
.\sync-skills.ps1
```

脚本面向 Windows PowerShell，重复执行幂等。按仓库约定，技能的部署与同步一律走这个脚本，
不要手工复制目录或手动建 Junction。具体行为：

- `~/.agents/skills/`：只为清单内的技能建 Junction，并清理指向本仓库、但已从清单移除的
  Junction；同名实体目录不覆盖（输出 `[SKIP]`），删除旧目录后重跑才会接管。
- AGY 镜像目录：完全按清单对齐，不在清单里的目录会被移除。
- 全局规则：目标文件与 `rules/AGENTS.md` 哈希不同时才覆盖。
- `-DryRun`：只预览变更，不落盘。

自研 skill 修改后、`~/.agents/skills/` 通过 Junction 即时生效，AGY 侧镜像再跑一次 `.\sync-skills.ps1` 即可更新。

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
