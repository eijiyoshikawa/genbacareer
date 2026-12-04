/**
 * POST /api/admin/hub-login — LET 経営ハブからの管理者ログイン引き継ぎ。
 *
 * ハブ (hub.let-inc.net/sso/genbacareer) が、ログイン済みで権限のあるメンバーに
 * 60 秒有効・1 回限りの署名つきチケットを発行し、ブラウザの POST でここへ渡す。
 * チケットを URL に載せないのは、アクセスログ・履歴・Referer に残さないため。
 *
 * 検証そのものは Auth.js の "admin-hub" プロバイダ (src/lib/auth.ts →
 * src/lib/hub-sso-login.ts) が行い、通れば通常の管理者セッションを発行する。
 * /api/admin/* なので ADMIN_IP_ALLOWLIST (middleware) もそのまま効く。
 */

import { NextResponse } from "next/server"
import { AuthError } from "next-auth"
import { signIn } from "@/lib/auth"
import { isFromHub, isHubSsoEnabled } from "@/lib/hub-sso"

export const dynamic = "force-dynamic"

/** ログイン画面に渡してよい理由 (これ以外は HUB_INVALID に丸める) */
const KNOWN_CODES = new Set([
  "HUB_INVALID",
  "HUB_EXPIRED",
  "HUB_UNAVAILABLE",
  "RATE_LIMITED",
])

function redirectTo(request: Request, path: string): NextResponse {
  const response = NextResponse.redirect(new URL(path, request.url), 303)
  response.headers.set("Cache-Control", "no-store")
  return response
}

function backToLogin(request: Request, code: string): NextResponse {
  const safeCode = KNOWN_CODES.has(code) ? code : "HUB_INVALID"
  return redirectTo(request, `/admin/login?error=${safeCode}`)
}

async function readTicket(request: Request): Promise<string | null> {
  try {
    const ticket = (await request.formData()).get("ticket")
    return typeof ticket === "string" && ticket ? ticket : null
  } catch {
    return null
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!isHubSsoEnabled()) return backToLogin(request, "HUB_UNAVAILABLE")
  // ハブ以外のサイトに置いたフォームからの送信は受け付けない
  if (!isFromHub(request.headers.get("origin"))) {
    return backToLogin(request, "HUB_INVALID")
  }
  const ticket = await readTicket(request)
  if (!ticket) return backToLogin(request, "HUB_INVALID")

  try {
    await signIn("admin-hub", { ticket, redirect: false, redirectTo: "/admin" })
  } catch (error) {
    if (error instanceof AuthError) {
      const code = (error as { code?: unknown }).code
      return backToLogin(request, typeof code === "string" ? code : "HUB_INVALID")
    }
    console.error(
      `[hub-sso] ログイン処理に失敗: ${error instanceof Error ? error.message : error}`
    )
    return backToLogin(request, "HUB_UNAVAILABLE")
  }
  return redirectTo(request, "/admin")
}

/** 直接開かれた場合 (ブックマーク等) はログイン画面へ */
export function GET(request: Request): NextResponse {
  return redirectTo(request, "/admin/login")
}
