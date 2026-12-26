/**
 * POST   /api/users/me/interests/[jobId] - 「気になる」追加 (12.3)
 * DELETE                                    - 解除
 *
 * お気に入り (JobFavorite) より軽い意思表示。
 * 重複追加は 200 idempotent。trackEvent("interest_click") も飛ばす。
 */

import { after, type NextRequest } from "next/server"
import { auth } from "@/lib/auth"
import { isSeekerSession } from "@/lib/seeker-session"
import { prisma } from "@/lib/db"
import { trackEvent } from "@/lib/track"

export const dynamic = "force-dynamic"

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ jobId: string }> }
) {
  const session = await auth()
  if (!isSeekerSession(session)) {
    return Response.json({ error: "ログインが必要です" }, { status: 401 })
  }
  // 「気になる」は求職者だけ。企業ユーザーの id は users に無く、外部キー違反で 500 になっていた
  if ((session.user as { role?: string }).role !== "seeker") {
    return Response.json({ error: "求職者アカウントでログインしてください" }, { status: 403 })
  }
  const { jobId } = await params

  // 掲載中の求人だけ。下書き・終了済みの求人に登録すると、その求職者が企業の
  // 「気になる」一覧に出てしまっていた
  const job = await prisma.job
    .findFirst({
      where: {
        id: jobId,
        status: "active",
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: { id: true },
    })
    .catch(() => null)
  if (!job) {
    return Response.json({ error: "求人が見つかりません" }, { status: 404 })
  }

  try {
    await prisma.jobInterest.create({
      data: { userId: session.user.id, jobId },
    })
    after(() =>
      trackEvent({
        name: "interest_click",
        userId: session.user.id,
        payload: { jobId },
      })
    )
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (!msg.toLowerCase().includes("unique")) {
      return Response.json({ error: "登録に失敗しました" }, { status: 500 })
    }
  }
  return Response.json({ ok: true })
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ jobId: string }> }
) {
  const session = await auth()
  if (!isSeekerSession(session)) {
    return Response.json({ error: "ログインが必要です" }, { status: 401 })
  }
  const { jobId } = await params
  await prisma.jobInterest
    .delete({
      where: { userId_jobId: { userId: session.user.id, jobId } },
    })
    .catch(() => {})
  return Response.json({ ok: true })
}
