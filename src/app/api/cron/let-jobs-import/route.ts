/**
 * 紹介求人の取り込み Cron エンドポイント
 *
 * GET /api/cron/let-jobs-import
 *
 * 認証: Bearer CRON_SECRET (vercel.json の crons から 1 時間に 1 回)
 *
 * 人事システム (jinji.let-inc.net) で「公開中」の建設業界の求人を取り込み、
 * 求人一覧の最上位 (displayPriority = 0) に掲載する。人事システムで公開をやめた求人は掲載を終える。
 * 環境変数 JINJI_PUBLIC_JOBS_KEY が未設定のあいだは何もしない。
 * 処理の中身は src/lib/let-jobs/import.ts。
 * 3 回続けて失敗したらメール / Slack で知らせる (src/lib/let-jobs/alert.ts)。
 */

import { prisma } from "@/lib/db"
import { importLetJobs, type LetImportStats } from "@/lib/let-jobs/import"
import { trackLetImportRun, type LetImportRun } from "@/lib/let-jobs/alert"
import { LET_AGENCY_COMPANY_ID } from "@/lib/let-agency"
import { revalidateAfterJobChange } from "@/lib/revalidate-public"

export const maxDuration = 120
export const dynamic = "force-dynamic"

/** 失敗が続いたときのお知らせ。ここで失敗しても取り込みの応答は変えない */
async function trackHealth(run: LetImportRun): Promise<void> {
  try {
    await trackLetImportRun(prisma, run)
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error"
    console.error(`[cron/let-jobs-import] 取り込みの状態を記録できませんでした: ${message}`)
  }
}

export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization")
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }

  let stats: LetImportStats
  try {
    stats = await importLetJobs(prisma)
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error"
    console.error(`[cron/let-jobs-import] failed: ${message}`)
    await trackHealth({ error })
    return Response.json({ success: false, error: message }, { status: 500 })
  }
  await trackHealth({ stats })

  try {
    if (!stats.configured) {
      console.info("[cron/let-jobs-import] JINJI_PUBLIC_JOBS_KEY が未設定のため何もしません")
      return Response.json({ success: true, configured: false })
    }
    console.info(
      `[cron/let-jobs-import] fetched=${stats.fetched} created=${stats.created} updated=${stats.updated} unchanged=${stats.unchanged} closed=${stats.closed} failed=${stats.failed} invalid=${stats.invalid} skipped=${JSON.stringify(stats.skipped)}`
    )
    if (stats.created + stats.updated + stats.closed > 0) {
      revalidateAfterJobChange({ companyId: LET_AGENCY_COMPANY_ID })
    }
    return Response.json({ success: stats.failed === 0, ...stats, timestamp: new Date().toISOString() })
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error"
    console.error(`[cron/let-jobs-import] failed: ${message}`)
    return Response.json({ success: false, error: message }, { status: 500 })
  }
}
