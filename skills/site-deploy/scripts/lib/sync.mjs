/**
 * lib/sync.mjs — rclone 同步、远端目录白名单校验与产物对账。
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"
import { runCommand } from "./run.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ALLOWED_REMOTE_DIRS_FILE = path.resolve(__dirname, "..", "..", "references", "allowed_remote_dirs.txt")
// eject 下放时由 eject.mjs 替换为 references/allowed_remote_dirs.txt 的内容数组
const INLINE_ALLOWED_REMOTE_PREFIXES = null

export function normalizeRcloneRemoteName(remote) {
  return String(remote).trim().replace(/:$/, "")
}

export function createRemoteTarget(config) {
  return `${normalizeRcloneRemoteName(config.rclone.remote)}:${config.remoteDir}`
}

export function assertRcloneReady(remote) {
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

export function normalizePosixDir(rawDir) {
  const unified = String(rawDir || "").trim().replace(/\\/g, "/")
  if (!unified) return ""
  const normalized = path.posix.normalize(unified)
  return normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized
}

export function loadAllowedRemotePrefixes(filePath) {
  if (!filePath && INLINE_ALLOWED_REMOTE_PREFIXES) {
    return [...INLINE_ALLOWED_REMOTE_PREFIXES]
  }
  filePath = filePath || ALLOWED_REMOTE_DIRS_FILE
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

export function assertSafeRemoteDir(remoteDir, whitelistPath) {
  const whitelistLabel = whitelistPath || (INLINE_ALLOWED_REMOTE_PREFIXES ? "内联白名单" : ALLOWED_REMOTE_DIRS_FILE)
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
    `不允许的 REMOTE_DIR (${raw})：不在允许的远端目录白名单中（当前允许前缀: ${prefixes.join(", ")}），如需扩展请编辑 ${whitelistLabel}`
  )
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
  let skippedSymlinks = 0
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name)
      const relPosix = path.relative(rootDir, fullPath).replace(/\\/g, "/")
      if (isExcludedPath(relPosix, excludes)) continue
      if (entry.isSymbolicLink()) {
        skippedSymlinks += 1
        continue
      }
      if (entry.isDirectory()) {
        walk(fullPath)
      } else if (entry.isFile()) {
        files += 1
        bytes += fs.statSync(fullPath).size
      }
    }
  }
  walk(rootDir)
  if (skippedSymlinks > 0) {
    console.warn(`⚠️ 本地目录跳过 ${skippedSymlinks} 个符号链接（与 rclone 默认行为一致）`)
  }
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
    ...(process.stdout.isTTY ? ["--progress"] : []),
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
