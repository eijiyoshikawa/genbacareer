/**
 * POST /api/jobs/[id]/view
 *
 * クライアントから fire-and-forget で叩く JobView 記録 API。
 * SSR/ISR キャッシュを汚さないため、ページ本体は静的レンダリングのまま
 * 閲覧記録だけクライアント beacon で送る設計。
 *
 * - Bot UA / preview モードは skip
 * - 同一 sessionId + jobId は 5 分以内なら重複抑制（recordJobView 側）
 */

import { auth } from "@/lib/auth"
import { isSeekerSession } from "@/lib/seeker-session"
import { prisma, isDbUnderPressure } from "@/lib/db"
import { getSessionIdIfExists } from "@/lib/session-id"
import { recordJobView, extractUtmFromUrl } from "@/lib/tracking"
import { trackEvent } from "@/lib/track"
import { awardJobViewPoints, awardDailyLoginBonus } from "@/lib/points"
import {
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
} from "@/lib/rate-limit"
import { after, type NextRequest } from "next/server"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // 異常高速閲覧の検出: 1 分 120 リクエスト / IP
  // ボット的なスクレイパーがビーコンを叩いて閲覧数を水増しするのも防ぐ
  const rl = checkRateLimit({
    key: `job-view:${getClientIp(request)}`,
    limit: 120,
    windowMs: 60 * 1000,
  })
  if (!rl.allowed) return rateLimitResponse(rl)

  const { id } = await params
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
    return Response.json({ ok: false }, { status: 400 })
  }

  // body から referrer / utm / dwell を取得（クライアントが知っている情報）
  // dwell=true は「10 秒以上滞在した後の 2 回目のシグナル」を表し、閲覧ポイント付与の条件。
  let body: { referrer?: string; pageUrl?: string; dwell?: boolean } = {}
  try {
    const parsedBody: unknown = await request.json()
    // JSON の null / 配列 / 文字列が来ると body.referrer の参照で 500 になっていた
    if (parsedBody && typeof parsedBody === "object" && !Array.isArray(parsedBody)) {
      body = parsedBody as typeof body
    }
  } catch {
    // body 無しでも記録は試みる
  }

  const session = await auth().catch(() => null)
  // 企業担当者・運営の閲覧は数えない。以前は company_users の id / "admin" を
  // job_views.user_id (users への外部キー) に入れようとして記録が毎回失敗し、
  // ポイント付与も存在しない users を相手に空振りしていた。
  if (session?.user && !isSeekerSession(session)) {
    return Response.json({ ok: true })
  }
  const userId = isSeekerSession(session) ? session.user.id : null
  const sessionId = await getSessionIdIfExists().catch(() => null)

  const ua = request.headers.get("user-agent") ?? null
  const fwd = request.headers.get("x-forwarded-for")
  const ipAddress = fwd ? fwd.split(",")[0].trim() : null
  // 認証不要の API。文字列以外 ({"pageUrl": 1} など) が来ると extractUtmFromUrl / slice で 500 になっていた
  const referer =
    (typeof body.referrer === "string" ? body.referrer : null) ??
    request.headers.get("referer") ??
    null
  const utm = typeof body.pageUrl === "string" && body.pageUrl
    ? extractUtmFromUrl(body.pageUrl)
    : { source: null, medium: null, campaign: null }

  const recorded = await recordJobView({
    jobId: id,
    sessionId,
    userId,
    ipAddress,
    userAgent: ua,
    referer,
    utm,
  }).catch(() => false)

  // 閲覧数 (人気順・ランキングの元) の加算。以前は求人詳細の描画のたびに SSR から
  // UPDATE していたため、クローラーの巡回でも増え、接続枯渇中も 1 表示ごとに
  // 接続待ちを 1 本積み増していた。人の閲覧として記録できたときだけ加算する
  // (dwell は同じ閲覧の 2 回目の合図なので数えない)。
  // 生 SQL なのは prisma.job.update だと @updatedAt まで動いてしまうため。
  if (recorded && body.dwell !== true && !isDbUnderPressure()) {
    await prisma.$executeRaw`UPDATE jobs SET view_count = view_count + 1 WHERE id = ${id}::uuid AND status = 'active'`.catch(
      () => {}
    )
  }

  // ポイント制度（ログインユーザーのみ・付与失敗は握りつぶす）:
  //  - ログインボーナス（1 日 1 回）はその日の最初のアクセスで付与
  //  - 閲覧ポイントは 10 秒以上滞在した dwell シグナル時のみ付与（同一求人は 1 日 1 回・上限あり）
  if (userId) {
    // レスポンス返却後に確実に走らせる (void のままだと Vercel では関数が凍結され、
    // 付与が落ちる / トランザクションが開いたまま残ることがある)
    const dwell = body.dwell === true
    after(async () => {
      await awardDailyLoginBonus(userId).catch(() => {})
      if (!dwell) return
      // 実在する公開中の求人だけを対象にする (適当な UUID を並べて叩くだけで
      // 閲覧ポイントを稼げないように)
      const job = await prisma.job
        .findUnique({ where: { id }, select: { status: true } })
        .catch(() => null)
      if (job?.status !== "active") return
      await awardJobViewPoints(userId, id).catch(() => {})
    })
  }

  // 13.4 独自イベントトラッキング (AnalyticsEvent への記録)
  after(() =>
    trackEvent({
      name: "view_job",
      userId,
      sessionId,
      payload: {
        jobId: id,
        utmSource: utm.source,
        utmMedium: utm.medium,
        utmCampaign: utm.campaign,
      },
    })
  )

  return Response.json({ ok: true })
}
