/**
 * POST /api/company/applications/bulk
 *
 * 自社 (companyId 一致) の応募者を一括でステータス変更する。
 * Body: { ids: string[], status: string }
 *
 * セキュリティ: 自社が紐づく Application のみ更新対象。他社の ID が紛れても
 * where: companyId フィルタで自動除外される。
 *
 * 単体 PUT と同じ遷移ルール (VALID_STATUS_TRANSITIONS) を適用し、許可されない
 * 遷移 (終端ステータスからの巻き戻し等) はスキップする。statusHistory / hiredAt を
 * 記録し、hired への変更時は単体 PUT と同様に採用請求を自動発行する。
 * 以前は updateMany で status を直接書き換えていたため、一括「採用」で
 * 請求が発行されない / 遷移ルールを迂回できる不具合があった。
 * 応答: { ok: true, updated: number, skipped: number }
 */

import { prisma } from "@/lib/db"
import { auth } from "@/lib/auth"
import { z } from "zod"
import {
  canTransitionStatus,
  type StatusHistoryEntry,
} from "@/lib/application-status"
import { notifyApplicationStatusChange } from "@/lib/notifications"

const ALLOWED_STATUSES = [
  "applied",
  "reviewing",
  "interview",
  "offered",
  "hired",
  "rejected",
] as const

const schema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(200),
  status: z.enum(ALLOWED_STATUSES),
})

export async function POST(request: Request) {
  const session = await auth()
  if (!session?.user) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }
  const companyId = (session.user as { companyId?: string }).companyId
  if (!companyId) {
    return Response.json({ error: "Forbidden" }, { status: 403 })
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
      { error: "Bad Request", issues: parsed.error.issues },
      { status: 400 }
    )
  }
  const { ids, status } = parsed.data

  const userId = (session.user as { id?: string }).id ?? "unknown"

  const targets = await prisma.application.findMany({
    where: { id: { in: ids }, companyId },
    select: {
      id: true,
      userId: true,
      status: true,
      statusHistory: true,
      hiredAt: true,
      job: { select: { title: true } },
    },
  })

  let updated = 0
  let skipped = ids.length - targets.length
  const now = new Date()

  for (const app of targets) {
    if (!canTransitionStatus(app.status, status)) {
      skipped++
      continue
    }
    const history = Array.isArray(app.statusHistory)
      ? (app.statusHistory as unknown as StatusHistoryEntry[])
      : []
    const entry: StatusHistoryEntry = {
      from: app.status,
      to: status,
      at: now.toISOString(),
      by: userId,
      note: "一括変更",
    }
    // 楽観ロック: 読み取り後に別操作でステータスが変わっていたら更新しない
    const res = await prisma.application.updateMany({
      where: { id: app.id, companyId, status: app.status },
      data: {
        status,
        statusHistory: [...history, entry],
        ...(status === "hired" && !app.hiredAt ? { hiredAt: now } : {}),
      },
    })
    if (res.count === 0) {
      skipped++
      continue
    }
    updated++

    if (status === "hired") {
      try {
        const existingBilling = await prisma.billingEvent.findFirst({
          where: { applicationId: app.id, eventType: "hired" },
        })
        if (!existingBilling) {
          const { createHiringInvoice } = await import("@/lib/billing")
          await createHiringInvoice(app.id)
        }
      } catch (error) {
        console.error(
          `[billing] Failed to create invoice for application ${app.id}:`,
          error
        )
      }
    }

    notifyApplicationStatusChange({
      userId: app.userId,
      applicationId: app.id,
      newStatus: status,
      jobTitle: app.job.title,
    }).catch((e) => {
      console.warn(
        `[notification] failed: ${e instanceof Error ? e.message : e}`
      )
    })
  }

  return Response.json({ ok: true, updated, skipped })
}
