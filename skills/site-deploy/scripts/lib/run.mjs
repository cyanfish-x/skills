/**
 * lib/run.mjs — 通用子进程执行工具（零依赖）。
 */
import { spawn } from "node:child_process"

export function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: "inherit",
      shell: false,
      ...options,
    })

    child.on("error", reject)
    child.on("close", (code) => {
      if (code === 0) return resolve()
      reject(new Error(`${command} 执行失败，退出码: ${code}`))
    })
  })
}
