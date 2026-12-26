/**
 * POST /api/applications/line-lead
 *
 * 「LINE で応募」ミニフォーム送信先。氏名 / 電話 / メール の最低限情報を
 * `line_leads` テーブルに保存し、続けて LINE 公式アカウントへ遷移するための
 * URL を返却する。
 *
 * 旧 /api/jobs/[id]/apply-click の上位互換。
 */

import { after, type NextRequest } from "next/server"
import { z } from "zod"
import { leadValidationMessage, normalizeLeadPhone } from "@/lib/lead-input"
import { prisma } from "@/lib/db"
import { isConstructionCategory } from "@/lib/categories"
import { buildLineApplyUrl, isLineConfigured } from "@/lib/line"
import { checkRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit"
import { notifyNewLead } from "@/lib/lead-notifications"
import { letJobIdOf } from "@/lib/let-agency"
import { findRelatedJobs } from "@/lib/job-matching"
import { getSessionIdIfExists } from "@/lib/session-id"
import { extractUtmFromUrl } from "@/lib/tracking"
import { trackEvent } from "@/lib/track"

export const dynamic = "force-dynamic"

const bodySchema = z.object({
  jobId: z.string().uuid(),
  name: z
    .string()
    .trim()
    .min(1, "氏名を入力してください")
    .max(100, "氏名は 100 文字以内で入力してください"),
  // 携帯/固定どちらも許容。-/() スペース許容。全角数字・全角ハイフンは半角に揃える
  phone: z
    .string()
    .transform(normalizeLeadPhone)
    .pipe(
      z
        .string()
        .min(8, "電話番号は 8 桁以上で入力してください")
        .max(30, "電話番号が長すぎます")
        .regex(/^[0-9+\-()\s]+$/u, "電話番号は数字と記号のみで入力してください")
    ),
  email: z
    .email("メールアドレスの形式が正しくありません")
    .max(255, "メールアドレスが長すぎます"),
  experienceYears: z
    .number("経験年数は数字で入力してください")
    .int("経験年数は整数で入力してください")
    .min(0, "経験年数は 0 以上で入力してください")
    .max(60, "経験年数は 60 以下で入力してください")
    .nullable()
    .optional(),
  notes: z
    .string()
    .max(2000, "備考は 2000 文字以内で入力してください")
    .nullable()
    .optional(),
  // クライアントから渡された参照元 URL（GA4 と DB の流入分析を揃えるため）
  pageUrl: z.string().url().optional(),
})

export async function POST(request: NextRequest) {
  const ip = getClientIp(request)

  // 同一 IP からの過剰送信防止: 5 件 / 10 分
  const rl = checkRateLimit({
    key: `line-lead:${ip}`,
    limit: 5,
    windowMs: 10 * 60 * 1000,
  })
  if (!rl.allowed) return rateLimitResponse(rl)

  let parsed: z.infer<typeof bodySchema>
  try {
    const body = await request.json().catch(() => ({}))
    parsed = bodySchema.parse(body)
  } catch (err) {
    // error はフォームにそのまま表示される。以前は "invalid_body" という内部コードを
    // 返しており、応募者は何を直せばよいか分からなかった。
    const issues = err instanceof z.ZodError ? err.issues : []
    return Response.json(
      { error: leadValidationMessage(issues), code: "invalid_body", issues },
      { status: 400 }
    )
  }

  // 対象求人取得（LINE メッセージの pre-fill に必要）
  const job = await prisma.job.findUnique({
    where: { id: parsed.jobId },
    select: {
      id: true,
      title: true,
      category: true,
      prefecture: true,
      city: true,
      helloworkId: true,
      status: true,
      // 紹介求人への応募かどうかの判定 (通知に人事システムの求人へのリンクを付ける)
      companyId: true,
      rawData: true,
      expiresAt: true,
    },
  })
  // 掲載期限切れは expire-jobs cron (1 日 1 回) が閉じるまで status=active のまま残る。
  // 求人詳細では応募ボタンを隠しているが、開いたままのフォームや LINE で共有された
  // LIFF リンクからは締切後も応募が通っていたので、ここでも期限と建設カテゴリを確認する。
  if (
    !job ||
    job.status !== "active" ||
    (job.expiresAt && job.expiresAt <= new Date()) ||
    !isConstructionCategory(job.category)
  ) {
    return Response.json(
      { error: "この求人は現在応募を受け付けていません。", code: "job_not_found" },
      { status: 404 }
    )
  }

  // 流入トラッキング: SID Cookie + UTM パラメータ + Referer を保存
  const sessionId = await getSessionIdIfExists().catch(() => null)
  const referer = request.headers.get("referer")
  const utm = extractUtmFromUrl(parsed.pageUrl ?? referer ?? "")

  // リード保存。失敗しても致命的ではないが、原則必須なので await する。
  let leadId: string | null = null
  try {
    const lead = await prisma.lineLead.create({
      data: {
        jobId: job.id,
        name: parsed.name,
        phone: parsed.phone,
        email: parsed.email,
        experienceYears: parsed.experienceYears ?? null,
        notes: parsed.notes ?? null,
        ipAddress: ip,
        userAgent: request.headers.get("user-agent")?.slice(0, 500) ?? null,
        sessionId,
        utmSource: utm.source,
        utmMedium: utm.medium,
        utmCampaign: utm.campaign,
        referer: referer?.slice(0, 500) ?? null,
      },
      select: { id: true },
    })
    leadId = lead.id

    // 新規 lead 通知（Slack / メール）。失敗してもユーザー体験は阻害しない。
    // after(): void のままだと Vercel では応答後に関数が凍結され通知が落ちることがある
    const newLeadPayload = {
      leadId: lead.id,
      name: parsed.name,
      phone: parsed.phone,
      email: parsed.email,
      experienceYears: parsed.experienceYears ?? null,
      notes: parsed.notes ?? null,
      job: {
        id: job.id,
        title: job.title,
        prefecture: job.prefecture,
        city: job.city,
        letJobId: letJobIdOf(job),
      },
    }
    after(async () => {
      await notifyNewLead(newLeadPayload).catch(() => {})
    })
  } catch (e) {
    console.error(
      `[line-lead] DB insert failed: ${e instanceof Error ? e.message : e}`
    )
  }

  // lead を保存できなかった場合は成功扱いにしない。LINE に送る定型文には
  // 氏名・電話・メールが入らないため、「ご入力ありがとうございます」と出して
  // LINE へ進めると連絡先が失われ、運営への通知も飛ばない。
  // フォームは入力を保持したまま再送できる (liff-lead と同じ扱い)。
  if (!leadId) {
    return Response.json(
      { error: "送信に失敗しました。時間をおいてもう一度お試しください。" },
      { status: 503 }
    )
  }

  const lineUrl = buildLineApplyUrl({
    jobId: job.id,
    title: job.title,
    prefecture: job.prefecture,
    city: job.city,
    helloworkId: job.helloworkId,
  })

  // 「あなたへのおすすめ求人」を 3 件抽出。エラーは無視（フォーム完了体験を阻害しない）。
  const recommendedJobs = await findRelatedJobs(job.id, 3).catch(() => [])

  // 13.4 独自イベントトラッキング
  after(() =>
    trackEvent({
      name: "apply_submit",
      sessionId,
      payload: {
        jobId: job.id,
        leadId,
        category: job.category,
        prefecture: job.prefecture,
        utmSource: utm.source,
      },
    })
  )

  return Response.json({
    success: true,
    leadId,
    lineUrl,
    configured: isLineConfigured(),
    recommendedJobs,
  })
}
