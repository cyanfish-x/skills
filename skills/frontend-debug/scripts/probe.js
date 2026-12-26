#!/usr/bin/env node
/**
 * frontend-debug 统一控制脚本（Node 零依赖）
 *
 * 子命令：
 *   gen       生成带 // #region probe 标记的 JS 埋点片段（含 keepalive、可选限流/RAF）
 *   clean     清理单个文件中的全部或指定 probe_id 埋点
 *   clean-all 扫描目录并清理所有残留埋点
 *   read      读取并过滤 .frontend-debug/logs.jsonl
 *   stop      优雅停止本地日志服务并清理 .frontend-debug 目录
 */

const fs = require("fs");
const http = require("http");
const path = require("path");

const DEFAULT_PORT = 7559;
const REGION_OPEN_RE = /^\s*\/\/\s*#region\s+probe\s+(\S+)/i;
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".output",
  ".frontend-debug"
]);
const CODE_EXTS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".mts",
  ".cts",
  ".jsx",
  ".tsx",
  ".vue",
  ".svelte",
  ".html"
]);

const BOOL_FLAGS = new Set(["raf", "dry-run", "keep-logs", "help"]);
const VALUE_FLAGS = new Set([
  "probe-id",
  "location",
  "message",
  "fields",
  "port",
  "extra",
  "session",
  "throttle",
  "max-hits",
  "file",
  "dir",
  "limit"
]);

function printHelp() {
  process.stdout.write(
    `Usage: node probe.js <gen|clean|clean-all|read|stop> [options]

Commands:
  gen        Generate JS probe snippet with // #region probe markers
             --probe-id <id> --location <loc> --message <msg> --fields <a,b>
             [--port <num>] [--session <id>] [--raf] [--throttle <ms>] [--max-hits <n>] [--extra <note>]
  clean      Remove probes from a single file: clean <file> [--probe-id <id>]
  clean-all  Scan directory and remove probes: clean-all [dir] [--probe-id <id>] [--dry-run]
  read       Read .frontend-debug/logs.jsonl: read [--file <path>] [--probe-id <id>] [--session <id>] [--limit <n>]
  stop       Stop local log server and remove .frontend-debug/: stop [--port <num>] [--keep-logs]
`
  );
}

function parseIntOption(name, raw, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`参数 --${name} 值非法: ${raw}（应为 ${min}~${max} 的整数）`);
  }
  return value;
}

function parseArgs(argv) {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    return { cmd: "help", opts: { help: true }, positional: [] };
  }

  const cmd = argv[0] && !argv[0].startsWith("-") ? argv[0] : "gen";
  const startIdx = argv[0] && !argv[0].startsWith("-") ? 1 : 0;
  const opts = {};
  const positional = [];
  for (let i = startIdx; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      if (BOOL_FLAGS.has(key)) {
        opts[key] = true;
      } else if (VALUE_FLAGS.has(key)) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith("--")) {
          throw new Error(`参数 --${key} 缺少值（可用 --help 查看用法）`);
        }
        opts[key] = next;
        i++;
      } else {
        throw new Error(`未知参数: ${arg}（可用 --help 查看用法）`);
      }
    } else if (arg.startsWith("-")) {
      throw new Error(`未知参数: ${arg}（可用 --help 查看用法）`);
    } else {
      positional.push(arg);
    }
  }
  return { cmd, opts, positional };
}

function buildSendCall(url, probeId, location, message, dataExpr, sessionId) {
  const payloadParts = [
    `probe_id: ${JSON.stringify(probeId)}`,
    `location: ${JSON.stringify(location)}`,
    `message: ${JSON.stringify(message)}`,
    `data: ${dataExpr}`,
    `timestamp: Date.now()`
  ];
  if (sessionId) {
    payloadParts.push(`sessionId: ${JSON.stringify(sessionId)}`);
  }
  return [
    `fetch(${JSON.stringify(url)}, {`,
    `  method: 'POST',`,
    `  keepalive: true,`,
    `  headers: { 'Content-Type': 'application/json' },`,
    `  body: JSON.stringify({ ${payloadParts.join(", ")} })`,
    `}).catch(() => {});`
  ];
}

