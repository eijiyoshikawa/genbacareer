/**
 * POST /api/track/share-article
 *
 * 記事共有ボタンが押されたときに呼ぶトラッキング API (13.4 / 13.1)。
 * fire-and-forget、認証不要、レート制限あり。
 */

import { after, type NextRequest } from "next/server"
import { auth } from "@/lib/auth"
import { trackEvent } from "@/lib/track"
import {
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
} from "@/lib/rate-limit"
import { getSessionIdIfExists } from "@/lib/session-id"

export const dynamic = "force-dynamic"

export async function POST(request: NextRequest) {
  const rl = checkRateLimit({
    key: `share:${getClientIp(request)}`,
    limit: 60,
    windowMs: 60 * 1000,
  })
  if (!rl.allowed) return rateLimitResponse(rl)

  let body: { articleId?: string; channel?: string } = {}
  try {
    // JSON の null や配列が来ても body.articleId の参照で落ちないようにする
    const parsed: unknown = await request.json()
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      body = parsed as { articleId?: string; channel?: string }
    }
  } catch {
    // ignore
  }

  const session = await auth().catch(() => null)
  const userId = session?.user?.id ?? null
  const sessionId = await getSessionIdIfExists().catch(() => null)

  // 認証不要の API なので、payload (jsonb) には形の決まった短い値だけを入れる。
  // 以前は任意の JSON (巨大な文字列・入れ子のオブジェクト) をそのまま保存していた。
  const articleId =
    typeof body.articleId === "string" && body.articleId.length <= 100
      ? body.articleId
      : null
  const channel =
    typeof body.channel === "string" && /^[a-z0-9_-]{1,30}$/i.test(body.channel)
      ? body.channel
      : "unknown"

  // レスポンス後に関数が凍結されても記録が落ちないよう after() で走らせる
  after(() =>
    trackEvent({
      name: "share_article",
      userId,
      sessionId,
      payload: { articleId, channel },
    })
  )

  return Response.json({ ok: true })
}
