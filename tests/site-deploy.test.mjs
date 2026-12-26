import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { loadEnv, parseArgs, resolveEnvPath } from "../skills/site-deploy/scripts/lib/env.mjs"
import {
  assertSafeRemoteDir,
  createRemoteTarget,
  normalizeRcloneRemoteName,
} from "../skills/site-deploy/scripts/lib/sync.mjs"
import {
  buildCfPurgeInvocation,
  isNoProxyHost,
  normalizeProxyUrl,
} from "../skills/site-deploy/scripts/lib/cdn/cloudflare.mjs"
import { buildBundle, parseEjectArgs } from "../skills/site-deploy/scripts/eject.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SCRIPTS_DIR = path.resolve(__dirname, "..", "skills", "site-deploy", "scripts")
const WHITELIST_PATH = path.resolve(__dirname, "..", "skills", "site-deploy", "references", "allowed_remote_dirs.txt")

test("assertSafeRemoteDir: 放行白名单子目录并规范化路径", () => {
  assert.equal(assertSafeRemoteDir("/var/www/my-site/", WHITELIST_PATH), "/var/www/my-site")
  assert.equal(assertSafeRemoteDir("\\var\\www\\docs\\v2\\", WHITELIST_PATH), "/var/www/docs/v2")
  assert.equal(assertSafeRemoteDir("/apps/demo", WHITELIST_PATH), "/apps/demo")
})

test("assertSafeRemoteDir: 拦截危险根路径与特殊符号", () => {
  for (const bad of ["", "   ", "/", "\\", ".", "..", "~"]) {
    assert.throws(() => assertSafeRemoteDir(bad, WHITELIST_PATH), /危险的 REMOTE_DIR/)
  }
})

test("assertSafeRemoteDir: 禁止直接部署到白名单根目录本身", () => {
  assert.throws(() => assertSafeRemoteDir("/var/www", WHITELIST_PATH), /禁止直接部署到白名单根目录/)
  assert.throws(() => assertSafeRemoteDir("/var/www/", WHITELIST_PATH), /禁止直接部署到白名单根目录/)
  assert.throws(() => assertSafeRemoteDir("/apps", WHITELIST_PATH), /禁止直接部署到白名单根目录/)
})

test("assertSafeRemoteDir: 拦截路径穿越逃逸与相似前缀伪匹配", () => {
  assert.throws(() => assertSafeRemoteDir("/var/www/../etc/passwd", WHITELIST_PATH), /不允许的 REMOTE_DIR/)
  assert.throws(() => assertSafeRemoteDir("/var/www/site/../../root", WHITELIST_PATH), /不允许的 REMOTE_DIR/)
  assert.throws(() => assertSafeRemoteDir("/var/www2/site", WHITELIST_PATH), /不允许的 REMOTE_DIR/)
  assert.throws(() => assertSafeRemoteDir("/etc/nginx", WHITELIST_PATH), /不允许的 REMOTE_DIR/)
})

test("parseArgs 与 resolveEnvPath: 正确区分默认、命名环境与显式路径", () => {
  const cwd = path.resolve(os.tmpdir(), "site-deploy-cwd")
  const origDeployEnv = process.env.DEPLOY_ENV
  try {
    delete process.env.DEPLOY_ENV

    const defaultOpts = parseArgs(["--cwd", cwd, "--dry-run", "--skip-cdn"])
    assert.equal(defaultOpts.dryRun, true)
    assert.equal(defaultOpts.skipCdn, true)
    assert.equal(resolveEnvPath(defaultOpts), path.resolve(cwd, "actions", ".env"))

    const namedOpts = parseArgs(["--cwd", cwd, "--env", "prod"])
    assert.equal(resolveEnvPath(namedOpts), path.resolve(cwd, "actions", ".env.prod"))

    const explicitOpts = parseArgs(["--cwd", cwd, "--env", "./custom.env"])
    assert.equal(resolveEnvPath(explicitOpts), path.resolve("./custom.env"))

    process.env.DEPLOY_ENV = "staging"
    assert.equal(resolveEnvPath({ cwd, env: null }), path.resolve(cwd, "actions", ".env.staging"))
  } finally {
    if (origDeployEnv === undefined) delete process.env.DEPLOY_ENV
    else process.env.DEPLOY_ENV = origDeployEnv
  }
})

