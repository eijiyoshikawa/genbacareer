/**
 * POST /api/companies/[id]/reviews — 企業口コミ投稿 (12.2)
 *
 * 未ログインでも投稿可 (匿名扱い)、1 IP / 24h 1 件まで rate-limit。
 * status=pending で保存し、admin モデレーション後に approved で公開される。
 */

import { type NextRequest } from "next/server"
import { z } from "zod"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { isSeekerSession } from "@/lib/seeker-session"
import {
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
} from "@/lib/rate-limit"

export const dynamic = "force-dynamic"

const schema = z.object({
  employmentStatus: z.enum(["current", "former", "interview"]),
  rating: z.number().int().min(1).max(5),
  ratingSalary: z.number().int().min(1).max(5).optional(),
  ratingWorkLife: z.number().int().min(1).max(5).optional(),
  ratingGrowth: z.number().int().min(1).max(5).optional(),
  ratingBenefits: z.number().int().min(1).max(5).optional(),
  title: z.string().max(200).optional(),
  goodPoints: z.string().max(2000).optional(),
  badPoints: z.string().max(2000).optional(),
  advice: z.string().max(2000).optional(),
  displayName: z.string().max(50).optional(),
})

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ip = getClientIp(request)

  const { id: companyId } = await params
  if (!/^[0-9a-f-]{36}$/i.test(companyId)) {
    return Response.json({ error: "企業 ID が不正です" }, { status: 400 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 })
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    return Response.json(
      { error: "入力エラー", details: parsed.error.issues },
      { status: 400 }
    )
  }

  const company = await prisma.company
    .findUnique({ where: { id: companyId }, select: { id: true } })
    .catch(() => null)
  if (!company) {
    return Response.json({ error: "企業が見つかりません" }, { status: 404 })
  }

  const session = await auth().catch(() => null)
  // 自社の口コミを社員アカウントから投稿させない (サクラ投稿の防止)。
  // レート制限より前に判定し、断った投稿で同じ IP の 1 日 1 件の枠を使わせない
  const sessionCompanyId = (session?.user as { companyId?: string } | undefined)?.companyId
  if (sessionCompanyId && sessionCompanyId === companyId) {
    return Response.json(
      { error: "自社の口コミは投稿できません" },
      { status: 403 }
    )
  }

  // レート制限は検証後に消費する。入力エラーや 404 で 1 日 1 件の枠を
  // 使い切ると、同じ IP (キャリア NAT 等) から 24 時間投稿できなくなる。
  const rl = checkRateLimit({
    key: `review:${ip}`,
    limit: 1,
    windowMs: 24 * 60 * 60 * 1000,
  })
  if (!rl.allowed) return rateLimitResponse(rl)

  // user_id は users の id。運営 (id="admin") や企業担当者 (company_users の id。
  // UUID なので以前は素通りしていた) の id を入れると、別人の投稿として記録される
  const reviewerId = isSeekerSession(session) ? session.user.id : null

  await prisma.companyReview.create({
    data: {
      companyId,
      userId: reviewerId,
      employmentStatus: parsed.data.employmentStatus,
      rating: parsed.data.rating,
      ratingSalary: parsed.data.ratingSalary ?? null,
      ratingWorkLife: parsed.data.ratingWorkLife ?? null,
      ratingGrowth: parsed.data.ratingGrowth ?? null,
      ratingBenefits: parsed.data.ratingBenefits ?? null,
      title: parsed.data.title ?? null,
      goodPoints: parsed.data.goodPoints ?? null,
      badPoints: parsed.data.badPoints ?? null,
      advice: parsed.data.advice ?? null,
      displayName: parsed.data.displayName ?? "建設業界の方",
      reporterIp: ip,
    },
  })

  return Response.json({ ok: true, status: "pending" }, { status: 201 })
}
