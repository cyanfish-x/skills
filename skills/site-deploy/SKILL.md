---
name: site-deploy
description: >-
  通用前端站点部署。可选构建后通过 rclone 增量同步到服务器，并支持 Cloudflare CDN
  （cf CLI）或腾讯云 CDN（原生备用脚本）缓存刷新。读取工作区 actions/.env，零额外
  npm 依赖。在用户说"部署""deploy""同步到服务器""rclone 上传""刷新 CDN""上线站点"
  等时使用。不含 npm 发版、GitHub Pages、SSL 证书更新。
---

# site-deploy

通用前端站点部署：**确认目标 → 前置检查 → 构建 → rclone 同步 → 可选 CDN 刷新**。
脚本零第三方依赖，直接用 `node` 运行，不依赖项目内自定义部署脚本。

## 1. 确认目标

| 场景 | 动作 |
| --- | --- |
| 整站部署 | 构建 → `deploy.mjs`（sync + 可选 CDN） |
| 仅上传已有产物 | 跳过构建，直接 `deploy.mjs` |
| 只刷新 CDN | `refresh-cdn.mjs` |

## 2. 前置检查与首次配置引导

按顺序检查以下环境；**已就绪则直接跳过，仅在缺失时引导用户完成首次配置**：

1. **rclone 工具**（全机一次）：执行 `rclone version`。未安装时**先问后装**（见 `references/setup_guide.md`）。
2. **rclone remote**（全机/每台服务器一次）：执行 `rclone listremotes`。若目标 remote 不存在，引导用户在终端自行运行 `rclone config` 创建（**不代填账号密钥，并明确提醒用户不要把服务器密码、SSH 私钥或云存储密钥发进对话**）。
3. **项目配置文件 `actions/.env`**（每个项目一次）：
   - 缺失时：从 `references/config_template.env` 复制生成 `actions/.env`，并检查 `.gitignore` 是否已忽略 `actions/.env`（未忽略则提醒/征询补上，防密钥误提交）。
   - 用清晰清单引导用户填写 3 个必填项（`RCLONE_REMOTE`、`LOCAL_DIR`、`REMOTE_DIR`）及可选 CDN 项，用户填好确认后继续。
   - **安全边界**：明确提醒用户**将 `CDN_SECRET_ID`、`CDN_SECRET_KEY` 等密钥自行手动复制到 `actions/.env` 中，切勿直接把密钥发进对话**；同时助手只检查键名是否存在，**禁止**把 `.env` 全文或密钥读进对话或写进 commit。
4. **Cloudflare CLI**（仅当配置了 `CLOUDFLARE_ZONE` 时）：确认 `cf --version` 与 `cf auth whoami` 可用；缺失提示 `npm i -g cf`。若未登录或 OAuth 令牌过期，直接执行 `node "<skill-dir>/scripts/login-cf.mjs" --cwd <repoRoot>`（自动带代理弹浏览器授权），用户点击确认完成后自动继续。
5. **脏工作区提醒**：允许部署，但口头提醒可能把未提交改动上线。

## 3. 构建（整站部署时）

探测包管理器（`<pm>`：`bun.lock`/`bun.lockb` → `bun`，`pnpm-lock.yaml` → `pnpm`，`yarn.lock` → `yarn`，其余 → `npm`）：

- 读 `package.json` 的 `scripts`，优先 `<pm> run build-only`，否则 `<pm> run build`（失败即停）。
- 若项目明确要求跳过构建，直接进入第 4 步。

## 4. 执行同步与缓存刷新

脚本位于 `<skill-dir>/scripts/`，无需 `npm install`：

```bash
# 整站：rclone sync（固定排除 .user.ini 与 .well-known/**）+ 可选 CDN 刷新
node "<skill-dir>/scripts/deploy.mjs" --cwd <repoRoot>

# 仅同步、跳过 CDN
node "<skill-dir>/scripts/deploy.mjs" --cwd <repoRoot> --skip-cdn

# 指定 env 文件
node "<skill-dir>/scripts/deploy.mjs" --cwd <repoRoot> --env <path-to-.env>

# 仅刷新 CDN（未配置或失败则非 0 退出）
node "<skill-dir>/scripts/refresh-cdn.mjs" --cwd <repoRoot>
```

- **Cloudflare 刷新**：脚本自动检测 `CLOUDFLARE_PROXY` / 环境变量 / Windows 系统代理并探测端口连通性，可用时自动经代理调用 `cf`。
- **腾讯云备用刷新**：未配 `CLOUDFLARE_ZONE` 但配了 `CDN_SECRET_ID`、`CDN_SECRET_KEY`、`CDN_FLUSH_PATHS` 时，脚本自动用原生 `crypto` + `fetch` 提交路径刷新。

## 5. 成功标志

- 整站部署：日志输出 `🎉 部署全流程结束！`（部署中 CDN 刷新失败只记错不阻断主流程，可后续单独跑 `refresh-cdn.mjs`）。
- 单独刷新 CDN：退出码为 `0`。
