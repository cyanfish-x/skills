/**
 * lib/cdn/tencent.mjs — 腾讯云 CDN 备用刷新（原生 TC3-HMAC-SHA256 签名，无外部依赖）。
 */
import crypto from "node:crypto"

function sha256Hex(str) {
  return crypto.createHash("sha256").update(str).digest("hex")
}

function hmacSha256(key, msg) {
  return crypto.createHmac("sha256", key).update(msg).digest()
}

export async function refreshTencentPathCache(tencent, { strict }) {
  console.log("🔄 正在刷新腾讯云 CDN 缓存...")
  const host = "cdn.tencentcloudapi.com"
  const service = "cdn"
  const timestamp = Math.floor(Date.now() / 1000)
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10)
  const payload = JSON.stringify({ Paths: tencent.flushPaths, FlushType: "flush" })

  const canonicalRequest = [
    "POST",
    "/",
    "",
    `content-type:application/json; charset=utf-8\nhost:${host}\n`,
    "content-type;host",
    sha256Hex(payload),
  ].join("\n")

  const scope = `${date}/${service}/tc3_request`
  const stringToSign = ["TC3-HMAC-SHA256", String(timestamp), scope, sha256Hex(canonicalRequest)].join("\n")

  const secretDate = hmacSha256(`TC3${tencent.secretKey}`, date)
  const secretService = hmacSha256(secretDate, service)
  const secretSigning = hmacSha256(secretService, "tc3_request")
  const signature = crypto.createHmac("sha256", secretSigning).update(stringToSign).digest("hex")

  const authorization =
    `TC3-HMAC-SHA256 Credential=${tencent.secretId}/${scope}, ` +
    `SignedHeaders=content-type;host, Signature=${signature}`

  try {
    const res = await fetch(`https://${host}`, {
      method: "POST",
      headers: {
        Authorization: authorization,
        "Content-Type": "application/json; charset=utf-8",
        Host: host,
        "X-TC-Action": "PurgePathCache",
        "X-TC-Timestamp": String(timestamp),
        "X-TC-Version": "2018-06-06",
        "X-TC-Region": tencent.region,
      },
      body: payload,
      signal: AbortSignal.timeout(15000),
    })
    const data = await res.json()
    if (!res.ok || data?.Response?.Error) {
      const errInfo = data?.Response?.Error
      throw new Error(errInfo ? `${errInfo.Code}: ${errInfo.Message}` : `HTTP ${res.status}`)
    }
    console.log("✅ 腾讯云 CDN 刷新请求已提交:", data.Response?.TaskId || "OK")
  } catch (err) {
    const msg = `腾讯云 CDN 刷新失败: ${err.message || err}`
    if (strict) throw new Error(msg)
    console.error(`❌ ${msg}`)
  }
}
