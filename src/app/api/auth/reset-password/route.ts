import { type NextRequest } from "next/server"
import { z } from "zod"
import { hash } from "bcryptjs"
import { prisma } from "@/lib/db"
import { hashToken } from "@/lib/tokens"
import { checkRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit"

const schema = z.object({
  token: z.string().min(1),
  password: z.string().min(8).max(100),
})

export async function POST(request: NextRequest) {
  // レート制限: 同一 IP から 15 分間に 5 回まで。
  // reset-password はトークンのブルートフォースを狙われる経路なので
  // forgot-password と同等の厳しさで絞る。
  const rl = checkRateLimit({
    key: `reset-password:${getClientIp(request)}`,
    limit: 5,
    windowMs: 15 * 60 * 1000,
  })
  if (!rl.allowed) return rateLimitResponse(rl)

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "リクエストの形式が正しくありません" }, { status: 400 })
  }

  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    return Response.json(
      { error: "入力内容に誤りがあります", details: parsed.error.issues },
      { status: 400 }
    )
  }

  const { token, password } = parsed.data

  // DB にはハッシュを保存しているので、受け取った平文トークンをハッシュ化して照合
  const user = await prisma.user.findUnique({
    where: { resetToken: hashToken(token) },
    select: { id: true, resetTokenExpiry: true },
  })

  if (!user || !user.resetTokenExpiry || user.resetTokenExpiry < new Date()) {
    return Response.json(
      { error: "リセットリンクが無効または期限切れです。再度お試しください。" },
      { status: 400 }
    )
  }

  const passwordHash = await hash(password, 12)

  // トークンがまだ残っている場合だけ更新する。照合と更新を分けていたため、
  // 同じリンクで同時に送信すると両方が通り、使い捨てのはずのトークンで
  // 2 回パスワードを設定できた。
  const updated = await prisma.user.updateMany({
    where: {
      id: user.id,
      resetToken: hashToken(token),
      resetTokenExpiry: { gt: new Date() },
    },
    data: {
      passwordHash,
      // LINE 連携も解除する。メール所有の確認前に第三者がこのメールで登録し、
      // 自分の LINE を連携していた場合、パスワードを変えても「LINE でログイン」で
      // 入り続けられた (OAuth 初回ログイン時の乗っ取り対策と同じ扱い)。
      // 本人はマイページからワンタップで再連携できる。
      lineUserId: null,
      resetToken: null,
      resetTokenExpiry: null,
    },
  })
  if (updated.count === 0) {
    return Response.json(
      { error: "リセットリンクが無効または期限切れです。再度お試しください。" },
      { status: 400 }
    )
  }

  return Response.json({ message: "パスワードが正常にリセットされました。" })
}
