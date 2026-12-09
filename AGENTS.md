# skills 仓库规范

## 部署与同步（唯一入口）
- 当用户要求在本仓库**部署、安装或同步技能/规则**时，一律在仓库根目录执行 `.\sync-skills.ps1`（预览变更可加 `-DryRun`）。
- **禁止**手工复制技能目录或手动创建 Junction。
- 若新环境拉取后 `agent-skills/` 为空目录，先执行 `git submodule update --init`，再运行 `.\sync-skills.ps1`。
- 若 `.\sync-skills.ps1` 对 `~/.agents/skills/` 下已存在的实体目录输出 `[SKIP]`，先向用户确认再删除旧目录并重跑脚本接管为 Junction。

## 目录结构与维护约束
- `skills/` 存放自研 skill（每个子目录须包含 `SKILL.md`）。
- `agent-skills/` 为上游 git 子模块（`addyosmani/agent-skills`），禁止直接修改子模块内部文件。
- `sync-skills.ps1` 中的 `$EnabledSkills` 是启用清单的唯一数据源，同时负责同步到 `~/.agents/skills/`（NTFS Junction）和 `~/.gemini/antigravity/skills/`（`robocopy /MIR` 实体镜像）。
- `rules/AGENTS.md` 是**全局用户规则源文件**（由 `.\sync-skills.ps1` 分发到 `~/.gemini/GEMINI.md` 和 `~/.zcode/AGENTS.md`），注意不要与本仓库根目录的 `AGENTS.md` 混淆。
- 修改 `skills/`、`rules/` 或 `$EnabledSkills` 后，务必运行一次 `.\sync-skills.ps1`，确保 AGY 镜像目录与全局规则保持同步。
