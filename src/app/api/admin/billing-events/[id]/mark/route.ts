/**
 * Admin: BillingEvent のステータスを手動更新する。
 *
 * POST /api/admin/billing-events/[id]/mark
 *   Body:
 *     { action: "mark_invoiced", mfBillingId?: string, invoiceUrl?: string }
 *     { action: "mark_paid" }
 *     { action: "mark_failed", reason?: string }
 *
 * 用途: MoneyForward 自動連携は未導入のため、admin が手動で
 *   - 請求書発行 (pending → invoiced) + MF 側 ID を保存
 *   - 入金確認 (invoiced → paid)
 *   - 失敗マーク (* → failed)
 * を打ち込んで運用する。
 */

import { z } from "zod"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { logAudit } from "@/lib/audit-log"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

type SessionUser = { id?: string; role?: string }

async function requireAdmin() {
  const session = await auth()
  if (!session?.user) return null
  const u = session.user as SessionUser
  if (u.role !== "admin") return null
  return { userId: u.id ?? null, email: session.user.email ?? null }
}

const MARK_LABELS = {
  mark_invoiced: "請求書発行済みにした",
  mark_paid: "入金済みにした",
  mark_failed: "失敗にした",
} as const

/** 請求の状態を手で変えた記録を残す (お金に関わる操作のため)。 */
async function logBillingMark(
  me: { userId: string | null; email: string | null },
  billingEventId: string,
  action: keyof typeof MARK_LABELS,
  previousStatus: string,
  newStatus: string
): Promise<void> {
  await logAudit({
    actorType: "admin",
    actorId: me.userId,
    actorEmail: me.email,
    resourceType: "billing_event",
    resourceId: billingEventId,
    action,
    summary: `請求を${MARK_LABELS[action]} (${previousStatus} → ${newStatus})`,
    diff: { previousStatus, newStatus },
  })
}

const patchSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("mark_invoiced"),
    mfBillingId: z.string().max(100).optional(),
    invoiceUrl: z.string().url().max(500).optional(),
  }),
  z.object({
    action: z.literal("mark_paid"),
  }),
  z.object({
    action: z.literal("mark_failed"),
  }),
])

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const me = await requireAdmin()
  if (!me) {
    return Response.json({ error: "管理者権限が必要です" }, { status: 401 })
  }

  const { id } = await params

  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return Response.json({ error: "JSON が不正です" }, { status: 400 })
  }

  const parsed = patchSchema.safeParse(raw)
  if (!parsed.success) {
    return Response.json({ error: "入力エラー" }, { status: 400 })
  }

  const row = await prisma.billingEvent.findUnique({
    where: { id },
    select: { id: true, status: true },
  })
  if (!row) {
    return Response.json({ error: "対象が見つかりません" }, { status: 404 })
  }

  switch (parsed.data.action) {
    case "mark_invoiced": {
      if (row.status !== "pending") {
        return Response.json(
          { error: `現在のステータス (${row.status}) からは請求書発行マークできません` },
          { status: 409 },
        )
      }
      await prisma.billingEvent.update({
        where: { id },
        data: {
          status: "invoiced",
          mfBillingId: parsed.data.mfBillingId ?? null,
          invoiceUrl: parsed.data.invoiceUrl ?? null,
        },
      })
      await logBillingMark(me, id, "mark_invoiced", row.status, "invoiced")
      return Response.json({ ok: true })
    }
    case "mark_paid": {
      if (row.status !== "invoiced") {
        return Response.json(
          { error: `現在のステータス (${row.status}) からは入金確認マークできません` },
          { status: 409 },
        )
      }
      await prisma.billingEvent.update({
        where: { id },
        data: { status: "paid" },
      })
      await logBillingMark(me, id, "mark_paid", row.status, "paid")
      return Response.json({ ok: true })
    }
    case "mark_failed": {
      // 入金済み (paid) を誤操作で「失敗」にすると戻す手段が無く、請求待ちリストや
      // 日次サマリーからも消える。未入金の状態からのみ受け付け、同時操作にも
      // 備えて条件付き更新にする。
      if (row.status !== "pending" && row.status !== "invoiced") {
        return Response.json(
          { error: `現在のステータス (${row.status}) からは失敗マークできません` },
          { status: 409 },
        )
      }
      const result = await prisma.billingEvent.updateMany({
        where: { id, status: { in: ["pending", "invoiced"] } },
        data: { status: "failed" },
      })
      if (result.count === 0) {
        return Response.json(
          { error: "他の操作でステータスが変更されました。再読み込みしてください" },
          { status: 409 },
        )
      }
      await logBillingMark(me, id, "mark_failed", row.status, "failed")
      return Response.json({ ok: true })
    }
  }
}
