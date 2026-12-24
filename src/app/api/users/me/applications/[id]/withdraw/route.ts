/**
 * POST /api/users/me/applications/[id]/withdraw
 *
 * 求職者による応募の取り消し。条件:
 *   - 自分の応募であること
 *   - createdAt から 24 時間以内
 *   - 現在の status が "applied" or "reviewing" であること
 *     (interview / offered / hired / rejected 以降は取り消し不可)
 *
 * 取り消し時:
 *   - Application.status = "withdrawn"
 *   - statusHistory に追記
 *   - 企業側通知（既存の通知レイヤがあれば連動。なくても DB のみで OK）
 */

import { after } from "next/server"
import { auth } from "@/lib/auth"
import { isSeekerSession } from "@/lib/seeker-session"
import { prisma } from "@/lib/db"
import { syncApplicationToCalendar } from "@/lib/application-calendar-sync"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

const WITHDRAW_WINDOW_MS = 24 * 60 * 60 * 1000
const WITHDRAWABLE_STATUSES = ["applied", "reviewing"] as const

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth().catch(() => null)
  if (!isSeekerSession(session)) {
    return Response.json({ error: "ログインが必要です" }, { status: 401 })
  }
  const userId = session.user.id

  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return Response.json({ error: "Invalid id" }, { status: 400 })
  }

  const app = await prisma.application
    .findUnique({
      where: { id },
      select: {
        userId: true,
        status: true,
        createdAt: true,
        statusHistory: true,
        googleCalendarEventId: true,
      },
    })
    .catch(() => null)

  if (!app || app.userId !== userId) {
    return Response.json(
      { error: "応募が見つかりません" },
      { status: 404 }
    )
  }

  if (!WITHDRAWABLE_STATUSES.includes(app.status as (typeof WITHDRAWABLE_STATUSES)[number])) {
    return Response.json(
      {
        error: "選考が進行している応募は取り消しできません。お手数ですが企業にご連絡ください。",
      },
      { status: 409 }
    )
  }

  if (Date.now() - app.createdAt.getTime() > WITHDRAW_WINDOW_MS) {
    return Response.json(
      {
        error: "応募から 24 時間を超えたため、本サイトから取り消しできません。お手数ですが企業にご連絡ください。",
      },
      { status: 409 }
    )
  }

  const history = Array.isArray(app.statusHistory) ? app.statusHistory : []
  // 読み取り後に企業側がステータスを進めていた場合に上書きしないよう、
  // 読み取った時点のステータスを条件にした原子的な更新にする。
  const updated = await prisma.application.updateMany({
    where: { id, userId, status: app.status },
    data: {
      status: "withdrawn",
      statusHistory: [
        ...history,
        {
          from: app.status,
          to: "withdrawn",
          at: new Date().toISOString(),
          by: "seeker",
        },
      ],
    },
  })

  if (updated.count === 0) {
    return Response.json(
      {
        error: "選考状況が更新されたため取り消しできませんでした。画面を再読み込みしてご確認ください。",
      },
      { status: 409 }
    )
  }

  // 企業が面接予定をカレンダーに入れていたら取り消す (辞退後も招待が残らないように)
  if (app.googleCalendarEventId) {
    after(() =>
      syncApplicationToCalendar(id).catch((e) => {
        console.warn(`[calendar-sync] failed: ${e instanceof Error ? e.message : e}`)
      })
    )
  }

  return Response.json({ ok: true })
}
