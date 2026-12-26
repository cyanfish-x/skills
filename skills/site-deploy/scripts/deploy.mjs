#!/usr/bin/env node
/**
 * deploy.mjs — rclone 增量同步本地构建产物，可选 CDN 缓存刷新（Cloudflare / 腾讯云）。
 *
 * 用法:
 *   node deploy.mjs [--cwd <projectRoot>] [--env <name|path>] [--skip-cdn] [--dry-run]
 */

import { parseArgs, resolveEnvPath, loadEnv } from "./lib/env.mjs"
import { loadDeployConfig, assertSyncConfig } from "./lib/config.mjs"
import { syncFilesByRclone, assertSafeRemoteDir, assertRcloneReady } from "./lib/sync.mjs"
import { refreshCdn } from "./lib/cdn/index.mjs"

function printHelp() {
  console.log(`Usage: node deploy.mjs [--cwd <projectRoot>] [--env <name|path>] [--skip-cdn] [--dry-run]

  --cwd       Project root (default: process.cwd()). Env defaults to <cwd>/actions/.env
  --env       Environment name (reads <cwd>/actions/.env.<name>, e.g. prod/test)
              or explicit path to .env file
  --skip-cdn  Sync only; do not purge CDN cache
  --dry-run   Preview rclone sync changes without modifying remote or purging CDN
`)
}

async function main() {
  try {
    const options = parseArgs()
    if (options.help) {
      printHelp()
      return
    }

    loadEnv(resolveEnvPath(options))
    const config = loadDeployConfig()
    assertSyncConfig(config, { cwd: options.cwd })
    assertSafeRemoteDir(config.remoteDir)
    assertRcloneReady(config.rclone.remote)

    await syncFilesByRclone(config, { dryRun: options.dryRun })

    if (options.dryRun) {
      console.log("ℹ️ dry-run 模式，跳过 CDN 刷新")
      console.log("🎉 部署演练结束！")
      return
    }

    if (options.skipCdn) {
      console.log("ℹ️ 已指定 --skip-cdn，跳过 CDN 刷新")
    } else {
      await refreshCdn(config, { strict: false })
    }

    console.log("🎉 部署全流程结束！")
  } catch (error) {
    console.error("❌ 部署过程中止:", error.message || error)
    process.exitCode = 1
  }
}

main()
