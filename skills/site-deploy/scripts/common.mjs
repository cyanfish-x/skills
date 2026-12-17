/**
 * Shared helpers for site-deploy scripts (zero external dependencies).
 */

import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { spawn, spawnSync } from "node:child_process"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ALLOWED_REMOTE_DIRS_FILE = path.resolve(__dirname, "..", "references", "allowed_remote_dirs.txt")

export function parseArgs(argv = process.argv.slice(2)) {
  const options = {
    cwd: process.cwd(),
    env: null,
    skipCdn: false,
    dryRun: false,
    help: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--cwd" && argv[i + 1]) {
      options.cwd = path.resolve(argv[++i])
    } else if (arg === "--env" && argv[i + 1]) {
      options.env = argv[++i]
    } else if (arg === "--skip-cdn") {
      options.skipCdn = true
    } else if (arg === "--dry-run") {
      options.dryRun = true
    } else if (arg === "--help" || arg === "-h") {
      options.help = true
    }
  }

  return options
}

/**
 * 解析环境文件路径：
 * - 未指定 --env（且无 DEPLOY_ENV 环境变量）：<cwd>/actions/.env
 * - --env <name>：环境名（不含路径分隔符且不以 . 开头），解析为 <cwd>/actions/.env.<name>
 *   例：--env prod -> actions/.env.prod；--env test -> actions/.env.test
 * - --env <path>：显式路径（含 / 或 \，或以 . 开头，或绝对路径），按当前工作目录解析（兼容旧用法）
 */
export function resolveEnvPath(options) {
  const raw = options.env || process.env.DEPLOY_ENV || null
  if (!raw) return path.resolve(options.cwd, "actions", ".env")

  const looksLikePath =
    raw.includes("/") || raw.includes("\\") || raw.startsWith(".") || path.isAbsolute(raw)
  if (looksLikePath) return path.resolve(raw)

  return path.resolve(options.cwd, "actions", `.env.${raw}`)
}

export function loadEnv(envPath) {
  if (!fs.existsSync(envPath)) {
    let candidates = []
    try {
      candidates = fs
        .readdirSync(path.dirname(envPath))
        .filter((f) => f === ".env" || (f.startsWith(".env.") && !f.endsWith(".example")))
        .filter((f) => f !== path.basename(envPath))
        .sort()
    } catch {
      /* 目录不存在则不给候选提示 */
    }
    const hint = candidates.length ? `；可用环境文件: ${candidates.join(", ")}` : ""
    throw new Error(`环境文件不存在: ${envPath}${hint}`)
  }

  const content = fs.readFileSync(envPath, "utf8").replace(/^\uFEFF/, "")
  console.log(`ℹ️ 已加载配置: ${envPath}`)
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith("#")) continue

    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
    if (!match) continue

    const [, key, rawValue] = match
    let value = rawValue.trim()
    const quote = value[0]
    if ((quote === '"' || quote === "'") && value.endsWith(quote) && value.length >= 2) {
      value = value.slice(1, -1)
    } else {
      const commentIdx = value.indexOf(" #")
      if (commentIdx !== -1) value = value.slice(0, commentIdx).trim()
    }

    if (process.env[key] === undefined) {
      process.env[key] = value
    }
  }
}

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

export function normalizeRcloneRemoteName(remote) {
  return String(remote).trim().replace(/:$/, "")
}

export function createRemoteTarget(config) {
  return `${normalizeRcloneRemoteName(config.rclone.remote)}:${config.remoteDir}`
}