function cmdGen(opts) {
  const probeId = opts["probe-id"] || "H1";
  const location = opts.location || "";
  const message = opts.message || "";
  const fieldsRaw = opts.fields || "";
  const port = opts.port !== undefined ? parseIntOption("port", opts.port, { min: 1, max: 65535 }) : DEFAULT_PORT;
  const extra = opts.extra || "";
  const sessionId = opts.session || "";
  const useRaf = Boolean(opts.raf);
  const throttleMs = opts.throttle !== undefined ? parseIntOption("throttle", opts.throttle, { min: 0 }) : 0;
  const maxHits = opts["max-hits"] !== undefined ? parseIntOption("max-hits", opts["max-hits"], { min: 0 }) : 0;

  const fieldList = fieldsRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const dataExpr = fieldList.length ? `{ ${fieldList.join(", ")} }` : "{}";
  const url = `http://127.0.0.1:${port}/ingest/${probeId}`;

  const inner = [];
  if (maxHits > 0) {
    inner.push(
      `const __hits = (globalThis.__probeHits = globalThis.__probeHits || {});`,
      `__hits[${JSON.stringify(probeId)}] = (__hits[${JSON.stringify(probeId)}] || 0) + 1;`,
      `if (__hits[${JSON.stringify(probeId)}] <= ${maxHits}) {`
    );
  }
  if (throttleMs > 0) {
    inner.push(
      `const __last = (globalThis.__probeLast = globalThis.__probeLast || {});`,
      `const __now = Date.now();`,
      `if (__now - (__last[${JSON.stringify(probeId)}] || 0) >= ${throttleMs}) {`,
      `  __last[${JSON.stringify(probeId)}] = __now;`
    );
  }

  const sendLines = buildSendCall(url, probeId, location, message, dataExpr, sessionId);
  const pad = "  ".repeat((maxHits > 0 ? 1 : 0) + (throttleMs > 0 ? 1 : 0));
  for (const line of sendLines) {
    inner.push(pad + line);
  }

  if (useRaf) {
    const rafId = `${probeId}-nextframe`;
    const rafUrl = `http://127.0.0.1:${port}/ingest/${rafId}`;
    const rafSend = buildSendCall(rafUrl, rafId, location, message, dataExpr, sessionId);
    inner.push(`${pad}requestAnimationFrame(() => {`);
    for (const line of rafSend) {
      inner.push(`${pad}  ${line}`);
    }
    inner.push(`${pad}});`);
  }

  if (throttleMs > 0) inner.push("}");
  if (maxHits > 0) inner.push("}");

  const lines = [`// #region probe ${probeId}`];
  if (extra) lines.push(`// note: ${extra}`);
  lines.push("try {");
  for (const line of inner) {
    lines.push("  " + line);
  }
  lines.push("} catch (e) {}", "// #endregion");

  process.stdout.write(lines.join("\n") + "\n");
}

function cleanFileContent(content, onlyId) {
  const lines = content.split(/\r?\n/);
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const out = [];
  const removedIds = [];
  const unclosed = [];
  let i = 0;

  while (i < lines.length) {
    const m = REGION_OPEN_RE.exec(lines[i]);
    if (m) {
      const pid = m[1];
      let j = i + 1;
      while (j < lines.length && !lines[j].includes("#endregion")) {
        j++;
      }
      if (j >= lines.length) {
        // 找不到闭合的 #endregion 时禁止吞到 EOF，保护后续业务源码不被误删
        unclosed.push({ id: pid, line: i + 1 });
        out.push(lines[i]);
        i++;
        continue;
      }
      if (!onlyId || pid === onlyId) {
        removedIds.push(pid);
        i = j + 1;
        continue;
      }
      out.push(...lines.slice(i, j + 1));
      i = j + 1;
      continue;
    }
    out.push(lines[i]);
    i++;
  }

  if (unclosed.length > 0) {
    return { newContent: content, removedIds: [], unclosed };
  }
  return { newContent: out.join(eol), removedIds, unclosed };
}

function cmdClean(opts, positional) {
  const filePath = positional[0] || opts.file;
  if (!filePath) {
    process.stderr.write("[probe] 请指定要清理的文件路径\n");
    process.exit(1);
  }
  const onlyId = typeof opts["probe-id"] === "string" ? opts["probe-id"] : null;
  let content;
  try {
    content = fs.readFileSync(filePath, "utf8");
  } catch (e) {
    process.stderr.write(`[probe] 读取失败: ${e.message}\n`);
    process.exit(1);
  }

  const { newContent, removedIds, unclosed } = cleanFileContent(content, onlyId);
  if (unclosed.length > 0) {
    const locs = unclosed.map((u) => `${filePath}:${u.line} (${u.id})`).join(", ");
    process.stderr.write(
      `[probe] 发现未闭合的 #region probe（缺少 #endregion），已中止修改以防误删源码: ${locs}\n`
    );
    process.exit(1);
  }
  if (newContent !== content) {
    fs.writeFileSync(filePath, newContent, "utf8");
  }
  process.stdout.write(
    JSON.stringify({ removed: removedIds.length, ids: removedIds, file: filePath }) + "\n"
  );
}

