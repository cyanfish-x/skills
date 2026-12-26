#!/usr/bin/env node
/**
 * login-cf.mjs — 自动检测本机代理并拉起 `cf auth login` 浏览器 OAuth 授权。
 *
 * 用法:
 *   node login-cf.mjs [--cwd <projectRoot>] [--env <name|path>]
 */

import fs from "node:fs"
import { spawnSync } from "node:child_process"
import { parseArgs, resolveEnvPath, loadEnv } from "./lib/env.mjs"
import { buildCfEnv, resolveCfCommand } from "./lib/cdn/cloudflare.mjs"
import { runCommand } from "./lib/run.mjs"

function printHelp() {
  console.log(`Usage: node login-cf.mjs [--cwd <projectRoot>] [--env <name|path>]

  --cwd  Project root (default: process.cwd()). Env defaults to <cwd>/actions/.env
  --env  Environment name (reads <cwd>/actions/.env.<name>, e.g. prod/test)
         or explicit path to .env file
`)
}

async function main() {
  let options
  try {
    options = parseArgs()
  } catch (error) {
    console.error("❌ 参数错误:", error.message || error)
    process.exitCode = 1
    return
  }

  if (options.help) {
    printHelp()
    return
  }

  const envPath = resolveEnvPath(options)
  if (fs.existsSync(envPath)) {
    loadEnv(envPath)
  }

  const cfCmd = resolveCfCommand()
  const available = cfCmd
    ? spawnSync(cfCmd.command, [...cfCmd.prefixArgs, "--version"], {
        stdio: "ignore",
        shell: cfCmd.shell,
      })
    : { status: 1 }
  if (!cfCmd || available.error || available.status !== 0) {
    console.error("❌ 未找到 cf CLI，请先安装：npm i -g cf")
    process.exitCode = 1
    return
  }

  const { env, description } = await buildCfEnv()
  console.log(`ℹ️ cf ${description}`)
  console.log("🌐 正在拉起 Cloudflare 浏览器授权，请在弹出页面完成登录...")

  try {
    await runCommand(cfCmd.command, [...cfCmd.prefixArgs, "auth", "login"], {
      shell: cfCmd.shell,
      env,
    })
    console.log("✅ Cloudflare 授权完成")
  } catch (error) {
    console.error("❌ Cloudflare 授权失败:", error.message || error)
    process.exitCode = 1
  }
}

main()