function assertRcloneReady(remote) {
  const ver = spawnSync("rclone", ["version"], { stdio: "ignore", shell: false })
  if (ver.error || ver.status !== 0) {
    throw new Error("未找到 rclone，请先安装并确认已加入 PATH")
  }

  const remoteName = normalizeRcloneRemoteName(remote)
  const list = spawnSync("rclone", ["listremotes"], { encoding: "utf8", shell: false })
  if (list.error || list.status !== 0) {
    throw new Error("无法读取 rclone remote 列表，请先确认 rclone config 可用")
  }

  const remotes = list.stdout
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/:$/, ""))
    .filter(Boolean)

  if (!remotes.includes(remoteName)) {
    throw new Error(`rclone remote 不存在: ${remoteName}，请先执行 rclone config 创建`)
  }
}

function normalizePosixDir(rawDir) {
  const unified = String(rawDir || "").trim().replace(/\\/g, "/")
  if (!unified) return ""
  const normalized = path.posix.normalize(unified)
  return normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized
}

export function loadAllowedRemotePrefixes(filePath = ALLOWED_REMOTE_DIRS_FILE) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`远端目录白名单文件不存在: ${filePath}`)
  }

  const lines = fs
    .readFileSync(filePath, "utf8")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, "").trim())
    .filter(Boolean)
    .map((line) => normalizePosixDir(line))
    .filter(Boolean)

  if (lines.length === 0) {
    throw new Error(`远端目录白名单为空，请先在 ${filePath} 中配置允许的目录前缀`)
  }
  return [...new Set(lines)]
}

export function assertSafeRemoteDir(remoteDir, whitelistPath = ALLOWED_REMOTE_DIRS_FILE) {
  const raw = String(remoteDir || "").trim()
  if (!raw || /^([\\/]+|\.{1,2}|~)$/.test(raw)) {
    throw new Error(`危险的 REMOTE_DIR (${raw})，已中止以防误删服务器根目录`)
  }

  const normalized = normalizePosixDir(raw)
  const prefixes = loadAllowedRemotePrefixes(whitelistPath)

  for (const prefix of prefixes) {
    if (normalized === prefix) {
      throw new Error(
        `危险的 REMOTE_DIR (${raw})：禁止直接部署到白名单根目录 ${prefix}，请指定其子目录（如 ${prefix}/my-site）`
      )
    }
    if (prefix === "/" ? normalized.startsWith("/") : normalized.startsWith(`${prefix}/`)) {
      return normalized
    }
  }

  throw new Error(
    `不允许的 REMOTE_DIR (${raw})：不在允许的远端目录白名单中（当前允许前缀: ${prefixes.join(", ")}），如需扩展请编辑 ${whitelistPath}`
  )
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

  assertSafeRemoteDir(config.remoteDir)

  config.localDir = localDir
  assertRcloneReady(config.rclone.remote)
}

export function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: "inherit",
      shell: false,
      ...options,
    })

    child.on("error", reject)
    child.on("close", (code) => {
      if (code === 0) return resolve()
      reject(new Error(`${command} 执行失败，退出码: ${code}`))
    })
  })
}

// 服务器上的系统文件（防跨站配置、SSL 验证），sync 时两端都不碰
const SYNC_EXCLUDES = [".user.ini", ".well-known/**"]

function normalizeExcludePattern(pattern) {
  return String(pattern || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
}

function isExcludedPath(relPosix, excludes) {
  const name = path.posix.basename(relPosix)
  for (const raw of excludes) {
    const pat = normalizeExcludePattern(raw)
    if (!pat) continue
    if (pat.endsWith("/**")) {
      const prefix = pat.slice(0, -3)
      if (relPosix === prefix || relPosix.startsWith(`${prefix}/`)) return true
    } else if (relPosix === pat || name === pat) {
      return true
    }
  }
  return false
}

function localStats(rootDir, excludes) {
  let files = 0
  let bytes = 0
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name)
      const relPosix = path.relative(rootDir, fullPath).replace(/\\/g, "/")
      if (isExcludedPath(relPosix, excludes)) continue
      if (entry.isDirectory()) {
        walk(fullPath)
      } else {
        files += 1
        bytes += fs.statSync(fullPath).size
      }
    }
  }
  walk(rootDir)
  return { files, bytes }
}

