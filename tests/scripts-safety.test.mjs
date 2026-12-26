import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "..")
const require = createRequire(import.meta.url)

const PROBE_SCRIPT = path.join(REPO_ROOT, "skills", "frontend-debug", "scripts", "probe.js")
const LOG_SERVER_SCRIPT = path.join(REPO_ROOT, "skills", "frontend-debug", "scripts", "log_server.js")
const PUBLISH_PS1 = path.join(REPO_ROOT, "skills", "npm-release", "scripts", "publish-web.ps1")
const WEEKLY_PY = path.join(REPO_ROOT, "skills", "weekly-report", "scripts", "gather_weekly_commits.py")
const CONTEXT_PY = path.join(REPO_ROOT, "skills", "living-context", "scripts", "check_context.py")

const { cleanFileContent, parseArgs: parseProbeArgs } = require(PROBE_SCRIPT)

function findPython() {
  const candidates = [
    { cmd: "python", prefixArgs: [] },
    { cmd: "python3", prefixArgs: [] },
    { cmd: "py", prefixArgs: ["-3"] },
    { cmd: "uv", prefixArgs: ["run", "python"] },
  ]
  for (const cand of candidates) {
    const res = spawnSync(cand.cmd, [...cand.prefixArgs, "--version"], { encoding: "utf8" })
    if (!res.error && res.status === 0 && /Python\s+3\./i.test(`${res.stdout}${res.stderr}`)) {
      return cand
    }
  }
  return null
}

function runPython(py, args, opts = {}) {
  return spawnSync(py.cmd, [...py.prefixArgs, "-B", ...args], { encoding: "utf8", ...opts })
}

function postJson(port, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body)
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: urlPath,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(data),
        },
      },
      (res) => {
        let chunks = ""
        res.on("data", (c) => (chunks += c))
        res.on("end", () => resolve({ status: res.statusCode, body: chunks }))
      }
    )
    req.on("error", reject)
    req.end(data)
  })
}

test("frontend-debug: --help 与严格参数校验", () => {
  const probeHelp = spawnSync(process.execPath, [PROBE_SCRIPT, "--help"], { encoding: "utf8" })
  assert.equal(probeHelp.status, 0, probeHelp.stderr)
  assert.match(probeHelp.stdout, /Usage: node probe\.js/)

  const serverHelp = spawnSync(process.execPath, [LOG_SERVER_SCRIPT, "--help"], { encoding: "utf8" })
  assert.equal(serverHelp.status, 0, serverHelp.stderr)
  assert.match(serverHelp.stdout, /Usage: node log_server\.js/)

  assert.throws(() => parseProbeArgs(["gen", "--fields"]), /缺少值/)
  assert.throws(() => parseProbeArgs(["gen", "--port", "--raf"]), /缺少值/)
  assert.throws(() => parseProbeArgs(["gen", "--bogus"]), /未知参数/)

  const badPort = spawnSync(process.execPath, [LOG_SERVER_SCRIPT, "--port"], { encoding: "utf8" })
  assert.notEqual(badPort.status, 0)
  assert.match(badPort.stderr, /缺少端口号/)
})

test("frontend-debug: cleanFileContent 遇到未闭合 #region probe 时拒绝误删后续源码", () => {
  const broken = [
    "const a = 1;",
    "// #region probe H1",
    "fetch('http://127.0.0.1:7559/ingest/H1');",
    "export function keepMe() { return a + 1; }",
  ].join("\n")

  const res = cleanFileContent(broken, null)
  assert.equal(res.unclosed.length, 1)
  assert.equal(res.unclosed[0].id, "H1")
  assert.equal(res.unclosed[0].line, 2)
  assert.equal(res.newContent, broken)

  const closed = [
    "const a = 1;",
    "// #region probe H1",
    "fetch('http://127.0.0.1:7559/ingest/H1');",
    "// #endregion",
    "export function keepMe() { return a + 1; }",
  ].join("\n")

  const ok = cleanFileContent(closed, null)
  assert.equal(ok.unclosed.length, 0)
  assert.deepEqual(ok.removedIds, ["H1"])
  assert.equal(ok.newContent, "const a = 1;\nexport function keepMe() { return a + 1; }")
})

