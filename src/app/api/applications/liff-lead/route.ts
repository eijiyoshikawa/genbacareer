/**
 * POST /api/applications/liff-lead
 *
 * LIFF（LINE 内 webview）から送られてくる lead 送信。
 * 通常の /api/applications/line-lead との差分:
 *  - lineUserId / lineDisplayName を LIFF SDK 経由で取得済の値を信頼
 *  - LIFF accessToken を verify して、なりすましを防止
 *  - status を即 "line_added" にする（LINE 友だち追加が前提のため）
 *  - 続いて LINE 公式アカウントから「ご応募ありがとうございます」push を送る
 */

import { after, type NextRequest } from "next/server"
import { z } from "zod"
import { leadValidationMessage, normalizeLeadPhone } from "@/lib/lead-input"
import { prisma } from "@/lib/db"
import { isConstructionCategory } from "@/lib/categories"
import { isLineConfigured, buildLineMessage } from "@/lib/line"
import { isMessagingConfigured, pushMessage } from "@/lib/line-messaging"
import { checkRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit"
import { notifyNewLead } from "@/lib/lead-notifications"
import { letJobIdOf } from "@/lib/let-agency"
import { findRelatedJobs } from "@/lib/job-matching"
import { getSessionIdIfExists } from "@/lib/session-id"
import { extractUtmFromUrl } from "@/lib/tracking"
import { verifyLiffAccessToken, isLiffServerConfigured } from "@/lib/liff"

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
  lineUserId: z.string().min(1).max(50),
  lineDisplayName: z.string().max(100).optional(),
  accessToken: z.string().min(1),
  pageUrl: z.string().url().optional(),
})

export async function POST(request: NextRequest) {
  const ip = getClientIp(request)
  const rl = checkRateLimit({
    key: `liff-lead:${ip}`,
    limit: 8,
    windowMs: 10 * 60 * 1000,
  })
  if (!rl.allowed) return rateLimitResponse(rl)

  let parsed: z.infer<typeof bodySchema>
  try {
    const body = await request.json().catch(() => ({}))
    parsed = bodySchema.parse(body)
  } catch (err) {
    // error はフォームにそのまま表示される (内部コードではなく日本語で返す)
    const issues = err instanceof z.ZodError ? err.issues : []
    return Response.json(
      { error: leadValidationMessage(issues), code: "invalid_body", issues },
      { status: 400 }
    )
  }

  // LIFF access token の verify（なりすまし防止）。
  // verify API 自体はトークンの持ち主を返さないため、確認済み userId
  // (v2/profile 由来) が取れた場合はそれを信頼し、クライアント送信の
  // lineUserId が別人になりすましていないか照合する。
  // チャネル ID が未設定でも検証は必ず行う (以前は未設定だと検証自体を飛ばしており、
  // 任意の lineUserId を名乗って lead を作り、他人の LINE へ応募完了メッセージを
  // 送らせることができた)。v2/profile で持ち主を確定できるので、client_id 照合が
  // できない場合でも なりすましは防げる。
  let verifiedLineUserId: string | null = null
  {
    if (!isLiffServerConfigured()) {
      console.warn("[liff-lead] LIFF チャネル ID が未設定のため client_id 照合を省略します")
    }
    const v = await verifyLiffAccessToken(parsed.accessToken)
    if (!v.ok) {
      return Response.json(
        {
          error: "LINE の認証に失敗しました。画面を開き直してもう一度お試しください。",
          code: "invalid_liff_token",
          reason: v.reason,
        },
        { status: 401 }
      )
    }
    if (v.userId && v.userId !== parsed.lineUserId) {
      return Response.json(
        {
          error: "LINE の認証に失敗しました。画面を開き直してもう一度お試しください。",
          code: "line_user_id_mismatch",
        },
        { status: 401 }
      )
    }
    verifiedLineUserId = v.userId ?? null
  }
  const lineUserId = verifiedLineUserId ?? parsed.lineUserId

  // 対象求人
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

  const sessionId = await getSessionIdIfExists().catch(() => null)
  const referer = request.headers.get("referer")
  const utm = extractUtmFromUrl(parsed.pageUrl ?? referer ?? "")

  // lead 保存（lineUserId / lineDisplayName を直接バインド、status=line_added）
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
        lineUserId,
        lineDisplayName: parsed.lineDisplayName ?? null,
        status: "line_added",
      },
      select: { id: true },
    })
    leadId = lead.id

    // 通知。レスポンス返却後に確実に走らせる (void のままだと Vercel では関数が
    // 凍結され、新規応募の通知や受付確認が届かないことがある)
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

    // 受付確認 Push（LINE Messaging API 設定済みの場合）
    if (isMessagingConfigured()) {
      const ack = [
        `${parsed.name} さん、ご応募ありがとうございます🎉`,
        "",
        "▼ 応募内容",
        buildLineMessage({
          jobId: job.id,
          title: job.title,
          prefecture: job.prefecture,
          city: job.city,
          helloworkId: job.helloworkId,
        }),
        "",
        "担当より 1 営業日以内にこちらの LINE トークでご連絡いたします。",
      ].join("\n")
      after(async () => {
        await pushMessage(lineUserId, [{ type: "text", text: ack }]).catch(() => {})
      })
    }
  } catch (e) {
    console.error(
      `[liff-lead] DB insert failed: ${e instanceof Error ? e.message : e}`
    )
  }

  // lead を保存できなかった場合は成功扱いにしない。LIFF フォームには
  // LINE トークへ続く導線が無く、「受け付けました」と表示すると応募が
  // 記録されないまま失われる。フォームは入力を保持したまま再送できる。
  if (!leadId) {
    return Response.json(
      { error: "送信に失敗しました。時間をおいてもう一度お試しください。" },
      { status: 503 }
    )
  }

  // おすすめ求人を 3 件
  const recommendedJobs = await findRelatedJobs(job.id, 3).catch(() => [])

  return Response.json({
    success: true,
    leadId,
    configured: isLineConfigured(),
    recommendedJobs,
  })
}