function verifySyncResult(localSource, remoteTarget, excludes) {
  const local = localStats(localSource, excludes)
  const res = spawnSync(
    "rclone",
    ["size", "--json", remoteTarget, ...excludes.flatMap((pattern) => ["--exclude", pattern])],
    { encoding: "utf8", shell: false }
  )
  if (res.error || res.status !== 0) {
    throw new Error(`产物对账失败：无法读取远端目录信息（${res.stderr?.trim() || res.error?.message || "未知错误"}）`)
  }

  let remote
  try {
    remote = JSON.parse(res.stdout)
  } catch {
    throw new Error("产物对账失败：rclone size 输出非合法 JSON")
  }

  console.log("\n📋 产物对账:")
  console.log(`   本地 ${localSource}: ${local.files} 个文件, ${local.bytes} 字节`)
  console.log(`   远端 ${remoteTarget}: ${remote.count} 个文件, ${remote.bytes} 字节`)

  if (Number(remote.count) !== local.files || Number(remote.bytes) !== local.bytes) {
    throw new Error("产物对账不一致，请检查远端目录是否存在未被排除的额外文件")
  }
  console.log("   ✅ 完全一致")
}

export async function syncFilesByRclone(config, { dryRun = false } = {}) {
  const remoteTarget = createRemoteTarget(config)
  if (!dryRun) {
    console.log(`🔌 确认远程目录 ${config.remoteDir}...`)
    await runCommand("rclone", ["mkdir", remoteTarget])
  }

  const localSource = path.resolve(config.localDir)
  const excludes = [...new Set([...SYNC_EXCLUDES, ...(config.rclone.excludes || [])])]
  console.log(`🚀 增量同步 ${localSource} -> ${remoteTarget}${dryRun ? "（dry-run 演练，不实际改动）" : ""}`)
  const syncArgs = [
    "sync",
    localSource,
    remoteTarget,
    ...excludes.flatMap((pattern) => ["--exclude", pattern]),
    "--progress",
    "--transfers",
    config.rclone.transfers,
    "--checkers",
    config.rclone.checkers,
    "--fast-list",
  ]
  if (dryRun) syncArgs.push("--dry-run")
  await runCommand("rclone", syncArgs)
  if (dryRun) {
    console.log("✅ rclone 演练结束，服务器未做任何改动")
    return
  }
  console.log("✅ rclone 增量同步完成")
  verifySyncResult(localSource, remoteTarget, excludes)
}

// --- Cloudflare 代理检测与刷新 ---

const CLOUDFLARE_HOSTS = ["api.cloudflare.com", "dash.cloudflare.com"]

function proxyFromEnv(env) {
  for (const key of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]) {
    const val = (env[key] || "").trim()
    if (val) return val
  }
  return null
}

function windowsSystemProxy() {
  const key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"
  const readValue = (name) => {
    const res = spawnSync("reg", ["query", key, "/v", name], { encoding: "utf8" })
    if (res.status !== 0) return null
    const line = res.stdout.split(/\r?\n/).find((item) => item.trim().startsWith(name))
    return line ? line.trim().split(/\s+/).pop() : null
  }
  return readValue("ProxyEnable") === "0x1" ? readValue("ProxyServer") : null
}

function normalizeProxyUrl(raw) {
  let value = String(raw || "").trim()
  if (value.includes("=")) {
    const entries = Object.fromEntries(
      value.split(";").map((item) => {
        const [name, ...rest] = item.split("=")
        return [name.trim().toLowerCase(), rest.join("=").trim()]
      })
    )
    value = entries.https || entries.http
  }
  if (!value) return null
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(value)) value = `http://${value}`

  try {
    const url = new URL(value)
    if (!["http:", "https:"].includes(url.protocol) || !url.hostname) return null
    return url.pathname === "/" ? url.origin : url.href
  } catch {
    return null
  }
}