function walkFiles(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (entry.isFile() && CODE_EXTS.has(path.extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

function cmdCleanAll(opts, positional) {
  const rootDir = path.resolve(positional[0] || opts.dir || process.cwd());
  const onlyId = typeof opts["probe-id"] === "string" ? opts["probe-id"] : null;
  const dryRun = Boolean(opts["dry-run"]);
  const files = walkFiles(rootDir);
  const details = [];
  const unclosedFiles = [];
  let totalRemoved = 0;

  for (const file of files) {
    let content;
    try {
      content = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (!content.includes("#region probe")) continue;
    const { newContent, removedIds, unclosed } = cleanFileContent(content, onlyId);
    if (unclosed.length > 0) {
      const rel = path.relative(rootDir, file);
      unclosedFiles.push({ file: rel, unclosed });
      process.stderr.write(
        `[probe] 发现未闭合的 #region probe（缺少 #endregion），已跳过修改: ${rel}:${unclosed[0].line}\n`
      );
      continue;
    }
    if (removedIds.length > 0) {
      if (!dryRun && newContent !== content) {
        fs.writeFileSync(file, newContent, "utf8");
      }
      totalRemoved += removedIds.length;
      details.push({ file: path.relative(rootDir, file), removed: removedIds.length, ids: removedIds });
    }
  }

  process.stdout.write(
    JSON.stringify({
      dryRun,
      filesScanned: files.length,
      filesCleaned: details.length,
      totalRemoved,
      details,
      unclosedFiles
    }) + "\n"
  );
  if (unclosedFiles.length > 0) {
    process.exitCode = 1;
  }
}

function cmdRead(opts) {
  const logFile = path.resolve(opts.file || path.join(process.cwd(), ".frontend-debug", "logs.jsonl"));
  if (!fs.existsSync(logFile)) {
    process.stderr.write(`[probe] 日志文件不存在: ${logFile}\n`);
    process.exit(1);
  }
  const filterId = typeof opts["probe-id"] === "string" ? opts["probe-id"] : null;
  const filterSession = typeof opts.session === "string" ? opts.session : null;
  const limit = opts.limit !== undefined ? parseIntOption("limit", opts.limit, { min: 0 }) : 0;

  const lines = fs
    .readFileSync(logFile, "utf8")
    .split(/\r?\n/)
    .filter(Boolean);

  const matched = [];
  for (const line of lines) {
    if (!filterId && !filterSession) {
      matched.push(line);
      continue;
    }
    try {
      const obj = JSON.parse(line);
      if (filterId && obj.probe_id !== filterId) continue;
      if (filterSession && obj.session_id !== filterSession) continue;
      matched.push(line);
    } catch {
      // 忽略非 JSON 行
    }
  }

  const out = limit > 0 ? matched.slice(-limit) : matched;
  process.stdout.write(out.join("\n") + (out.length ? "\n" : ""));
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM";
  }
}

function readServerMeta(logDir) {
  const metaFile = path.join(logDir, "server.json");
  if (!fs.existsSync(metaFile)) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
    return meta && typeof meta === "object" ? meta : null;
  } catch {
    return null;
  }
}

function cmdStop(opts) {
  const keepLogs = Boolean(opts["keep-logs"]);
  const logDir = path.resolve(process.cwd(), ".frontend-debug");
  const meta = readServerMeta(logDir);
  const port =
    opts.port !== undefined
      ? parseIntOption("port", opts.port, { min: 1, max: 65535 })
      : meta && Number.isInteger(meta.port)
        ? meta.port
        : DEFAULT_PORT;

  const req = http.request(
    { hostname: "127.0.0.1", port, path: "/shutdown", method: "POST", timeout: 2000 },
    (res) => {
      res.resume();
      cleanupLogs(true);
    }
  );
  req.on("error", () => cleanupLogs(false));
  req.on("timeout", () => {
    req.destroy();
    cleanupLogs(false);
  });
  req.end();

  function cleanupLogs(stoppedServer) {
    if (!stoppedServer && meta && isProcessAlive(meta.pid)) {
      process.stderr.write(
        `[probe] 无法通过端口 ${port} 停止仍在运行的日志服务 (pid=${meta.pid}, port=${meta.port})，保留 .frontend-debug/ 目录\n`
      );
      process.stdout.write(
        JSON.stringify({
          ok: false,
          port,
          pid: meta.pid,
          stoppedServer: false,
          removedLogDir: false
        }) + "\n"
      );
      process.exitCode = 1;
      return;
    }

    let removedDir = false;
    if (!keepLogs && fs.existsSync(logDir)) {
      fs.rmSync(logDir, { recursive: true, force: true });
      removedDir = true;
    }
    process.stdout.write(
      JSON.stringify({ ok: true, port, stoppedServer, removedLogDir: removedDir }) + "\n"
    );
  }
}

function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`[probe] ${e.message}\n`);
    process.exit(1);
  }

  const { cmd, opts, positional } = parsed;
  if (cmd === "help" || opts.help) {
    printHelp();
    return;
  }

  try {
    switch (cmd) {
      case "gen":
        cmdGen(opts);
        break;
      case "clean":
        cmdClean(opts, positional);
        break;
      case "clean-all":
        cmdCleanAll(opts, positional);
        break;
      case "read":
        cmdRead(opts);
        break;
      case "stop":
        cmdStop(opts);
        break;
      default:
        process.stderr.write(`[probe] 未知子命令: ${cmd} (支持 gen / clean / clean-all / read / stop)\n`);
        process.exit(1);
    }
  } catch (e) {
    process.stderr.write(`[probe] ${e.message}\n`);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { parseArgs, cleanFileContent };