test("loadEnv: 支持 BOM、引号、export 与行尾注释，且不覆盖已有环境变量", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "site-deploy-env-"))
  const envFile = path.join(tmpDir, ".env.test")
  const keys = ["TEST_SD_QUOTED", "TEST_SD_COMMENT", "TEST_SD_EXPORT", "TEST_SD_KEEP"]
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]))

  try {
    for (const k of keys) delete process.env[k]
    process.env.TEST_SD_KEEP = "from-shell"

    fs.writeFileSync(
      envFile,
      [
        "\uFEFF# 注释行",
        'TEST_SD_QUOTED="hello world"',
        "TEST_SD_COMMENT=plain_value # 行尾注释",
        "export TEST_SD_EXPORT='single_quoted'",
        "TEST_SD_KEEP=from-file",
      ].join("\n"),
      "utf8"
    )

    loadEnv(envFile)
    assert.equal(process.env.TEST_SD_QUOTED, "hello world")
    assert.equal(process.env.TEST_SD_COMMENT, "plain_value")
    assert.equal(process.env.TEST_SD_EXPORT, "single_quoted")
    assert.equal(process.env.TEST_SD_KEEP, "from-shell")

    // 不存在的环境文件应列出同目录候选
    assert.throws(
      () => loadEnv(path.join(tmpDir, ".env.missing")),
      /可用环境文件: \.env\.test/
    )
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test("normalizeRcloneRemoteName 与 createRemoteTarget: 规范化冒号并拼接目标", () => {
  assert.equal(normalizeRcloneRemoteName("prod-oss:"), "prod-oss")
  assert.equal(normalizeRcloneRemoteName(" prod-oss "), "prod-oss")
  assert.equal(
    createRemoteTarget({ rclone: { remote: "prod-oss:" }, remoteDir: "/var/www/docs" }),
    "prod-oss:/var/www/docs"
  )
})

test("parseArgs 与 parseEjectArgs: 拒绝未知参数与缺值参数（防误触发真实部署）", () => {
  assert.throws(() => parseArgs(["--dryrun"]), /未知参数: --dryrun/)
  assert.throws(() => parseArgs(["unexpected"]), /未知参数: unexpected/)
  assert.throws(() => parseArgs(["--env"]), /缺少环境名或文件路径/)
  assert.throws(() => parseArgs(["--env", "--dry-run"]), /缺少环境名或文件路径/)
  assert.throws(() => parseArgs(["--cwd"]), /缺少目录路径/)

  assert.throws(() => parseEjectArgs(["--forse"]), /未知参数: --forse/)
  assert.throws(() => parseEjectArgs(["--cwd"]), /缺少项目目录路径/)
  assert.throws(() => parseEjectArgs(["--cwd", "--force"]), /缺少项目目录路径/)
})

test("cloudflare: 无 shell 直传合法 JSON，shell 兜底时拦截危险元字符", () => {
  const noShell = buildCfPurgeInvocation(
    { command: "cf", prefixArgs: [], shell: false },
    "example.com",
    '{"files": ["https://example.com/a?x=1&y=2"]}'
  )
  assert.equal(noShell.shell, false)
  assert.deepEqual(noShell.args, [
    "cache",
    "purge",
    "-z",
    "example.com",
    "--body",
    '{"files":["https://example.com/a?x=1&y=2"]}',
    "-f",
  ])

  const safeShell = buildCfPurgeInvocation(
    { command: "cf.cmd", prefixArgs: [], shell: true },
    "example.com",
    '{"purge_everything": true}'
  )
  assert.equal(safeShell.shell, true)
  assert.equal(safeShell.args[5], '"{\\"purge_everything\\":true}"')

  for (const payload of [
    '{"files":["https://example.com/a&calc"]}',
    '{"files":["https://example.com/$(whoami)"]}',
    '{"files":["https://example.com/%PATH%"]}',
  ]) {
    assert.throws(
      () => buildCfPurgeInvocation({ command: "cf.cmd", prefixArgs: [], shell: true }, "example.com", payload),
      /不安全的 shell 元字符/
    )
  }

  assert.equal(normalizeProxyUrl("http=127.0.0.1:7897;https=127.0.0.1:7898"), "http://127.0.0.1:7898")
  assert.equal(normalizeProxyUrl("REG_SZ"), null)
  assert.equal(isNoProxyHost("api.cloudflare.com", "localhost,.cloudflare.com"), true)
  assert.equal(isNoProxyHost("api.cloudflare.com", "localhost,example.com"), false)
})

test("eject.mjs: 生成的单文件 deploy.mjs 语法合法、支持 --help 且拒绝未知参数", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "site-deploy-eject-"))
  try {
    const bundle = buildBundle()
    const outFile = path.join(tmpDir, "deploy.mjs")
    fs.writeFileSync(outFile, bundle, "utf8")

    const syntaxCheck = spawnSync(process.execPath, ["--check", outFile], { encoding: "utf8" })
    assert.equal(syntaxCheck.status, 0, syntaxCheck.stderr)

    const helpRun = spawnSync(process.execPath, [outFile, "--help"], { encoding: "utf8" })
    assert.equal(helpRun.status, 0, helpRun.stderr)
    assert.match(helpRun.stdout, /Usage: node deploy\.mjs/)

    const badFlagRun = spawnSync(process.execPath, [outFile, "--dryrun"], { encoding: "utf8" })
    assert.notEqual(badFlagRun.status, 0)
    assert.match(badFlagRun.stderr, /未知参数: --dryrun/)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test("login-cf.mjs: --help 立即退出且不拉起 cf auth login", () => {
  const loginScript = path.join(SCRIPTS_DIR, "login-cf.mjs")
  const res = spawnSync(process.execPath, [loginScript, "--help"], { encoding: "utf8" })
  assert.equal(res.status, 0, res.stderr)
  assert.match(res.stdout, /Usage: node login-cf\.mjs/)

  const badRes = spawnSync(process.execPath, [loginScript, "--unknown"], { encoding: "utf8" })
  assert.notEqual(badRes.status, 0)
  assert.match(badRes.stderr, /未知参数: --unknown/)
})
