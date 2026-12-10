/**
 * POST /api/company/applications/bulk
 *
 * 自社 (companyId 一致) の応募者を一括でステータス変更する。
 * Body: { ids: string[], status: string }
 * 応答: { ok: true, updated: number, skipped: number }
 *
 * セキュリティ: 自社が紐づく Application のみ更新対象。他社の ID が紛れても
 * findMany の where: companyId フィルタで自動除外される。
 *
 * 単体更新 (/api/company/applications/[id]) と同じ状態遷移ルール・採用時の
 * 自動請求 (createHiringInvoice) を適用する。不正な遷移 (例: applied → hired
 * の一発変更) はスキップし、他の対象だけ更新する。
 */

import { after } from "next/server"
import { prisma } from "@/lib/db"
import { ensureSchema } from "@/lib/ensure-schema"
import type { Prisma } from "@prisma/client"
import { auth } from "@/lib/auth"
import { getSuspendedCompanyError } from "@/lib/company-auth"
import { z } from "zod"
import { sendApplicationStatusEmail } from "@/lib/application-notifications"
import { notifyApplicationStatusChange } from "@/lib/notifications"
import { parsePrefs } from "@/lib/notification-prefs"
import { VALID_STATUS_TRANSITIONS, buildOfferSalarySnapshotData } from "@/lib/application-status"
import { syncApplicationToCalendar } from "@/lib/application-calendar-sync"

const ALLOWED_STATUSES = [
  "applied",
  "reviewing",
  "interview",
  "offered",
  "hired",
  "rejected",
] as const

type StatusHistoryEntry = {
  from: string
  to: string
  at: string
  by: string
}

const schema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(200),
  status: z.enum(ALLOWED_STATUSES),
})

export const maxDuration = 60

export async function POST(request: Request) {
  const session = await auth()
  if (!session?.user) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }
  const companyId = (session.user as { companyId?: string }).companyId
  if (!companyId) {
    return Response.json({ error: "Forbidden" }, { status: 403 })
  }
  const suspended = await getSuspendedCompanyError(companyId)
  if (suspended) {
    return Response.json({ error: suspended }, { status: 403 })
  }
  const actorId = (session.user as { id?: string }).id ?? "unknown"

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
  const { ids, status: newStatus } = parsed.data

  // offer_salary_* など後付けカラムが本番 DB に無い状態で書き込むと P2022 になる。
  // 結果はプロセス内でキャッシュされるため 2 回目以降のコストはほぼ無い。
  await ensureSchema()

  const applications = await prisma.application.findMany({
    where: { id: { in: ids }, companyId },
    select: {
      id: true,
      userId: true,
      jobId: true,
      status: true,
      statusHistory: true,
      hiredAt: true,
      googleCalendarEventId: true,
      user: { select: { email: true, name: true, status: true, notificationPrefs: true } },
      job: { select: { title: true } },
      company: { select: { name: true } },
    },
  })

  let updated = 0
  let skipped = 0
  const toNotify: Array<{
    userId: string
    applicationId: string
    email: string | null
    name: string | null
    jobTitle: string
    companyName: string
  }> = []
  // 不採用にした応募のうち、カレンダーに面接予定があるもの (取り消す)
  const toUnschedule: string[] = []

  for (const application of applications) {
    const allowed = VALID_STATUS_TRANSITIONS[application.status]
    if (!allowed || !allowed.includes(newStatus)) {
      skipped++
      continue
    }

    const history = Array.isArray(application.statusHistory)
      ? (application.statusHistory as unknown as StatusHistoryEntry[])
      : []
    const entry: StatusHistoryEntry = {
      from: application.status,
      to: newStatus,
      at: new Date().toISOString(),
      by: actorId,
    }

    const offerSnapshot = await buildOfferSalarySnapshotData(newStatus, application.jobId)

    // 単体更新と同じく、読み取り時のステータスを条件に原子的に更新する
    const { count } = await prisma.application.updateMany({
      where: { id: application.id, companyId, status: application.status },
      data: {
        status: newStatus,
        statusHistory: [...history, entry] as unknown as Prisma.InputJsonValue,
        // 採用確定時に hiredAt を打刻 (C3 戻入処理の経過月数計算の基準)
        ...(newStatus === "hired" && !application.hiredAt
          ? { hiredAt: new Date() }
          : {}),
        ...(offerSnapshot ?? {}),
      },
    })
    if (count === 0) {
      skipped++
      continue
    }
    updated++
    if (newStatus === "rejected" && application.googleCalendarEventId) {
      toUnschedule.push(application.id)
    }

    // 単体更新と同じく求職者へ通知する (一括変更だけ無通知だと、不採用・選考進行が
    // 本人に伝わらない)。退会・凍結済みには送らない。
    if (application.user.status === "active") {
      toNotify.push({
        userId: application.userId,
        applicationId: application.id,
        // 通知設定で「メール」を OFF にしている人にはメールを送らない (単体更新と同じ)
        email: parsePrefs(application.user.notificationPrefs).emailEnabled
          ? application.user.email
          : null,
        name: application.user.name ?? null,
        jobTitle: application.job.title,
        companyName: application.company?.name ?? "—",
      })
    }

    // 採用確定時の自動請求 (単体更新と同じロジック)
    if (newStatus === "hired") {
      try {
        const existingBilling = await prisma.billingEvent.findFirst({
          where: { applicationId: application.id, eventType: "hired" },
        })
        if (!existingBilling) {
          const { createHiringInvoice } = await import("@/lib/billing")
          await createHiringInvoice(application.id)
        } else {
          console.info(
            `[billing] Skipped duplicate invoice for application ${application.id}`
          )
        }
      } catch (error) {
        console.error(
          `[billing] Failed to create invoice for application ${application.id}:`,
          error
        )
      }
    }
  }

  // 通知はレスポンス返却後に送る (最大 200 件のメール送信で応答を待たせない)。
  // 送信失敗は更新結果に影響させない。
  if (toNotify.length > 0) {
    after(async () => {
      const CHUNK = 10
      for (let i = 0; i < toNotify.length; i += CHUNK) {
        await Promise.allSettled(
          toNotify.slice(i, i + CHUNK).flatMap((n) => [
            notifyApplicationStatusChange({
              userId: n.userId,
              applicationId: n.applicationId,
              newStatus,
              jobTitle: n.jobTitle,
            }),
            ...(n.email
              ? [
                  sendApplicationStatusEmail({
                    to: n.email,
                    candidateName: n.name,
                    companyName: n.companyName,
                    jobTitle: n.jobTitle,
                    newStatus,
                  }),
                ]
              : []),
          ])
        )
      }
    })
  }

  // 不採用にした応募の面接予定を取り消す (単体更新と同じ。求職者に招待を残さない)
  if (toUnschedule.length > 0) {
    after(async () => {
      for (const id of toUnschedule) {
        await syncApplicationToCalendar(id).catch((e) => {
          console.warn(`[calendar-sync] failed: ${e instanceof Error ? e.message : e}`)
        })
      }
    })
  }

  return Response.json({ ok: true, updated, skipped })
}
