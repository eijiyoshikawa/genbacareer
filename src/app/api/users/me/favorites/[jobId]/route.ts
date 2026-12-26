/**
 * POST   /api/users/me/favorites/[jobId] — お気に入り追加
 * DELETE                                  — 削除
 *
 * 求職者専用。重複追加は 200 を返す（idempotent）。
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
  const { jobId } = await params

  // 存在チェック（無いものを保存させない）
  const job = await prisma.job
    .findUnique({ where: { id: jobId }, select: { id: true } })
    .catch(() => null)
  if (!job) {
    return Response.json({ error: "求人が見つかりません" }, { status: 404 })
  }

  try {
    await prisma.jobFavorite.create({
      data: { userId: session.user.id, jobId },
    })
    after(() =>
      trackEvent({
        name: "favorite_add",
        userId: session.user.id,
        payload: { jobId },
      })
    )
  } catch (e) {
    // 重複（既にお気に入り）の場合はそのまま 200
    const msg = e instanceof Error ? e.message : String(e)
    if (!msg.includes("Unique constraint") && !msg.includes("unique")) {
      return Response.json({ error: "保存に失敗しました" }, { status: 500 })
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
  await prisma.jobFavorite
    .deleteMany({
      where: { userId: session.user.id, jobId },
    })
    .catch(() => ({ count: 0 }))
  after(() =>
    trackEvent({
      name: "favorite_remove",
      userId: session.user.id,
      payload: { jobId },
    })
  )
  return Response.json({ ok: true })
}
