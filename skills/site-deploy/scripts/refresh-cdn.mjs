#!/usr/bin/env node
/**
 * refresh-cdn.mjs — 仅刷新 CDN 缓存（Cloudflare cf CLI / 腾讯云备用）。
 *
 * 用法:
 *   node refresh-cdn.mjs [--cwd <projectRoot>] [--env <envFile>]
 */

import {
  parseArgs,
  resolveEnvPath,
  loadEnv,
  loadDeployConfig,
  refreshCdn,
} from "./common.mjs"

function printHelp() {
  console.log(`Usage: node refresh-cdn.mjs [--cwd <projectRoot>] [--env <envFile>]

  --cwd  Project root (default: process.cwd()). Env defaults to <cwd>/actions/.env
  --env  Explicit path to .env
`)
}

async function main() {
  const options = parseArgs()
  if (options.help) {
    printHelp()
    return
  }

  try {
    loadEnv(resolveEnvPath(options))
    const config = loadDeployConfig()
    await refreshCdn(config, { strict: true })
  } catch (error) {
    console.error("❌ CDN 刷新失败:", error.message || error)
    process.exitCode = 1
  }
}

main()
