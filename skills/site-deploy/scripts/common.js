/**
 * Shared helpers for site-deploy scripts.
 */

import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { spawn, spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

export function parseArgs(argv = process.argv.slice(2)) {
  const options = {
    cwd: process.cwd(),
    envFile: null,
    skipCdn: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--cwd" && argv[i + 1]) {
      options.cwd = path.resolve(argv[++i])
      continue
    }
    if (arg === "--env" && argv[i + 1]) {
      options.envFile = path.resolve(argv[++i])
      continue
    }
    if (arg === "--skip-cdn") {
      options.skipCdn = true
      continue
    }
    if (arg === "--help" || arg === "-h") {
      options.help = true
    }
  }

  return options
}

export function resolveEnvPath(options) {
  if (options.envFile) {
    return options.envFile
  }
  return path.resolve(options.cwd, "actions", ".env")
}

export function loadEnv(envPath) {
  const dotenv = require("dotenv")
  if (!fs.existsSync(envPath)) {
    throw new Error(`环境文件不存在: ${envPath}`)
  }
  dotenv.config({ path: envPath })
}

export function parseCdnFlushPaths(value) {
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
    },
    cloudflare: {
      zone: process.env.CLOUDFLARE_ZONE,
      purgeBody: process.env.CLOUDFLARE_PURGE_BODY || '{"purge_everything":true}',
    },
    cdn: {
      secretId: process.env.CDN_SECRET_ID,
      secretKey: process.env.CDN_SECRET_KEY,
      flushPaths: parseCdnFlushPaths(process.env.CDN_FLUSH_PATHS),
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

export function assertCommandAvailable(command, message) {
  const result = spawnSync(command, ["version"], {
    stdio: "ignore",
    shell: false,
  })

  if (result.error || result.status !== 0) {
    throw new Error(message)
  }
}

export function assertRcloneRemoteExists(remote) {
  const remoteName = normalizeRcloneRemoteName(remote)
  const result = spawnSync("rclone", ["listremotes"], {
    encoding: "utf8",
    shell: false,
  })

  if (result.error || result.status !== 0) {
    throw new Error("无法读取 rclone remote 列表，请先确认 rclone config 可用")
  }

  const remotes = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/:$/, ""))
    .filter(Boolean)

  if (!remotes.includes(remoteName)) {
    throw new Error(`rclone remote 不存在: ${remoteName}，请先执行 rclone config 创建它`)
  }
}

export function assertSyncConfig(config, { cwd }) {
  const requiredFields = [
    ["LOCAL_DIR", config.localDir],
    ["REMOTE_DIR", config.remoteDir],
    ["RCLONE_REMOTE", config.rclone.remote],
  ]

  const missingFields = requiredFields
    .filter(([, value]) => !value)
    .map(([name]) => name)

  if (missingFields.length > 0) {
    throw new Error(`缺少必要环境变量: ${missingFields.join(", ")}`)
  }

  const localDir = path.isAbsolute(config.localDir)
    ? config.localDir
    : path.resolve(cwd, config.localDir)

  if (!fs.existsSync(localDir)) {
    throw new Error(`本地同步目录不存在: ${localDir}`)
  }

  config.localDir = localDir

  assertCommandAvailable(
    "rclone",
    "未找到 rclone，请先安装 rclone 并确认它已加入 PATH（可由 site-deploy skill 征询后代装）"
  )
  assertRcloneRemoteExists(config.rclone.remote)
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
      if (code === 0) {
        resolve()
        return
      }
      reject(new Error(`${command} 执行失败，退出码: ${code}`))
    })
  })
}

export async function ensureRemoteDir(config) {
  console.log(`🔌 正在确认远程目录 ${config.remoteDir}...`)
  await runCommand("rclone", ["mkdir", createRemoteTarget(config)])
  console.log("✅ 远程目录已就绪")
}

// rclone sync 是镜像同步，服务器上多出来的文件会被删。
// 这两个路径是服务器上的系统文件而不是构建产物，排除后两端都不碰（服务器上的不删，本地的也不传）。
const SYNC_EXCLUDES = [".user.ini", ".well-known/**"]