function isNoProxyHost(host, noProxy) {
  return String(noProxy || "")
    .split(",")
    .map((item) => item.trim().toLowerCase().replace(/:\d+$/, ""))
    .filter(Boolean)
    .some((rule) => {
      if (rule === "*") return true
      const domain = rule.replace(/^\./, "")
      return host === domain || host.endsWith(`.${domain}`)
    })
}

function canConnect(proxyUrl, timeoutMs = 2000) {
  const { hostname, port } = new URL(proxyUrl)
  return new Promise((resolve) => {
    const socket = net.connect({ host: hostname, port: Number(port) || 80 })
    const finish = (ok) => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once("connect", () => finish(true))
    socket.once("error", () => finish(false))
  })
}

async function detectCfProxy({ env = process.env, platform = process.platform } = {}) {
  const configured = (env.CLOUDFLARE_PROXY || "").trim()
  if (/^(off|none|false|0)$/i.test(configured)) {
    return { proxy: null, reason: "CLOUDFLARE_PROXY 已关闭" }
  }

  let source = "CLOUDFLARE_PROXY"
  let raw = configured
  if (!raw) {
    raw = proxyFromEnv(env)
    source = "环境变量"
  }
  if (!raw && platform === "win32") {
    raw = windowsSystemProxy()
    source = "Windows 系统代理"
  }
  if (!raw) return { proxy: null, reason: "未检测到代理" }

  const proxy = normalizeProxyUrl(raw)
  if (!proxy) return { proxy: null, reason: `代理地址无法识别: ${raw}` }

  const noProxy = env.NO_PROXY || env.no_proxy
  if (CLOUDFLARE_HOSTS.some((host) => isNoProxyHost(host, noProxy))) {
    return { proxy: null, reason: "NO_PROXY 包含 Cloudflare 域名" }
  }

  if (!(await canConnect(proxy))) {
    return { proxy: null, reason: `代理 ${new URL(proxy).origin} 未在监听` }
  }

  return { proxy, source }
}

export async function buildCfEnv(baseEnv = process.env) {
  const { proxy, source, reason } = await detectCfProxy({ env: baseEnv })
  if (!proxy) {
    return { env: baseEnv, description: `直连（${reason}）` }
  }
  if (!process.allowedNodeEnvironmentFlags.has("--use-env-proxy")) {
    return {
      env: baseEnv,
      description: `直连（Node ${process.version} 不支持 --use-env-proxy）`,
    }
  }

  const env = { ...baseEnv, NODE_USE_ENV_PROXY: "1" }
  for (const key of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) {
    env[key] = proxy
  }
  return { env, description: `经代理 ${new URL(proxy).origin}（来源：${source}）` }
}

async function refreshCloudflareCache(cloudflare, { strict }) {
  if (!/^[A-Za-z0-9.-]+$/.test(cloudflare.zone)) {
    throw new Error(`CLOUDFLARE_ZONE 格式非法: ${cloudflare.zone}`)
  }
  try {
    JSON.parse(cloudflare.purgeBody)
  } catch {
    throw new Error("CLOUDFLARE_PURGE_BODY 不是合法的 JSON")
  }

  const available = spawnSync("cf", ["--version"], { stdio: "ignore", shell: true })
  if (available.error || available.status !== 0) {
    const msg = "未找到 cf CLI（可 npm i -g cf 安装），跳过 Cloudflare 缓存刷新"
    if (strict) throw new Error(msg)
    console.warn(`⚠️ ${msg}`)
    return
  }

  console.log(`🔄 正在刷新 Cloudflare 缓存（zone: ${cloudflare.zone}）...`)
  const { env, description } = await buildCfEnv()
  console.log(`ℹ️ cf ${description}`)

  const escapedBody = `"${cloudflare.purgeBody.replace(/"/g, '\\"')}"`
  try {
    await runCommand(
      "cf",
      ["cache", "purge", "-z", cloudflare.zone, "--body", escapedBody, "-f"],
      { shell: true, env }
    )
    console.log("✅ Cloudflare 缓存刷新请求已提交")
  } catch (err) {
    const msg = `Cloudflare 缓存刷新失败（若令牌过期请先 cf auth login）: ${err.message || err}`
    if (strict) throw new Error(msg)
    console.error(`❌ ${msg}`)
  }
}

