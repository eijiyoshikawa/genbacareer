import type { Session } from "next-auth"
import { isValidUuid } from "@/lib/uuid"

/**
 * 求職者 (users テーブルの行) としてのセッションかどうか。
 *
 * /api/users/me/* は users の id を前提にしている。企業担当者 (company_users の id)
 * や運営 (id = "admin") のセッションで呼ばれると、外部キー違反や UUID 変換の失敗で
 * 500 になっていた (求人一覧のお気に入りボタンなどはログイン中なら誰にでも出る)。
 * 求職者以外は未ログインと同じ扱いにする。
 *
 * role を持たない古いトークンは、id が UUID なら求職者として扱う
 * (/api/users/me/applications と同じ緩さ)。
 */
export function isSeekerSession(
  session: Session | null | undefined,
): session is Session & { user: { id: string } } {
  const user = session?.user as { id?: string; role?: string } | undefined
  if (!user || !isValidUuid(user.id)) return false
  return !user.role || user.role === "seeker"
}