export function buildRcloneSyncArgs(config) {
  return [
    "sync",
    path.resolve(config.localDir),
    createRemoteTarget(config),
    ...SYNC_EXCLUDES.flatMap((pattern) => ["--exclude", pattern]),
    "--progress",
    "--transfers",
    config.rclone.transfers,
    "--checkers",
    config.rclone.checkers,
    "--fast-list",
  ]
}

export async function syncFilesByRclone(config) {
  const localSource = path.resolve(config.localDir)
  const remoteTarget = createRemoteTarget(config)

  console.log(`🚀 正在增量同步 ${localSource} -> ${remoteTarget}`)
  await runCommand("rclone", buildRcloneSyncArgs(config))
  console.log("✅ rclone 增量同步完成")
}

/**
 * @param {object} config
 * @param {{ strict?: boolean }} [opts] strict=true 时失败抛错（refresh-cdn）；false 时只打日志（deploy）
 */
export async function refreshCdn(config, opts = {}) {
  const strict = opts.strict === true
  const tencentReady =
    Boolean(config.cdn.secretId) &&
    Boolean(config.cdn.secretKey) &&
    config.cdn.flushPaths.length > 0

  if (config.cloudflare.zone) {
    await refreshCloudflareCache(config.cloudflare, { strict })
  }

  if (tencentReady) {
    await refreshTencentPathCache(config.cdn, { strict })
    return
  }

  if (!config.cloudflare.zone) {
    const missing =
      !config.cdn.secretId || !config.cdn.secretKey
        ? "未配置 CDN_SECRET_ID 或 CDN_SECRET_KEY"
        : "未配置 CDN_FLUSH_PATHS"
    const message = `${missing}，且未配置 CLOUDFLARE_ZONE，跳过 CDN 刷新`
    if (strict) {
      throw new Error(message)
    }
    console.warn(`⚠️ ${message}`)
  }
}

const CLOUDFLARE_HOSTS = ["api.cloudflare.com", "dash.cloudflare.com"]

function proxyFromEnv(env) {
  const keys = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]
  for (const key of keys) {
    const value = (env[key] || "").trim()
    if (value) return value
  }
  return null
}

// 读取 Windows「Internet 选项」里的系统代理；Clash 等工具的"系统代理"开关写的就是这里
function windowsSystemProxy() {
  const key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"
  const readValue = (name) => {
    const result = spawnSync("reg", ["query", key, "/v", name], { encoding: "utf8" })
    if (result.status !== 0) return null
    const line = result.stdout.split(/\r?\n/).find((item) => item.trim().startsWith(name))
    if (!line) return null
    return line.trim().split(/\s+/).pop()
  }

  if (readValue("ProxyEnable") !== "0x1") return null
  return readValue("ProxyServer")
}

// 系统代理可能写成 "host:port"，或 "http=host:port;https=host:port;socks=host:port"（socks 不支持，取 https/http）
function normalizeProxyUrl(raw) {
  let value = String(raw || "").trim()
  if (value.includes("=")) {
    const entries = Object.fromEntries(
      value
        .split(";")
        .map((item) => {
          const [name, ...rest] = item.split("=")
          return [name.trim().toLowerCase(), rest.join("=").trim()]
        })
    )
    value = entries.https || entries.http
  }
  if (!value) return null

  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(value)) {
    value = `http://${value}`
  }

  try {
    const url = new URL(value)
    if (!["http:", "https:"].includes(url.protocol) || !url.hostname) return null
    // 只含协议、主机、端口的地址不带尾部斜杠
    return url.pathname === "/" ? url.origin : url.href
  } catch {
    return null
  }
}

// NO_PROXY 命中目标域名时不走代理；支持 "*"、精确域名和后缀（如 cloudflare.com、.cloudflare.com）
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

// 代理开关可能开着但代理软件已经退出；连不上就不如直连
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

/**
 * 找出本机当前可用于 cf 的 HTTP 代理。
 * 优先级：CLOUDFLARE_PROXY 显式配置 > 环境变量（HTTPS_PROXY / HTTP_PROXY / ALL_PROXY）> Windows 系统代理。
 * 没有可用代理时 proxy 为 null，reason 说明原因。
 */
