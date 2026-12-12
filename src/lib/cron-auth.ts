/**
 * Vercel Cron / 内部バッチ用エンドポイントの Bearer 認証。
 *
 * 以前は各 route で `if (cronSecret && authHeader !== ...)` としていたため、
 * CRON_SECRET が未設定の本番環境では誰でも cron を叩けてしまっていた
 * (fail-open)。本番では CRON_SECRET 未設定時に拒否 (fail-closed) する。
 *
 * - 本番 (NODE_ENV=production): CRON_SECRET 必須。未設定なら常に false。
 * - 開発 / テスト: CRON_SECRET 未設定なら許可 (ローカル実行の利便性)。
 */
export function isCronAuthorized(
  request: Request,
  env: { secret?: string; nodeEnv?: string } = {
    secret: process.env.CRON_SECRET,
    nodeEnv: process.env.NODE_ENV,
  }
): boolean {
  const secret = env.secret
  if (!secret) {
    if (env.nodeEnv === "production") {
      console.error("[cron-auth] CRON_SECRET is not set; rejecting request")
      return false
    }
    return true
  }
  const header = request.headers.get("authorization") ?? ""
  return timingSafeEqual(header, `Bearer ${secret}`)
}

/** 長さに依存しない定数時間比較 (Edge / Node 双方で動作)。 */
function timingSafeEqual(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length)
  let diff = a.length ^ b.length
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  }
  return diff === 0
}

export function cronUnauthorizedResponse(): Response {
  return Response.json({ error: "Unauthorized" }, { status: 401 })
}
