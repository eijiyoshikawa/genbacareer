/**
 * 既存求人の建設業再審査 Cron エンドポイント
 *
 * GET /api/cron/rescreen-jobs
 *
 * 認証: Bearer CRON_SECRET
 * Vercel Cron Jobs から日次で実行される想定。
 *
 * active なハローワーク求人全件を現行の inferCategory にかけ直し、
 * 建設業に該当しなくなった求人（運送・警備・倉庫 等）を closed にして
 * 掲載から外す。カテゴリが変わった求人は category を更新する。
 *
 * クエリパラメータ（任意）:
 *   batchSize : 1 クエリで取得する件数（100〜2000, default 1000）
 *   budgetMs  : 処理時間の上限ミリ秒（default 540000。超えたら途中で打ち切り、
 *               次回実行時に続きから相当の再スキャンを行う）
 */

import { prisma } from "@/lib/db"
import { revalidateAfterJobChange } from "@/lib/revalidate-public"
import { rescreenActiveJobs } from "@/lib/crawler/rescreen"

export const maxDuration = 600
export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization")
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }

  const url = new URL(request.url)
  const batchSize = parseIntOrUndefined(url.searchParams.get("batchSize"))
  const budgetMs = parseIntOrUndefined(url.searchParams.get("budgetMs"))

  try {
    const stats = await rescreenActiveJobs(prisma, { batchSize, budgetMs })
    console.info(
      `[cron/rescreen-jobs] scanned=${stats.scanned} closed=${stats.closed} recategorized=${stats.recategorized} finished=${stats.finished} (${stats.durationMs}ms)`
    )
    // ホーム (ISR 24h) に、建設外として掲載終了した求人が残らないようにする
    if (stats.closed > 0 || stats.recategorized > 0) revalidateAfterJobChange()
    return Response.json({
      success: true,
      ...stats,
      timestamp: new Date().toISOString(),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error"
    console.error(`[cron/rescreen-jobs] failed: ${message}`)
    return Response.json({ success: false, error: message }, { status: 500 })
  }
}

function parseIntOrUndefined(raw: string | null): number | undefined {
  if (!raw) return undefined
  const n = parseInt(raw, 10)
  return Number.isNaN(n) ? undefined : n
}
