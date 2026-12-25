/**
 * lib/cdn/index.mjs — 按配置分发 CDN 缓存刷新（Cloudflare / 腾讯云，可同时启用）。
 */
import { refreshCloudflareCache } from "./cloudflare.mjs"
import { refreshTencentPathCache } from "./tencent.mjs"

export async function refreshCdn(config, opts = {}) {
  const strict = opts.strict === true
  const hasCf = Boolean(config.cloudflare.zone)
  const hasTencent =
    Boolean(config.tencent.secretId) &&
    Boolean(config.tencent.secretKey) &&
    config.tencent.flushPaths.length > 0

  if (hasCf) {
    await refreshCloudflareCache(config.cloudflare, { strict })
  }
  if (hasTencent) {
    await refreshTencentPathCache(config.tencent, { strict })
  }
  if (!hasCf && !hasTencent) {
    const msg = "未配置 CLOUDFLARE_ZONE 或腾讯云 CDN 参数，跳过 CDN 缓存刷新"
    if (strict) throw new Error(msg)
    console.warn(`⚠️ ${msg}`)
  }
}
