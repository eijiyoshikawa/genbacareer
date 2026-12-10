/**
 * GET /api/exec-summary — 経営ダッシュボード (slack_let・finance.let-inc.net) 向けの集計 (読み取り専用)。
 * 毎朝 07:00 JST にダッシュボード側から 1 回呼ばれる。
 *
 * - 認証: ヘッダー x-exec-summary-key を環境変数 EXEC_SUMMARY_KEY と比較 (未設定なら 503、不一致なら 401)
 * - クエリ: asOf=YYYY-MM-DD (省略時は今日 JST)、fyStart=YYYY-MM (省略時は asOf を含む年度。期首月は FISCAL_YEAR_START_MONTH、既定 10)
 * - 件数だけを返す。応募者の個人情報・紹介先の企業名は返さない
 * - middleware の bot 判定・レート制限・正規ホストへの転送はこのパスに掛けない (src/middleware.ts)
 * 中身は src/lib/exec-summary.ts。
 */

import { timingSafeEqual } from "node:crypto"
import { prisma } from "@/lib/db"
import { loadExecSummary, resolvePeriod } from "@/lib/exec-summary"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "cache-control": "no-store" }

function keyMatches(given: string | null): boolean {
  // 環境変数に貼り付けたときの末尾の改行・空白で永久に一致しなくなるのを防ぐ
  const expected = process.env.EXEC_SUMMARY_KEY?.trim()
  if (!expected || !given) return false
  const a = Buffer.from(given.trim())
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export async function GET(request: Request): Promise<Response> {
  if (!process.env.EXEC_SUMMARY_KEY) {
    return Response.json({ ok: false, error: "EXEC_SUMMARY_KEY が未設定です" }, { status: 503, headers: NO_STORE })
  }
  if (!keyMatches(request.headers.get("x-exec-summary-key"))) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401, headers: NO_STORE })
  }
  const period = resolvePeriod(new URL(request.url).searchParams)
  try {
    const summary = await loadExecSummary(prisma, period)
    return Response.json(summary, { headers: NO_STORE })
  } catch (e) {
    console.error("[exec-summary]", e instanceof Error ? e.message : e)
    return Response.json({ ok: false, error: "集計に失敗しました" }, { status: 500, headers: NO_STORE })
  }
}
