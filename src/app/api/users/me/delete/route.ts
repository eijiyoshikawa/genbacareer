/**
 * DELETE /api/users/me/delete
 *
 * 退会フロー（個人情報保護法 / GDPR の削除権対応）。
 * 物理削除ではなく soft delete + 個人情報の匿名化を行う:
 *   - User.status = "deleted"
 *   - User.email = "deleted+<uuid>@deleted.local"
 *   - User.name / phone / prefecture / city / birthDate / resumeUrl を null 化
 *   - SavedSearch / JobFavorite / CompanyFollow / Notification を物理削除
 *   - Application は残す（企業側の業務記録のため）が、user.name は匿名表示
 *   - Resume は本人 PII を含むため deletion
 *
 * クライアントは確認画面で「退会する」を押下した場合のみここを叩く。
 */

import { auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import {
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
} from "@/lib/rate-limit"
import { z } from "zod"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

const schema = z.object({
  confirmText: z.literal("退会する"),
  reason: z.string().max(500).optional(),
})

export async function POST(request: Request) {
  // 同一 IP から 1 時間に 5 回まで（誤クリック濫用防止）
  const rl = checkRateLimit({
    key: `delete-account:${getClientIp(request)}`,
    limit: 5,
    windowMs: 60 * 60 * 1000,
  })
  if (!rl.allowed) return rateLimitResponse(rl)

  const session = await auth().catch(() => null)
  if (!session?.user?.id) {
    return Response.json({ error: "ログインが必要です" }, { status: 401 })
  }
  const userId = session.user.id

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "リクエスト形式が不正です" }, { status: 400 })
  }
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    return Response.json(
      { error: "確認文字列が一致しません。「退会する」と入力してください。" },
      { status: 400 }
    )
  }

  // ストレージ上の実ファイルはトランザクション後に削除するためパスを控えておく
  const uploadedFiles = await prisma.uploadedFile.findMany({
    where: { userId },
    select: { fileUrl: true },
  })

  try {
    await prisma.$transaction(async (tx) => {
      // PII を匿名化
      // name は "退会済みユーザー" としておくと、企業側 UI に残る Application
      // 履歴で「名前未設定 (= 未入力)」と「退会済み (= 退会)」を区別できる。
      await tx.user.update({
        where: { id: userId },
        data: {
          status: "deleted",
          deletedAt: new Date(),
          email: `deleted+${userId}@deleted.local`,
          name: "退会済みユーザー",
          phone: null,
          prefecture: null,
          city: null,
          birthDate: null,
          resumeUrl: null,
          profilePublic: false,
          passwordHash: null,
          verificationToken: null,
          resetToken: null,
          // 失効しているが念のため期限切れに
          verificationTokenExpiry: null,
          resetTokenExpiry: null,
        },
      })

      // 退会後に通知が来ても困るので関連レコードを削除。
      // 対話型トランザクション内なので逐次実行し、個別に .catch() で握りつぶさない
      // (Postgres では 1 文でも失敗するとトランザクション全体が abort され、
      //  以降の文も失敗し COMMIT が ROLLBACK 扱いになる = 匿名化が黙って取り消される)。
      await tx.savedSearch.deleteMany({ where: { userId } })
      await tx.jobFavorite.deleteMany({ where: { userId } })
      await tx.notification.deleteMany({ where: { userId } })
      // メッセージテンプレートはユーザー固有の PII を含むため削除
      await tx.applicationMessageTemplate.deleteMany({ where: { userId } })
      await tx.companyFollow.deleteMany({ where: { userId } })
      await tx.resume.deleteMany({ where: { userId } })
      // アップロード済みの履歴書 / 職務経歴書ファイルのメタデータも削除
      await tx.uploadedFile.deleteMany({ where: { userId } })
    })
  } catch (e) {
    console.error("[delete-account] failed:", e)
    return Response.json(
      { error: "退会処理に失敗しました。時間を置いて再度お試しください。" },
      { status: 500 }
    )
  }

  // 履歴書 / 職務経歴書の実ファイルを削除 (best-effort。失敗しても退会自体は完了扱い)
  if (uploadedFiles.length > 0) {
    try {
      const { deleteFile } = await import("@/lib/storage")
      for (const f of uploadedFiles) {
        const path = storagePathFromUrl(f.fileUrl)
        if (path) await deleteFile(path)
      }
    } catch (e) {
      console.error("[delete-account] failed to delete stored files:", e)
    }
  }

  // NextAuth セッション Cookie をクリア（クライアント側 signOut で確実に）
  return Response.json({ ok: true })
}

/** Supabase Storage の public URL から bucket 内パスを取り出す */
function storagePathFromUrl(url: string): string | null {
  const marker = "/storage/v1/object/public/documents/"
  const i = url.indexOf(marker)
  if (i === -1) return null
  return decodeURIComponent(url.slice(i + marker.length))
}
