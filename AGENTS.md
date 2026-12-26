# skills 仓库规范

## 部署与同步（唯一入口）
- 当用户要求在本仓库**部署、安装或同步技能/规则**时，一律在仓库根目录执行 `.\sync-skills.ps1`（预览变更可加 `-DryRun`）。
- **禁止**手工复制技能目录或手动创建 Junction。
- 若新环境拉取后 `agent-skills/` 为空目录，先执行 `git submodule update --init`，再运行 `.\sync-skills.ps1`。
- 若 `.\sync-skills.ps1` 对 `~/.agents/skills/` 下已存在的实体目录输出 `[SKIP]`，先向用户确认再删除旧目录并重跑脚本接管为 Junction。

## 目录结构与维护约束
- `skills/` 存放自研 skill（每个子目录须包含 `SKILL.md`）。
- `agent-skills/` 为上游 git 子模块（`addyosmani/agent-skills`），禁止直接修改子模块内部文件。
- `sync-skills.ps1` 中的 `$EnabledSkills` 是启用清单的唯一数据源。脚本管理 `~/.agents/skills/` 下的 NTFS Junction，并生成 AGY 声明式挂载配置 `~/.gemini/config/skills.json`。
- `rules/AGENTS.md` 是全局规则模板，脚本替换仓库路径后分发到 AGY、ZCode、Codex 和 Claude Code。根目录的 `AGENTS.md` 只约束本仓库。
- 修改 `skills/`、`rules/` 或 `$EnabledSkills` 后，务必运行一次 `.\sync-skills.ps1`，确保技能挂载与全局规则保持同步。

## 仓库自检与测试
- **L1+L2 综合自检（改仓库后必跑）**：执行 `.\tests\check-repo.ps1`，校验 `$EnabledSkills`、Frontmatter、`agents/openai.yaml`、相对链接零死链与参考文档一跳可达、全局规则模板，并在临时沙盒实测 `sync-skills.ps1`，默认串联运行全部 `tests/*.test.mjs` 脚本单测（仅跑结构自检可加 `-SkipNodeTests`）。
- **L2 单独跑脚本单测**：执行 `node --test tests/site-deploy.test.mjs tests/scripts-safety.test.mjs`。
- **L3 路由与探针抽检（按需）**：改写 `s-mode`、全局规则第 9 条或技能 `description` 时用 `tests/routing.md` 复核；大改元技能探针或换代模型时用 `tests/probe-eval.md` 抽检。
