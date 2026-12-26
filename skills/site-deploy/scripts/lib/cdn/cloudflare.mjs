/**
 * lib/cdn/cloudflare.mjs — Cloudflare 代理检测与 cf CLI 缓存刷新。
 */
import net from "node:net"
import { spawnSync } from "node:child_process"
import { runCommand } from "../run.mjs"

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

export async function refreshCloudflareCache(cloudflare, { strict }) {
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
