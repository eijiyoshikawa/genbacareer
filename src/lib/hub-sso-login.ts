/**
 * ハブ発行チケットでの管理者ログイン (検証 → 使用済みの記録 → 管理者ユーザーを返す)。
 *
 * 使用済みの記録はログインの監査ログを兼ねる。AuditLog の主キー (uuid) をチケットの
 * 通し番号 (jti) から決め打ちで作り、同じチケットの 2 回目は一意制約違反 (P2002) で
 * 必ず失敗させる。「探してから入れる」だと同時に 2 回届いたとき両方が通るため、
 * INSERT 1 回で判定する。列の追加は不要 (本番 DB への反映作業なし)。
 */

import { createHash } from "node:crypto"
import { prisma } from "./db"
import { verifyHubTicket, type HubTicket, type HubTicketError } from "./hub-sso"

export type ClaimResult = "claimed" | "replayed" | "unavailable"

export type ClaimContext = {
  ipAddress?: string | null
  userAgent?: string | null
}

/** jti から決まる監査ログの主キー (UUID 形式) */
export function hubTicketLogId(jti: string): string {
  const hex = createHash("sha256").update(`hub-login:${jti}`).digest("hex")
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-")
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "P2002"
  )
}

/**
 * チケットを使用済みにする。
 * - "claimed": 初回 (この 1 回だけログインを通す)
 * - "replayed": すでに使われたチケット
 * - "unavailable": DB に記録できなかった (安全側に倒してログインさせない)
 */
export async function claimHubTicket(
  ticket: HubTicket,
  context: ClaimContext = {}
): Promise<ClaimResult> {
  try {
    await prisma.auditLog.create({
      data: {
        id: hubTicketLogId(ticket.jti),
        actorType: "admin",
        actorId: "admin",
        actorEmail: ticket.email,
        resourceType: "admin_session",
        resourceId: ticket.jti,
        action: "hub_login",
        summary: `LET 経営ハブからログイン: ${ticket.name}`.slice(0, 500),
        diff: { hubRole: ticket.role },
        ipAddress: context.ipAddress?.slice(0, 45) ?? null,
        userAgent: context.userAgent?.slice(0, 500) ?? null,
      },
    })
    return "claimed"
  } catch (error) {
    if (isUniqueViolation(error)) return "replayed"
    console.error(
      `[hub-sso] 使用済みの記録に失敗: ${error instanceof Error ? error.message : error}`
    )
    return "unavailable"
  }
}

/** ログイン画面に出し分ける失敗理由 (チケットの中身や内部の事情は外に出さない) */
export type HubLoginErrorCode = "HUB_INVALID" | "HUB_EXPIRED" | "HUB_UNAVAILABLE"

export type HubAdminUser = {
  id: "admin"
  email: string
  name: string
  role: "admin"
  /** ハブ経由のセッションだけ有効期間を短くするための印 (jwt コールバックで見る) */
  viaHub: true
}

export type HubLoginResult =
  | { ok: true; user: HubAdminUser }
  | { ok: false; code: HubLoginErrorCode }

const TICKET_ERROR_CODE: Record<HubTicketError, HubLoginErrorCode> = {
  disabled: "HUB_UNAVAILABLE",
  malformed: "HUB_INVALID",
  bad_signature: "HUB_INVALID",
  wrong_audience: "HUB_INVALID",
  invalid_claims: "HUB_INVALID",
  expired: "HUB_EXPIRED",
}

/**
 * ハブのチケットで管理者としてログインさせてよいかを判定する。
 * 通すのは「署名・宛先・期限が正しく、まだ一度も使われていない」チケットだけ。
 */
export async function loginWithHubTicket(
  rawTicket: unknown,
  context: ClaimContext = {}
): Promise<HubLoginResult> {
  const verified = verifyHubTicket(rawTicket)
  if (!verified.ok) {
    console.warn(`[hub-sso] チケットを拒否: ${verified.error}`)
    return { ok: false, code: TICKET_ERROR_CODE[verified.error] }
  }
  const claim = await claimHubTicket(verified.ticket, context)
  if (claim === "replayed") {
    console.warn("[hub-sso] 使用済みのチケットを拒否")
    return { ok: false, code: "HUB_EXPIRED" }
  }
  if (claim === "unavailable") return { ok: false, code: "HUB_UNAVAILABLE" }
  const { email, name } = verified.ticket
  return {
    ok: true,
    user: { id: "admin", email, name, role: "admin", viaHub: true },
  }
}
