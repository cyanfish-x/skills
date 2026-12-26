/**
 * lib/cdn/cloudflare.mjs — Cloudflare 代理检测与 cf CLI 缓存刷新。
 */
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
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
    if (!line) return null
    const match = line.match(/^\s*\S+\s+REG_\w+\s+(.*)$/i)
    const value = match ? match[1].trim() : ""
    return value || null
  }
  return readValue("ProxyEnable") === "0x1" ? readValue("ProxyServer") : null
}

export function normalizeProxyUrl(raw) {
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
    if (!/^(?:\[[0-9a-f:]+\]|[a-z0-9.-]+)$/i.test(url.hostname)) return null
    return url.pathname === "/" ? url.origin : url.href
  } catch {
    return null
  }
}

export function isNoProxyHost(host, noProxy) {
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

/**
 * 解析 cf CLI 的可执行入口，优先避免经由 shell 执行以防命令注入：
 * - 非 Windows：直接 spawn("cf", ..., { shell: false })
 * - Windows：用 where.exe 定位实际文件：
 *   1) .exe / .com -> 直接无 shell 执行
 *   2) npm 生成的 .cmd shim -> 解析内部 JS 入口并用当前 node 无 shell 执行
 *   3) 其它 .cmd / .bat -> 兜底走 shell: true，并要求调用方拒绝危险 shell 元字符
 */
export function resolveCfCommand({ platform = process.platform } = {}) {
  if (platform !== "win32") {
    return { command: "cf", prefixArgs: [], shell: false }
  }

  const whereRes = spawnSync("where.exe", ["cf"], { encoding: "utf8", shell: false })
  if (whereRes.error || whereRes.status !== 0) return null

  const candidates = whereRes.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  const nativeExe = candidates.find((file) => /\.(exe|com)$/i.test(file))
  if (nativeExe) {
    return { command: nativeExe, prefixArgs: [], shell: false }
  }

  const cmdShim = candidates.find((file) => /\.(cmd|bat)$/i.test(file))
  if (cmdShim) {
    try {
      const content = fs.readFileSync(cmdShim, "utf8")
      const jsMatch = content.match(/["']%(?:dp0|~dp0)%\\([^"'\r\n]+\.(?:c|m)?js)["']/i)
      if (jsMatch) {
        const jsPath = path.resolve(path.dirname(cmdShim), jsMatch[1])
        if (fs.existsSync(jsPath)) {
          return { command: process.execPath, prefixArgs: [jsPath], shell: false }
        }
      }
    } catch {
      /* 解析失败时退回安全检查后的 cmd 兜底 */
    }
    return { command: cmdShim, prefixArgs: [], shell: true }
  }

  return null
}

export function buildCfPurgeInvocation(cfCmd, zone, purgeBody) {
  let canonicalBody
  try {
    canonicalBody = JSON.stringify(JSON.parse(purgeBody))
  } catch {
    throw new Error("CLOUDFLARE_PURGE_BODY 不是合法的 JSON")
  }

  if (!cfCmd.shell) {
    return {
      command: cfCmd.command,
      args: [...cfCmd.prefixArgs, "cache", "purge", "-z", zone, "--body", canonicalBody, "-f"],
      shell: false,
    }
  }

  if (/[&|<>^%!\r\n`$(]/.test(canonicalBody)) {
    throw new Error(
      "CLOUDFLARE_PURGE_BODY 包含不安全的 shell 元字符，且当前 cf CLI 只能经由 shell 调用，已中止以防命令注入"
    )
  }

  const escapedBody = `"${canonicalBody.replace(/"/g, '\\"')}"`
  return {
    command: cfCmd.command,
    args: [...cfCmd.prefixArgs, "cache", "purge", "-z", zone, "--body", escapedBody, "-f"],
    shell: true,
  }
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

  const cfCmd = resolveCfCommand()
  const available = cfCmd
    ? spawnSync(cfCmd.command, [...cfCmd.prefixArgs, "--version"], {
        stdio: "ignore",
        shell: cfCmd.shell,
      })
    : { status: 1 }
  if (!cfCmd || available.error || available.status !== 0) {
    const msg = "未找到 cf CLI（可 npm i -g cf 安装），跳过 Cloudflare 缓存刷新"
    if (strict) throw new Error(msg)
    console.warn(`⚠️ ${msg}`)
    return
  }

  console.log(`🔄 正在刷新 Cloudflare 缓存（zone: ${cloudflare.zone}）...`)
  const { env, description } = await buildCfEnv()
  console.log(`ℹ️ cf ${description}`)

  const invocation = buildCfPurgeInvocation(cfCmd, cloudflare.zone, cloudflare.purgeBody)
  try {
    await runCommand(invocation.command, invocation.args, {
      shell: invocation.shell,
      env,
    })
    console.log("✅ Cloudflare 缓存刷新请求已提交")
  } catch (err) {
    const msg = `Cloudflare 缓存刷新失败（若令牌过期请先 cf auth login）: ${err.message || err}`
    if (strict) throw new Error(msg)
    console.error(`❌ ${msg}`)
  }
}
