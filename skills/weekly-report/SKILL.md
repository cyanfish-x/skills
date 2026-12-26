---
name: weekly-report
description: 生成中文工作周报。自动识别当前工作区的 git 仓库与本机 git 账户，读取其上周（或指定区间）的提交记录，按业务功能模块分组，合并润色成一份简短的中文周报。这是个人通用 skill，不绑定特定项目，切换工作区后自动适配。在用户说"写周报""生成周报""本周/上周工作总结""weekly report"等时使用。周报按项目分节，编号条目格式，正文以代码块输出。
compatibility: 需要 Python 3（仅标准库）与 git CLI。
---

# Weekly Report（周报生成）

## 工作流程

### 1. 自动定位仓库与作者（无需手填）

- **仓库**支持两种模式：
  - **单仓库**（默认）：仓库 = 当前工作目录。脚本默认在当前目录运行，自动读取该目录所属的 git 仓库。若用户指定了其它仓库路径，用 `--repo <路径>` 传入。
  - **多仓库**（`--repo-dir <工作区根>`）：递归发现该目录下所有 git 仓库并批量采集（推荐用于多项目工作区）；工作区根目录会生成 `.weekly-report-cache.json` 缓存仓库列表，加 `--no-cache` 强制全量扫描。
- **作者 = 本机 git 账户**。脚本自动读取 `git config user.email` / `user.name`。
- 注意：不要假设仓库结构或模块名。一切由脚本在运行时自动识别。

### 2. 采集并按模块分组（运行脚本）

运行 [gather_weekly_commits.py](./scripts/gather_weekly_commits.py)：抓取提交、过滤 merge、用**通用启发式**按业务模块归类、输出 JSON。

默认范围 = **上一自然周（周一~周日）**。模块提取启发式自动适配：monorepo（packages/apps/services）、前端（src/pages、views、modules）、Next.js（src/app）、通用 `src/<m>/` 等。

常用参数（`<skill-dir>` 为本 skill 所在目录）：

```bash
# 默认：当前工作区 + 上一自然周 + 自动作者
python "<skill-dir>/scripts/gather_weekly_commits.py"

# 多仓库：扫描工作区下所有 git 仓库（推荐用于多项目工作区）
python "<skill-dir>/scripts/gather_weekly_commits.py" --repo-dir D:/work
python "<skill-dir>/scripts/gather_weekly_commits.py" --repo-dir D:/work --no-cache   # 禁用缓存
python "<skill-dir>/scripts/gather_weekly_commits.py" --repo-dir D:/work --jobs 4

# 本自然周 / 最近 N 天 / 指定区间
python "<skill-dir>/scripts/gather_weekly_commits.py" --week this
python "<skill-dir>/scripts/gather_weekly_commits.py" --days 7
python "<skill-dir>/scripts/gather_weekly_commits.py" --since 2026-07-06 --until 2026-07-12

# 指定仓库 / 作者
python "<skill-dir>/scripts/gather_weekly_commits.py" --repo /path/to/repo
python "<skill-dir>/scripts/gather_weekly_commits.py" --author zhang@xx.com
python "<skill-dir>/scripts/gather_weekly_commits.py" --author 张三 --author-by name

# 项目结构特殊、启发式不准时，用正则覆盖（需含1个捕获组）
python "<skill-dir>/scripts/gather_weekly_commits.py" --module-regex 'com/(\w+)/'
```

脚本 **stdout 输出 JSON**（机器读取），stderr 输出一行人可读摘要，只解析 stdout 的 JSON。

**日期口径（强制）**：周报按 IDE / git 时间线显示的日期，即 **author date**，不以 rebase 后的 committer date 为准。`git log --since/--until` 默认按 committer date，rebase 会把上周提交算进本周；脚本已按 author date 二次过滤。撰写前仍须核对：每条采用的提交，其 JSON `date` 必须落在 `range.since`～`range.until`；`date` 早于区间的提交视为上周工作，禁止写入本周周报。

JSON 结构关键字段：

- `range`：时间区间与标签（`since`/`until`/`label`）。
- `author_name`：本机 git 账户姓名。
- `groups[].key`：模块名（从路径提取的目录名，可能英文/拼音/缩写）或 `common`/`other`。
- `groups[].kind`：`module`（业务模块）/ `common`（公共基础）/ `other`（其他）。
- `groups[].commits[]`：`{hash, date, subject, files}`。

**多仓库模式**（`--repo-dir`）的 JSON 外层不同：顶层有 `mode: "multi"`、`repo_dir`、`cached`、`scanned_repos`（发现的仓库总数）、`active_repos`（区间内有提交的仓库数），`repos[]` 数组每项含 `{repo, total_commits, groups}`，其中 `groups` 结构与单仓库一致。撰写周报时遍历 `repos[]`，每个活跃仓库按项目分节即可。

### 3. 撰写周报

先读取 [report_guide.md](./references/report_guide.md) 获取模块名推断表、撰写要点、模板与真实示例。核心约束：

- **模块名不杜撰**：优先取 commit 中的中文业务词或按指南翻译，拿不准保留原 `key`。
- **分项目编号 + 领导业务口径**：每个活跃仓库一节 `【项目中文名】`，按（1）（2）… 编号（单项目 3~6 条），把技术细节概括为领导能听懂的业务语言（输出前自检：无接口、库名、代码概念等技术术语，纯工程改动合并或省略，只写已完成工作）。

### 4. 输出

把周报正文**整体放进代码块**呈现给用户：每条独立成行、条目间不空行。若用户要求保存为文件，再写入；否则不落盘。

## 脚本依赖

- 需要 `git` 可在命令行调用，仅用 Python 标准库，无需安装第三方包。
