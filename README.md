# skills

个人 AI agent skill 集合，配合 Antigravity（AGY）、ZCode、Claude Code 等使用。
通过根目录的 [sync-skills.ps1](sync-skills.ps1)（或双击 [sync-skills.bat](sync-skills.bat)）一键双端同步：
- `~/.agents/skills/`：建立 NTFS Junction（通用 Agent 消费侧）
- `~/.gemini/antigravity/skills/`：`robocopy /MIR` 实体镜像（AGY 消费侧）

## 目录结构

```
skills/            自研 skill（每个子目录一个，含 SKILL.md）
agent-skills/      上游 addyosmani/agent-skills 的 git 子模块（只存指针，不复制内容）
sync-skills.ps1    双端技能一键同步脚本（维护 $EnabledSkills 清单）
sync-skills.bat    Windows 一键双击入口
agents/            子 agent 定义
design/            living-context 的版本设计笔记（非 skill）
```

## 自研 skill


| Skill                                     | 说明                                                                      |
| ----------------------------------------- | ----------------------------------------------------------------------- |
| [frontend-debug](skills/frontend-debug)   | 前端浏览器 bug 的假设驱动调试：注入埋点 → 用户复现 → 读日志验证/证伪猜想，迭代定位根因                       |
| [graphics-review](skills/graphics-review) | 面向 Three.js / WebGPU / TSL / WebGL2 的图形学六维专项审查清单                        |
| [image-compress](skills/image-compress)   | 用 sharp 压缩图片；`--max-bytes` 时自动降质量逼近目标体积，格式转换与缩放仅在明确要求时进行                |
| [living-context](skills/living-context)   | 项目知识的检索、核验与局部维护：复用非显然约束与历史决策，按需沉淀高价值根因与结论                               |
| [npm-release](skills/npm-release)         | 通用 npm 发版助手：识别包管理器与发版脚本，bump semver、整理 CHANGELOG、打 tag、建 GitHub Release |
| [site-deploy](skills/site-deploy)         | 前端站点部署：构建产物经 rclone 增量同步到服务器，可选腾讯云 CDN 路径刷新                             |
| [weekly-report](skills/weekly-report)     | 按本机 git 账户上周（或指定区间）的提交生成中文工作周报，按功能模块分组润色                                |




## 引用上游 skill（agent-skills 子模块）

[agent-skills](agent-skills) 是指向 [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills)
的 git 子模块，仓库里只保存一个 commit 指针。实际启用的自研与上游 skill 清单统一在
[sync-skills.ps1](sync-skills.ps1) 的 `$EnabledSkills` 中维护，不在清单里的上游 skill 不会被同步。

## 常用操作

```powershell
# 新机器初始化
git clone --recurse-submodules https://github.com/cyanfish-x/skills.git
.\sync-skills.ps1              # 一键双端同步（或 .\sync-skills.ps1 -DryRun 预览）

# 新增/删除 skill：更新 skills/ 与 sync-skills.ps1 中的 $EnabledSkills 后同步
.\sync-skills.ps1

# 跟进上游更新
git submodule update --remote agent-skills
git add agent-skills && git commit
.\sync-skills.ps1
```

脚本面向 Windows PowerShell，重复执行幂等；只管理清单内的 Junction（不覆盖第三方实体目录）与 AGY 镜像目录。自研 skill 修改后、`~/.agents/skills/` 通过 Junction 即时生效，AGY 侧镜像再跑一次 `.\sync-skills.ps1` 即可更新。

## 子 agent（agents/）

[agents/](agents) 每个文件定义一个子 agent，格式与 ZCode 插件内置 agent 一致：
frontmatter 含 `name`、`description`（主模型靠它判断何时分派）、`model`、
`thoughtLevel`、`tools`，正文为系统提示词。[fast-worker](agents/fast-worker.md)
是通用模板——把机械性任务（查找/读取/按指令改文件、跑命令汇总输出）交给轻量
快速模型执行，接入时在 frontmatter 填入本机可用的模型 ID 即可，不填则继承主会话模型。

用户级接入路径为 `~/.zcode/agents/`。junction 只能链接目录、无法链接单个文件，
所以本目录内容需手动复制过去；仓库侧是未绑定模型的模板，`~/.zcode/agents/`
下是绑定模型的实例，改模板后记得同步实例。

## License

自研部分见 [MIT License](LICENSE)。`agent-skills/` 子模块内容归上游仓库所有，
遵循其自身的分发许可。