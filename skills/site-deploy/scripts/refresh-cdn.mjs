#!/usr/bin/env node
/**
 * refresh-cdn.mjs — 仅刷新 CDN 缓存（Cloudflare cf CLI / 腾讯云备用）。
 *
 * 用法:
 *   node refresh-cdn.mjs [--cwd <projectRoot>] [--env <name|path>]
 */

import { parseArgs, resolveEnvPath, loadEnv } from "./lib/env.mjs"
import { loadDeployConfig } from "./lib/config.mjs"
import { refreshCdn } from "./lib/cdn/index.mjs"

function printHelp() {
  console.log(`Usage: node refresh-cdn.mjs [--cwd <projectRoot>] [--env <name|path>]

  --cwd  Project root (default: process.cwd()). Env defaults to <cwd>/actions/.env
  --env  Environment name (reads <cwd>/actions/.env.<name>, e.g. prod/test)
         or explicit path to .env file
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
    await refreshCdn(config, { strict: true })
  } catch (error) {
    console.error("❌ CDN 刷新失败:", error.message || error)
    process.exitCode = 1
  }
}

main()
