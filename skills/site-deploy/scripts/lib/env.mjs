/**
 * lib/env.mjs — CLI 参数与 .env 文件解析（纯解析，不含业务逻辑）。
 */
import fs from "node:fs"
import path from "node:path"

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
    if (arg === "--cwd") {
      const next = argv[i + 1]
      if (!next || next === "-h" || next.startsWith("--")) {
        throw new Error("参数 --cwd 缺少目录路径（可用 --help 查看用法）")
      }
      options.cwd = path.resolve(next)
      i += 1
    } else if (arg === "--env") {
      const next = argv[i + 1]
      if (!next || next === "-h" || next.startsWith("--")) {
        throw new Error("参数 --env 缺少环境名或文件路径（可用 --help 查看用法）")
      }
      options.env = next
      i += 1
    } else if (arg === "--skip-cdn") {
      options.skipCdn = true
    } else if (arg === "--dry-run") {
      options.dryRun = true
    } else if (arg === "--help" || arg === "-h") {
      options.help = true
    } else {
      throw new Error(`未知参数: ${arg}（可用 --help 查看用法）`)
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
