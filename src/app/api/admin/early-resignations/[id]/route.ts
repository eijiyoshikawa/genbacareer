/**
 * Admin: 戻入申請の承認 / 却下。
 *
 * PATCH /api/admin/early-resignations/[id]
 *   Body:
 *     { action: "approve", adminNote?: string }
 *     { action: "reject",  adminNote: string }   // 却下は理由必須
 *     { action: "mark_invoiced", mfCreditNoteId?: string }
 *
 * 副作用:
 *   - approve: status='approved', approvedBy/approvedAt 記録
 *   - reject:  status='rejected', rejectedBy/rejectedAt 記録
 *   - mark_invoiced: status='invoiced', mfCreditNoteId/invoicedAt 記録
 *     (実 MoneyForward 連携は別途。今は admin 手動マーク運用)
 */

import { z } from "zod"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { toActorUuid } from "@/lib/actor-id"
import { logAudit } from "@/lib/audit-log"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

type SessionUser = { id?: string; role?: string }

async function requireAdmin() {
  const session = await auth()
  if (!session?.user) return null
  const u = session.user as SessionUser
  if (u.role !== "admin") return null
  return {
    userId: toActorUuid(u.id),
    actorId: u.id ?? null,
    email: session.user.email ?? null,
  }
}

/** 返金 (戻入) に関わる操作の記録を残す。 */
async function logResignationAction(
  me: { actorId: string | null; email: string | null },
  resignationId: string,
  action: "approve" | "reject" | "mark_invoiced",
  previousStatus: string,
  newStatus: string,
  adminNote?: string | null
): Promise<void> {
  await logAudit({
    actorType: "admin",
    actorId: me.actorId,
    actorEmail: me.email,
    resourceType: "early_resignation",
    resourceId: resignationId,
    action,
    summary: `戻入申請を ${previousStatus} → ${newStatus} に変更`,
    diff: { previousStatus, newStatus, ...(adminNote ? { adminNote } : {}) },
  })
}

/** 承認と却下がほぼ同時に押されたとき、後の操作で前の結果 (返金の可否) を上書きしない。 */
function conflict(): Response {
  return Response.json(
    { error: "他の操作でステータスが変更されました。再読み込みしてください" },
    { status: 409 },
  )
}

const patchSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("approve"),
    adminNote: z.string().max(2000).optional(),
  }),
  z.object({
    action: z.literal("reject"),
    adminNote: z.string().min(1).max(2000),
  }),
  z.object({
    action: z.literal("mark_invoiced"),
    mfCreditNoteId: z.string().max(100).optional(),
  }),
])

export async function PATCH(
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

  const row = await prisma.earlyResignation.findUnique({
    where: { id },
    select: { id: true, status: true },
  })
  if (!row) {
    return Response.json({ error: "申請が見つかりません" }, { status: 404 })
  }

  const now = new Date()

  switch (parsed.data.action) {
    case "approve": {
      if (row.status !== "reported") {
        return Response.json(
          { error: `現在のステータス (${row.status}) からは承認できません` },
          { status: 409 },
        )
      }
      const updated = await prisma.earlyResignation.updateMany({
        where: { id, status: "reported" },
        data: {
          status: "approved",
          adminNote: parsed.data.adminNote ?? null,
          approvedBy: me.userId,
          approvedAt: now,
        },
      })
      if (updated.count === 0) return conflict()
      await logResignationAction(me, id, "approve", row.status, "approved", parsed.data.adminNote)
      return Response.json({ ok: true })
    }
    case "reject": {
      if (row.status !== "reported") {
        return Response.json(
          { error: `現在のステータス (${row.status}) からは却下できません` },
          { status: 409 },
        )
      }
      const updated = await prisma.earlyResignation.updateMany({
        where: { id, status: "reported" },
        data: {
          status: "rejected",
          adminNote: parsed.data.adminNote,
          rejectedBy: me.userId,
          rejectedAt: now,
        },
      })
      if (updated.count === 0) return conflict()
      await logResignationAction(me, id, "reject", row.status, "rejected", parsed.data.adminNote)
      return Response.json({ ok: true })
    }
    case "mark_invoiced": {
      if (row.status !== "approved") {
        return Response.json(
          { error: "承認済の申請のみ請求書発行マークできます" },
          { status: 409 },
        )
      }
      const updated = await prisma.earlyResignation.updateMany({
        where: { id, status: "approved" },
        data: {
          status: "invoiced",
          mfCreditNoteId: parsed.data.mfCreditNoteId ?? null,
          invoicedAt: now,
        },
      })
      if (updated.count === 0) return conflict()
      await logResignationAction(me, id, "mark_invoiced", row.status, "invoiced")
      return Response.json({ ok: true })
    }
  }
}
