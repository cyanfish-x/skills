# site-deploy 安装与配置指南

## 1. 安装 rclone（agent 代装时按此执行）

检测：`rclone version` 失败即视为未安装。先征询用户；同意后再装。

### Windows

1. 优先：

```bash
winget install --id Rclone.Rclone -e --accept-package-agreements --accept-source-agreements
```

2. 无 winget 时：

```bash
choco install rclone -y
```

3. 再不行：从 https://rclone.org/downloads/ 下载 zip，解压后把目录加入 PATH，或在当前会话：

```bash
export PATH="/c/path/to/rclone:$PATH"   # Git Bash 示例
```

### macOS

```bash
brew install rclone
```

### Linux

优先发行版包（如 `sudo apt install rclone` / `sudo dnf install rclone`）。否则：

```bash
curl https://rclone.org/install.sh | sudo bash
```

执行前告知用户需要 sudo。

装完立刻 `rclone version` 复检。官方文档：https://rclone.org/install/

## 2. 配置 rclone remote

交互配置由**用户自己**完成（agent 不代填密钥）：

```bash
rclone config
```

记下 remote 名称（如 `my-site`），写入项目 `actions/.env` 的 `RCLONE_REMOTE`。

验证：

```bash
rclone listremotes
```

## 3. 项目 actions/.env

1. 若无 `actions/`，创建目录。
2. 将本目录旁的 [config_template.env](config_template.env) 复制为项目内 `actions/.env`。
3. 填写：

| 变量 | 必填 | 说明 |
|------|------|------|
| `RCLONE_REMOTE` | 是 | rclone remote 名，可带或不带末尾 `:` |
| `LOCAL_DIR` | 是 | 本地构建产物目录 |
| `REMOTE_DIR` | 是 | 远端目录路径（须在 [allowed_remote_dirs.txt](allowed_remote_dirs.txt) 白名单前缀的子目录下） |
| `RCLONE_TRANSFERS` | 否 | 并发传输数，默认 8 |
| `RCLONE_CHECKERS` | 否 | 并发校验数，默认 16 |
| `RCLONE_EXCLUDES` | 否 | 额外排除规则（逗号分隔，自动与固定排除项 `.user.ini`、`.well-known/**` 合并） |
| `CLOUDFLARE_ZONE` | Cloudflare CDN 时 | Cloudflare 域名 Zone（优先走 `cf` CLI） |
| `CLOUDFLARE_PURGE_BODY` | 否 | 自定义 Cloudflare 刷新 JSON 请求体，默认 `{"purge_everything":true}` |
| `CLOUDFLARE_PROXY` | 否 | 代理地址覆盖（留空自动检测环境变量/系统代理，填 `off` 禁用） |
| `CDN_SECRET_ID` / `CDN_SECRET_KEY` | 腾讯云 CDN 时 | 腾讯云 API 密钥（未配 Cloudflare 时作为备用） |
| `CDN_FLUSH_PATHS` | 腾讯云 CDN 时 | 逗号分隔的刷新 URL/路径 |
| `CDN_REGION` | 否 | 腾讯云地域，默认 `ap-chengdu` |

**安全**：`.env` 与 `.env.*` 加入 `.gitignore`（保留 `.env.example` 模板）；不要把密钥贴进聊天或 commit。

多环境切换、部署与 CDN 刷新命令见 [SKILL.md](../SKILL.md) 第 4 节（脚本零第三方依赖，直接用 `node` 运行，无需 `npm install`）。