test("frontend-debug: log_server 保留 falsy data、写 server.json，且 probe stop 自动按元信息停服", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "fd-server-"))
  const testPort = 17560 + Math.floor(Math.random() * 1000)
  let serverProc = null

  try {
    serverProc = spawn(process.execPath, [LOG_SERVER_SCRIPT, "--port", String(testPort), "--reset"], {
      cwd: tmpDir,
      stdio: ["ignore", "pipe", "pipe"],
    })

    const startupMeta = await new Promise((resolve, reject) => {
      let buf = ""
      const timer = setTimeout(() => reject(new Error("log_server 启动超时")), 5000)
      serverProc.stdout.on("data", (chunk) => {
        buf += chunk.toString("utf8")
        const idx = buf.indexOf("\n")
        if (idx !== -1) {
          clearTimeout(timer)
          resolve(JSON.parse(buf.slice(0, idx)))
        }
      })
      serverProc.once("exit", (code) => {
        clearTimeout(timer)
        reject(new Error(`log_server 提前退出: ${code}`))
      })
    })

    assert.equal(startupMeta.ok, true)
    const metaPath = path.join(tmpDir, ".frontend-debug", "server.json")
    assert.equal(fs.existsSync(metaPath), true)

    // 验证 falsy data (0, false, "") 不会被吞成 null
    for (const val of [0, false, ""]) {
      const resp = await postJson(startupMeta.port, "/ingest/H1", { probe_id: "H1", data: val })
      assert.equal(resp.status, 200)
    }

    const readRes = spawnSync(process.execPath, [PROBE_SCRIPT, "read"], {
      cwd: tmpDir,
      encoding: "utf8",
    })
    assert.equal(readRes.status, 0, readRes.stderr)
    const records = readRes.stdout
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l))
    assert.deepEqual(
      records.map((r) => r.data),
      [0, false, ""]
    )

    // 不传 --port，probe.js stop 应自动从 server.json 读取非默认端口并停服
    const stopRes = spawnSync(process.execPath, [PROBE_SCRIPT, "stop"], {
      cwd: tmpDir,
      encoding: "utf8",
    })
    assert.equal(stopRes.status, 0, stopRes.stderr)
    const stopJson = JSON.parse(stopRes.stdout.trim())
    assert.equal(stopJson.ok, true)
    assert.equal(stopJson.port, startupMeta.port)
    assert.equal(stopJson.stoppedServer, true)
    assert.equal(stopJson.removedLogDir, true)
    assert.equal(fs.existsSync(path.join(tmpDir, ".frontend-debug")), false)
  } finally {
    if (serverProc && serverProc.exitCode === null) {
      serverProc.kill()
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test("weekly-report: 修复 --repo-dir + --since/--until 崩溃、--module-regex 透传与 reflog 含空格解析", (t) => {
  const py = findPython()
  if (!py) return t.skip("未安装 python")

  // 单边 --since 必须报错而不是静默回退上周
  const singleSide = runPython(py, [WEEKLY_PY, "--since", "2026-07-06"])
  assert.notEqual(singleSide.status, 0)
  assert.match(singleSide.stderr, /必须同时指定/)

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wr-multi-"))
  const repoDir = path.join(tmpRoot, "demo-repo")
  try {
    fs.mkdirSync(path.join(repoDir, "custom", "billing"), { recursive: true })
    const runGit = (args, extraEnv = {}) => {
      const r = spawnSync("git", ["-C", repoDir, ...args], {
        encoding: "utf8",
        env: { ...process.env, ...extraEnv },
      })
      assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`)
    }

    runGit(["init"])
    runGit(["config", "user.name", "Test User"])
    runGit(["config", "user.email", "test@example.com"])
    fs.writeFileSync(path.join(repoDir, "custom", "billing", "invoice.txt"), "hello\n", "utf8")
    runGit(["add", "custom/billing/invoice.txt"])
    runGit(["commit", "-m", "feat: add invoice with spaces in message"], {
      GIT_AUTHOR_DATE: "2026-07-08T10:00:00+08:00",
      GIT_COMMITTER_DATE: "2026-07-08T10:00:00+08:00",
    })

    // 1) 验证 --repo-dir + --since + --until + --module-regex 端到端成功且不崩溃
    const run = runPython(py, [
      WEEKLY_PY,
      "--repo-dir",
      tmpRoot,
      "--no-cache",
      "--since",
      "2026-07-06",
      "--until",
      "2026-07-12",
      "--module-regex",
      "custom/(\\w+)/",
    ])
    assert.equal(run.status, 0, run.stderr)
    const data = JSON.parse(run.stdout)
    assert.equal(data.mode, "multi")
    assert.equal(data.active_repos, 1)
    assert.equal(data.repos[0].groups[0].key, "billing")
    assert.equal(data.repos[0].groups[0].kind, "module")

    // 2) 验证 reflog 含空格提交信息仍能正确解析时间戳（非 TS_UNKNOWN / 非误回退）
    const pyCheck = runPython(py, [
      "-c",
      `import importlib.util, sys
spec = importlib.util.spec_from_file_location("w", sys.argv[1])
mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
ts = mod.probe_latest_ts_fs(sys.argv[2])
assert isinstance(ts, int) and ts > 1700000000, f"unexpected ts={ts}"`,
      WEEKLY_PY,
      repoDir,
    ])
    assert.equal(pyCheck.status, 0, pyCheck.stderr)
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test("living-context: 保留代码块后精确行号，且不存在路径返回非 0", (t) => {
  const py = findPython()
  if (!py) return t.skip("未安装 python")

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-check-"))
  try {
    const mdFile = path.join(tmpDir, "doc.md")
    fs.writeFileSync(
      mdFile,
      [
        "# 标题",
        "",
        "```bash",
        "# fake-heading",
        "echo [not-a-link](missing-in-code.md)",
        "```",
        "",
        "真实死链在 [这里](real-missing.md) 。",
        "指向伪标题的锚点 [锚点](#fake-heading) 。",
      ].join("\n"),
      "utf8"
    )

    const res = runPython(py, [CONTEXT_PY, "--no-git", mdFile])
    assert.equal(res.status, 1)
    // 真实死链在第 8 行，指向代码块内伪标题的坏锚点在第 9 行
    assert.match(res.stdout, /doc\.md:8: broken link -> real-missing\.md/)
    assert.match(res.stdout, /doc\.md:9: missing anchor #fake-heading/)
    assert.doesNotMatch(res.stdout, /missing-in-code\.md/)

    // 显式传入不存在路径返回非 0
    const missing = runPython(py, [CONTEXT_PY, "--no-git", path.join(tmpDir, "nope.md")])
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /not found/i)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test("npm-release: publish-web.ps1 语法合法且拦截非法 Registry/Proxy 参数", (t) => {
  if (process.platform !== "win32") return t.skip("Windows PowerShell 校验仅在 win32 运行")

  // AST 语法解析校验
  const syntaxRes = spawnSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      `$errs = $null; [System.Management.Automation.Language.Parser]::ParseFile('${PUBLISH_PS1.replace(/'/g, "''")}', [ref]$null, [ref]$errs) | Out-Null; if ($errs.Count -gt 0) { $errs | ForEach-Object { Write-Error $_.Message }; exit 1 }`,
    ],
    { encoding: "utf8" }
  )
  assert.equal(syntaxRes.status, 0, syntaxRes.stderr)

  // 注入字符校验
  const badReg = spawnSync(
    "powershell",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      PUBLISH_PS1,
      "-Tarball",
      "dummy.tgz",
      "-Registry",
      'https://registry.npmjs.org/$(whoami)',
    ],
    { encoding: "utf8" }
  )
  assert.notEqual(badReg.status, 0)
  assert.match(badReg.stderr, /非法 -Registry 地址/)
})
