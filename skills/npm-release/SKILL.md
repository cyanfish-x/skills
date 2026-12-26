---
name: npm-release
description: >-
  标准 npm 发版流程：前置检查、质量门禁（lint/typecheck/test/build/pack）、Semver
  版本决策与 CHANGELOG 归档、单次 release commit + annotated tag、通过真 TTY 助手完成
  browser 2FA / passkey 的 npm publish，随后 git push --follow-tags 并创建 GitHub Release。
  支持 npm、pnpm、bun 和 yarn 项目。在用户说“发版”“发布新版本”“release”“cut a release”
  “bump patch/minor/major”或 package.json 已升版本但未发布时使用。不用于站点部署（用 site-deploy）。
compatibility: >-
  需要 git 与 npm CLI（可选 gh CLI 创建 GitHub Release）；自动弹窗发布脚本
  scripts/publish-web.ps1 仅支持 Windows PowerShell，非 Windows 走手动 npm publish。
---

# npm-release

标准 npm 发版流程：**检查 → 门禁 → 版本与日志 → 快照 → 打包发布 → 收尾**。
不依赖项目自定义发版脚本；按 `package.json` 实际存在的 scripts 执行，缺项跳过。

## 1. 前置检查（全部通过才继续）

| 检查 | 命令 | 不通过的处置 |
| --- | --- | --- |
| 工作区干净 | `git status --porcelain` | 让用户先 commit / stash，不代提交无关改动 |
| 分支符合惯例 | `git branch --show-current` | 与项目惯例不符时先向用户确认 |
| 与远端同步 | `git fetch --tags && git status -sb` | 若落后远端，先提示用户 pull / rebase |
| 线上版本状态 | `npm view <name> version --registry https://registry.npmjs.org/` | `E404` 视为首次发布；若已有线上版本，记录当前最新版本号供第 3 步对照 |
| `gh` CLI 可用 | `gh auth status` | 未登录仅影响第 6 步建 Release，告警后可继续 |

> **代理优先原则（Windows）**：若系统代理已开启（`HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings` 中 `ProxyEnable = 1`），在当前会话优先注入 `HTTP_PROXY` / `HTTPS_PROXY`，避免 `npm view`、`git`、`gh` 直连间歇性 `ECONNRESET`。

包管理器探测（记为 `<pm>`，后续门禁与打包统一使用）：
- `bun.lock` / `bun.lockb` → `bun`
- `pnpm-lock.yaml` → `pnpm`
- `yarn.lock` → `yarn`
- 其余 → `npm`

## 2. 质量门禁（失败即停）

按 `package.json` 中实际存在的 script 顺序执行：

1. `<pm> run lint`（若有）
2. `<pm> run typecheck` / `type-check`（若有）
3. `<pm> run test` / `test:run`（若有）
4. `<pm> run build`（若有，**必跑**）
5. **产物预览**：`npm pack --dry-run`（确认 `dist/`、`.d.ts`、`package.json` 齐全且无多余文件）

## 3. 版本决策与 CHANGELOG

1. 查看上个 tag 至今的提交（若仓库尚无 tag，直接用 `git log --pretty=format:"%h %s"`）：
   ```bash
   git describe --tags --abbrev=0
   git log <last-tag>..HEAD --pretty=format:"%h %s"
   ```
2. 按 Semver 给出建议：`feat:` → `minor`；仅 `fix:` / `refactor:` / `perf:` → `patch`；含 `!:` / `BREAKING CHANGE` → `major`；也支持直接指定目标版本号（如 `1.0.0`、`0.5.0-beta.1`）。
3. **发版不可逆，必须经用户确认版本号后再改动文件**；确认后执行 `npm view <name>@<新版本> version --registry https://registry.npmjs.org/` 确认目标版本尚未发布（`E404` 表示可发布）。
4. 写入版本号（暂不提交）：
   ```bash
   npm version <patch|minor|major|新版本号> --no-git-tag-version
   ```