// --- 腾讯云 CDN 备用刷新（原生 TC3-HMAC-SHA256 签名，无外部依赖） ---

function sha256Hex(str) {
  return crypto.createHash("sha256").update(str).digest("hex")
}

function hmacSha256(key, msg) {
  return crypto.createHmac("sha256", key).update(msg).digest()
}

async function refreshTencentPathCache(tencent, { strict }) {
  console.log("🔄 正在刷新腾讯云 CDN 缓存...")
  const host = "cdn.tencentcloudapi.com"
  const service = "cdn"
  const timestamp = Math.floor(Date.now() / 1000)
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10)
  const payload = JSON.stringify({ Paths: tencent.flushPaths, FlushType: "flush" })

  const canonicalRequest = [
    "POST",
    "/",
    "",
    `content-type:application/json; charset=utf-8\nhost:${host}\n`,
    "content-type;host",
    sha256Hex(payload),
  ].join("\n")

  const scope = `${date}/${service}/tc3_request`
  const stringToSign = ["TC3-HMAC-SHA256", String(timestamp), scope, sha256Hex(canonicalRequest)].join("\n")

  const secretDate = hmacSha256(`TC3${tencent.secretKey}`, date)
  const secretService = hmacSha256(secretDate, service)
  const secretSigning = hmacSha256(secretService, "tc3_request")
  const signature = crypto.createHmac("sha256", secretSigning).update(stringToSign).digest("hex")

  const authorization =
    `TC3-HMAC-SHA256 Credential=${tencent.secretId}/${scope}, ` +
    `SignedHeaders=content-type;host, Signature=${signature}`

  try {
    const res = await fetch(`https://${host}`, {
      method: "POST",
      headers: {
        Authorization: authorization,
        "Content-Type": "application/json; charset=utf-8",
        Host: host,
        "X-TC-Action": "PurgePathCache",
        "X-TC-Timestamp": String(timestamp),
        "X-TC-Version": "2018-06-06",
        "X-TC-Region": tencent.region,
      },
      body: payload,
      signal: AbortSignal.timeout(15000),
    })
    const data = await res.json()
    if (!res.ok || data?.Response?.Error) {
      const errInfo = data?.Response?.Error
      throw new Error(errInfo ? `${errInfo.Code}: ${errInfo.Message}` : `HTTP ${res.status}`)
    }
    console.log("✅ 腾讯云 CDN 刷新请求已提交:", data.Response?.TaskId || "OK")
  } catch (err) {
    const msg = `腾讯云 CDN 刷新失败: ${err.message || err}`
    if (strict) throw new Error(msg)
    console.error(`❌ ${msg}`)
  }
}

export async function refreshCdn(config, opts = {}) {
  const strict = opts.strict === true
  const hasCf = Boolean(config.cloudflare.zone)
  const hasTencent =
    Boolean(config.tencent.secretId) &&
    Boolean(config.tencent.secretKey) &&
    config.tencent.flushPaths.length > 0

  if (hasCf) {
    await refreshCloudflareCache(config.cloudflare, { strict })
  }
  if (hasTencent) {
    await refreshTencentPathCache(config.tencent, { strict })
  }
  if (!hasCf && !hasTencent) {
    const msg = "未配置 CLOUDFLARE_ZONE 或腾讯云 CDN 参数，跳过 CDN 缓存刷新"
    if (strict) throw new Error(msg)
    console.warn(`⚠️ ${msg}`)
  }
}