export async function detectCfProxy({ env = process.env, platform = process.platform } = {}) {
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
  if (!raw) {
    return { proxy: null, reason: "未检测到代理" }
  }

  const proxy = normalizeProxyUrl(raw)
  if (!proxy) {
    return { proxy: null, reason: `代理地址无法识别: ${raw}` }
  }

  const noProxy = env.NO_PROXY || env.no_proxy
  if (CLOUDFLARE_HOSTS.some((host) => isNoProxyHost(host, noProxy))) {
    return { proxy: null, reason: "NO_PROXY 包含 Cloudflare 域名" }
  }

  if (!(await canConnect(proxy))) {
    return { proxy: null, reason: `代理 ${new URL(proxy).origin} 未在监听` }
  }

  return { proxy, source }
}

/**
 * cf 用的是 Node 内置 fetch，默认不读代理环境变量，要靠 NODE_USE_ENV_PROXY 显式打开。
 * 返回 { env: 给 cf 进程用的环境变量, description: 连接方式说明 }。
 */
export async function buildCfEnv(baseEnv = process.env) {
  const { proxy, source, reason } = await detectCfProxy({ env: baseEnv })
  if (!proxy) {
    return { env: baseEnv, description: `直连（${reason}）` }
  }

  if (!process.allowedNodeEnvironmentFlags.has("--use-env-proxy")) {
    return {
      env: baseEnv,
      description: `直连（当前 Node ${process.version} 不支持 --use-env-proxy，用不了代理 ${new URL(proxy).origin}）`,
    }
  }

  const env = { ...baseEnv, NODE_USE_ENV_PROXY: "1" }
  for (const key of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) {
    env[key] = proxy
  }
  return { env, description: `经代理 ${new URL(proxy).origin}（来源：${source}）` }
}

/**
 * Cloudflare：通过官方 cf CLI 清理缓存（默认整站 purge_everything）。
 * 前置：本机已 `npm i -g cf` 并完成 `cf auth login`（OAuth 令牌有时效，过期需重新登录）。
 */
export async function refreshCloudflareCache(cloudflare, { strict }) {
  // cf 在 Windows 上是 npm 生成的 .cmd 脚本，必须经 shell 调用
  const available = spawnSync("cf", ["--version"], {
    stdio: "ignore",
    shell: true,
  })
  if (available.error || available.status !== 0) {
    const message =
      "未找到 cf CLI（Cloudflare 官方 CLI，可 npm i -g cf 安装），跳过 Cloudflare 缓存刷新"
    if (strict) {
      throw new Error(message)
    }
    console.warn(`⚠️ ${message}`)
    return
  }

  console.log(`🔄 正在刷新 Cloudflare 缓存（zone: ${cloudflare.zone}）...`)

  // cf 直连 Cloudflare 在部分网络下很不稳定，本机有代理时让它走代理
  const { env, description } = await buildCfEnv()
  console.log(`ℹ️ cf ${description}`)

  // shell 模式下 JSON 参数需保留引号：外层加引号、内层双引号转义
  const escapedBody = `"${cloudflare.purgeBody.replace(/"/g, '\\"')}"`

  try {
    await runCommand(
      "cf",
      ["cache", "purge", "-z", cloudflare.zone, "--body", escapedBody, "-f"],
      { shell: true, env }
    )
    console.log("✅ Cloudflare 缓存刷新请求已提交")
  } catch (err) {
    const message = `Cloudflare 缓存刷新失败（若 cf 未登录或令牌过期，请先运行 cf auth login）: ${
      err.message || err
    }`
    if (strict) {
      throw new Error(message)
    }
    console.error(`❌ ${message}`)
  }
}

export async function refreshTencentPathCache(cdn, { strict }) {
  console.log("🔄 正在刷新腾讯云 CDN 缓存...")

  const tencentcloud = require("tencentcloud-sdk-nodejs-cdn")
  const CdnClient = tencentcloud.cdn.v20180606.Client

  const client = new CdnClient({
    credential: {
      secretId: cdn.secretId,
      secretKey: cdn.secretKey,
    },
    region: cdn.region,
    profile: {
      httpProfile: {
        endpoint: "cdn.tencentcloudapi.com",
      },
    },
  })

  const params = {
    Paths: cdn.flushPaths,
    FlushType: "flush",
  }

  try {
    const data = await client.PurgePathCache(params)
    console.log("✅ CDN 刷新请求提交成功:", data)
  } catch (err) {
    if (strict) {
      throw err
    }
    console.error("❌ CDN 刷新失败", err)
  }
}

export function scriptsDir() {
  return __dirname
}
