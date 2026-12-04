/**
 * PATCH /api/admin/users/[id] — User の status を変更（admin 専用）
 *
 * 対応 status: active | suspended | deleted
 * - suspended 化時は suspendedAt + suspendedReason を記録
 * - active 戻しは suspended 系を null クリア
 * - deleted は実質的に soft delete（個人情報匿名化は退会フロー側で実施済の想定）
 */

import { auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { Prisma } from "@prisma/client"
import { z } from "zod"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

const schema = z.object({
  status: z.enum(["active", "suspended"]),
  reason: z.string().max(500).optional(),
})

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth().catch(() => null)
  const role = (session?.user as { role?: string } | undefined)?.role
  if (!session?.user?.id || role !== "admin") {
    return Response.json({ error: "管理者権限が必要です" }, { status: 403 })
  }

  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return Response.json({ error: "Invalid id" }, { status: 400 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "リクエスト形式が不正です" }, { status: 400 })
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    return Response.json({ error: "入力内容に誤りがあります" }, { status: 400 })
  }

  const updates =
    parsed.data.status === "suspended"
      ? {
          status: "suspended" as const,
          suspendedAt: new Date(),
          suspendedReason: parsed.data.reason ?? null,
        }
      : {
          status: "active" as const,
          suspendedAt: null,
          suspendedReason: null,
        }

  try {
    await prisma.user.update({ where: { id }, data: updates })
  } catch (e) {
    console.error("[admin/users/PATCH] failed:", e)
    const notFound =
      e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2025"
    return Response.json(
      { error: notFound ? "ユーザーが見つかりません" : "ユーザーの更新に失敗しました" },
      { status: notFound ? 404 : 500 }
    )
  }

  // 監査ログ
  await prisma.auditLog
    .create({
      data: {
        actorType: "admin",
        actorId: session.user.id,
        actorEmail: session.user.email ?? null,
        action: parsed.data.status === "suspended" ? "user.suspend" : "user.unsuspend",
        resourceType: "user",
        resourceId: id,
        summary:
          parsed.data.status === "suspended"
            ? // summary は VarChar(500)。理由が長いと insert が失敗し監査記録が残らなかった
              `User suspended${parsed.data.reason ? `: ${parsed.data.reason}` : ""}`.slice(0, 500)
            : "User unsuspended",
        diff: parsed.data.reason ? { reason: parsed.data.reason } : undefined,
      },
    })
    .catch(() => null)

  return Response.json({ ok: true })
}
