/**
 * lib/config.mjs — 把环境变量组装为部署配置对象并校验。
 */
import fs from "node:fs"
import path from "node:path"

function parseList(value) {
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
}

export function loadDeployConfig() {
  return {
    localDir: process.env.LOCAL_DIR,
    remoteDir: process.env.REMOTE_DIR,
    rclone: {
      remote: process.env.RCLONE_REMOTE,
      transfers: process.env.RCLONE_TRANSFERS || "8",
      checkers: process.env.RCLONE_CHECKERS || "16",
      excludes: parseList(process.env.RCLONE_EXCLUDES),
    },
    cloudflare: {
      zone: process.env.CLOUDFLARE_ZONE,
      purgeBody: process.env.CLOUDFLARE_PURGE_BODY || '{"purge_everything":true}',
    },
    tencent: {
      secretId: process.env.CDN_SECRET_ID,
      secretKey: process.env.CDN_SECRET_KEY,
      flushPaths: parseList(process.env.CDN_FLUSH_PATHS),
      region: process.env.CDN_REGION || "ap-chengdu",
    },
  }
}

export function assertSyncConfig(config, { cwd }) {
  const required = [
    ["LOCAL_DIR", config.localDir],
    ["REMOTE_DIR", config.remoteDir],
    ["RCLONE_REMOTE", config.rclone.remote],
  ]
  const missing = required.filter(([, val]) => !val).map(([name]) => name)
  if (missing.length > 0) {
    throw new Error(`缺少必要环境变量: ${missing.join(", ")}`)
  }

  const localDir = path.isAbsolute(config.localDir)
    ? config.localDir
    : path.resolve(cwd, config.localDir)

  if (!fs.existsSync(localDir) || !fs.statSync(localDir).isDirectory()) {
    throw new Error(`本地同步目录不存在或不是目录: ${localDir}`)
  }
  if (fs.readdirSync(localDir).length === 0) {
    throw new Error(`本地同步目录为空，已中止 rclone sync 以防清空服务器目录: ${localDir}`)
  }

  config.localDir = localDir
}