5. 更新 `CHANGELOG.md`（若存在）：
   - 采用 **Conventional Changelog 分类 + 人工/Agent 合并润色**：按 `### 破坏性变更` → `### 新功能` → `### Bug 修复` → `### 性能优化` → `### 代码重构` → `### 文档` 顺序分组（**省略空分类**）。
   - 如有模块标识，保留 `*(scope)*` 前缀（如 `- *(auto-loot)* ...`）；将同一功能或问题的碎提交合并成清晰的用户视角描述，过滤对用户无感的 `chore` / 格式化提交（兼顾 merge 与无前缀 commit）。
   - 将 `## [Unreleased]` 下的内容归档为 `## [v<新版本>] - YYYY-MM-DD`，并在顶部保留一个空的 `## [Unreleased]`。
   - 若项目无 `CHANGELOG.md`，跳过改文件，但仍按上述分类格式生成摘要供第 6 步创建 Release notes。

## 4. 固化版本快照（单次 Commit + Annotated Tag）

将版本变更与日志合并为同一个 release commit，确保 tag 指向完整快照：

```bash
git add package.json CHANGELOG.md    # 仅添加实际改动的文件（含 lockfile 如有变化）
git commit -m "chore(release): v<新版本>"
git tag -a "v<新版本>" -m "Release v<新版本>"
```

> 必须使用 `-a` 创建 annotated tag，轻量 tag 无法随 `--follow-tags` 推送。

## 5. 打包并发布到 npm（自动弹窗授权 → 监测续跑）

1. **用项目自己的包管理器打 `.tgz`**（自动处理 `workspace:*` 协议与软链问题），**以命令实际输出的 `.tgz` 文件名为准**（scoped 包 `@scope/name` 会生成 `scope-name-<版本>.tgz`）：
   - `bun`：`bun pm pack`
   - `pnpm`：`pnpm pack`
   - `yarn` / `npm`：`npm pack`
2. **调用独立真 TTY 发布脚本**（会自动读取 Windows 系统代理、弹出浏览器授权/Passkey，成功后自动关闭窗口并返回 0；助手等待退出后继续）：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File "<skill-dir>/scripts/publish-web.ps1" -Tarball "<实际生成的.tgz>"
   ```
   - 非 Windows 或用户明确要手动执行时，打印：`npm publish <实际生成的.tgz> --registry https://registry.npmjs.org/` 并等待确认。
3. **清理临时 `.tgz` 并校验线上版本**（无论发布成功或中止，都应删除本地 `.tgz` 保持工作区干净）：
   ```bash
   rm <实际生成的.tgz>
   npm view <name> version --registry https://registry.npmjs.org/
   ```

## 6. 远端同步与 GitHub Release（收尾）

确认线上已是新版本后，自动接续执行：

```bash
git push --follow-tags
gh release create "v<新版本>" --title "v<新版本>" --notes-file <notes.md>
```

- `notes.md` 直接复用 `CHANGELOG.md` 中对应版本段（或第 3 步确认的摘要），用完即删临时文件。
- 最终验证：`npm view <name> version --registry https://registry.npmjs.org/` 与 `gh release view "v<新版本>"`。

---

## 半途恢复

| 当前状态 | 处理方式 |
| --- | --- |
| `package.json` 已改版本，无 tag 且未 publish | 跳过 `npm version`；补齐 CHANGELOG（如需）→ 第 4 步 Commit & Tag → 发布 → 收尾 |
| 已有 release commit + tag，未 publish | 直接执行第 5 步打包发布 → 第 6 步收尾 |
| npm 已发布，未 push 或无 GitHub Release | 直接执行第 6 步收尾 |

补建历史 Release（不重发 npm）：确保 tag 已在远端，执行 `gh release create "v<版本>" --no-latest --notes-file <notes.md>`。

## 关键坑点

- **为什么统一先 `pack` 再 `npm publish <tgz>`**：`pnpm`/`bun` 的 `node_modules` 软链会导致 `npm publish`（arborist）直接崩溃，而用各自 `pack` 出 `.tgz` 既能正确替换 `workspace:*` 依赖，又能让 `npm publish <tgz>` 完全脱离 `node_modules` 运行。
- **为什么不能在聊天框发 publish 链接**：非交互/管道 stdout 下 `npm publish --auth-type=web` 会把授权 URL 脱敏成 `auth/cli/***` 并立即退出；必须通过 `publish-web.ps1` 拉起真 TTY 独立窗口自动唤起浏览器。
- **Windows URL 协议故障**：若浏览器完全唤不起（系统级 URL 分发静默失效），需重启系统恢复。
