/**
 * Cron / 内部バッチ用エンドポイントの Bearer 認証。
 *
 * 以前は各 route で
 *   if (cronSecret && authHeader !== `Bearer ${cronSecret}`) return 401
 * としていたため、本番で CRON_SECRET が未設定 (設定漏れ / 誤削除) だと
 * 誰でも cron を叩けてしまう fail-open 状態になっていた
 * (保存検索アラートのメール一斉送信、ハローワーク取込、プラン降格などを外部から発火可能)。
 *
 * ここでは:
 *   - CRON_SECRET 設定済み → `Authorization: Bearer <secret>` 完全一致のみ許可
 *   - CRON_SECRET 未設定 + 本番 (NODE_ENV=production) → 常に拒否 (fail-closed)
 *   - CRON_SECRET 未設定 + 開発/テスト → 許可 (ローカルで手動実行できるように)
 *
 * @returns 認証 OK なら null、NG なら返すべき 401 Response
 */
export function verifyCronRequest(request: Request): Response | null {
  const cronSecret = process.env.CRON_SECRET
  const authHeader = request.headers.get("authorization")

  if (!cronSecret) {
    if (process.env.NODE_ENV === "production") {
      console.error(
        "[cron-auth] CRON_SECRET is not set in production; rejecting request",
      )
      return Response.json({ error: "Unauthorized" }, { status: 401 })
    }
    return null
  }

  if (!timingSafeEqualStr(authHeader ?? "", `Bearer ${cronSecret}`)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }
  return null
}

/** 長さ以外の情報を漏らさない文字列比較 (Edge / Node 双方で動く純 JS 実装) */
function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}
