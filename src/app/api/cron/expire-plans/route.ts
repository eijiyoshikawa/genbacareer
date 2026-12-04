/**
 * 月額 / SNS プラン満了後の planTier 降格 cron (C2 補完)。
 *
 * 毎日 15:10 UTC (= 00:10 JST) に Vercel Cron Jobs から呼び出す。
 * planPaidUntil は最終日の 23:59:59 JST で保存されるため、日付が変わった直後に降格する
 * (以前は 14:00 JST 実行で、満了後も半日ほど上位表示が続いていた)。
 * Authorization ヘッダーで CRON_SECRET を検証。
 *
 * 対象:
 *   planType ∈ (monthly_12, monthly_24, sns_client) AND
 *   planPaidUntil < now AND
 *   planTier > 0  ← 既に降格済みは対象外 (idempotent)
 *
 * 動作:
 *   planTier = 0 にセット。
 *   planType / planPaidUntil は監査のためそのまま残す。
 *   /jobs 等の orderBy は planTier desc を使うため、降格後は最下位に。
 *
 * 期限なしプラン (success_fee / campaign_free) は対象外。
 */

import { prisma } from "@/lib/db"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization")
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }

  const now = new Date()

  const result = await prisma.company.updateMany({
    where: {
      planType: { in: ["monthly_12", "monthly_24", "sns_client"] },
      planPaidUntil: { lt: now },
      planTier: { gt: 0 },
    },
    data: {
      planTier: 0,
    },
  })

  console.log(`[cron/expire-plans] downgraded=${result.count}`)

  return Response.json({
    ok: true,
    downgraded: result.count,
    timestamp: now.toISOString(),
  })
}
