/**
 * HelloWork 求人取り込み Cron エンドポイント
 *
 * POST /api/cron/hellowork-import
 *
 * 認証: Bearer CRON_SECRET
 * Vercel Cron Jobs から定期実行される想定。
 *
 * 取り込み戦略:
 *   - DB の `import_progress` テーブルでローテーション状態を持ち、
 *     毎回未処理の dataId × ページを連続で取得する（P1: 全国 36 万件取り込み）
 *   - 1 ページ ≒ 1000 件 ≒ 113s なので、デフォルトは 2 ページ/回（≒226s, maxDuration=300s 内）
 *
 * クエリパラメータ（すべて任意。指定があれば DB 状態より優先）:
 *   dataId        : 取り込む dataId（例: "M100"）
 *   page          : 開始ページ番号（1〜）
 *   pages         : 連続取得するページ数（default: 2）
 *   closeOrphans  : 今回バッチに含まれない HW 求人を closed にするか（default: false。
 *                   ローテーション中は常に false にすべき。週次 fullSweep でのみ true 推奨）
 */

import {
  fetchPagesFromDataId,
  fetchKyujinByDataId,
  getToken,
  delToken,
} from "@/lib/crawler/hellowork"
import { importHelloworkJobs } from "@/lib/crawler/import-batch"
import {
  isApiReturningNothing,
  isHelloworkQuietHour,
  planNextRotation,
  recordBatchResult,
  recordRunWithoutProgress,
} from "@/lib/crawler/rotation-planner"
import { prisma } from "@/lib/db"
import { revalidateAfterJobChange } from "@/lib/revalidate-public"

// 1 ページ ≒ 113 秒。pages=5 を許容するため 600 秒に拡張（Vercel Pro の serverless 上限内）。
export const maxDuration = 600
export const dynamic = "force-dynamic"

const DEFAULT_PAGES_PER_RUN = 2

export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization")
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }

  const url = new URL(request.url)
  const dataIdParam = url.searchParams.get("dataId")
  const pageParam = url.searchParams.get("page")
  const pagesParam = url.searchParams.get("pages")
  // closeOrphans は「今回のバッチに無い HW 求人をすべて掲載終了にする」操作。
  // この cron は 1 回に最大 5 ページしか取らないので、有効にすると掲載中の HW 求人の
  // ほぼ全部が閉じる。クエリで指定されても受け付けない。
  const closeOrphans = false
  if (url.searchParams.get("closeOrphans") === "true") {
    console.warn("[cron/hellowork-import] closeOrphans=true は無視しました (部分取り込みのため)")
  }

  const pagesPerRun = clampInt(pagesParam, DEFAULT_PAGES_PER_RUN, 1, 5)

  const t0 = Date.now()

  // 手動で dataId/page を明示した場合は窓に関係なく実行する（運用者の判断を優先）
  if (!(dataIdParam && pageParam) && isHelloworkQuietHour()) {
    return Response.json({
      success: true,
      skipped: "hellowork-api-quiet-hours",
      timestamp: new Date().toISOString(),
    })
  }

  let failedDataId: string | null = null
  try {
    // ---- 1. 取り込み計画を決定 ----
    let dataId: string
    let startPage: number

    if (dataIdParam && pageParam) {
      // 明示指定: 進捗テーブルを無視して指定どおりに取り込む（手動制御）
      dataId = dataIdParam
      startPage = clampInt(pageParam, 1, 1, 100000)
    } else {
      const plan = await planNextRotation(prisma, pagesPerRun)
      dataId = plan.dataId
      startPage = plan.startPage
      // 取り込みに入る前に lastRunAt を進めておく。進捗は最後にまとめて記録するため、
      // 実行時間の上限で関数が打ち切られると lastRunAt が古いまま残り、毎時同じ
      // dataId・同じページを選び直して打ち切られ続け、全国の巡回が止まっていた。
      // (lastPage は完了時にしか進めないので、次に巡ってきたとき同じページから再開する)
      await recordRunWithoutProgress(prisma, dataId)
    }

    failedDataId = dataId

    // ---- 2. API から N ページ分取得 ----
    const credentials = {
      id: requiredEnv("HELLOWORK_API_USER"),
      pass: requiredEnv("HELLOWORK_API_PASS"),
    }
    const token = await getToken(credentials)
    let fetchResult
    let apiUnavailable = false
    try {
      fetchResult = await fetchPagesFromDataId(
        token,
        dataId,
        startPage,
        pagesPerRun
      )
      // 空ページに当たったとき、本当に末尾なのか API が一時的にデータを
      // 返していないだけなのかを確認する。後者なら末尾扱いにしない。
      if (fetchResult.exhausted) {
        apiUnavailable = await isApiReturningNothing(prisma, {
          dataId,
          lastPage: fetchResult.lastPage,
          fetchPage: (id, page) => fetchKyujinByDataId(token, id, page),
        })
      }
    } finally {
      try {
        await delToken(token)
      } catch (e) {
        console.error(
          `[cron/hellowork-import] delToken 失敗: ${
            e instanceof Error ? e.message : e
          }`
        )
      }
    }

    if (apiUnavailable && fetchResult.jobs.length === 0) {
      // exhausted を立てず lastRunAt だけ更新して次の dataId へ回す。
      // 進捗 (lastPage) は保持されるため、次の巡回で同じページから再開する。
      await recordRunWithoutProgress(prisma, dataId)
      console.warn(
        `[cron/hellowork-import] API がデータを返さないため進捗を保留: dataId=${dataId} page=${startPage}`
      )
      return Response.json({
        success: true,
        skipped: "hellowork-api-empty",
        dataId,
        startPage,
        durationMs: Date.now() - t0,
        timestamp: new Date().toISOString(),
      })
    }

    // ---- 3. DB に upsert ----
    const stats = await importHelloworkJobs(fetchResult.jobs, {
      dryRun: false,
      closeOrphans,
    })

    // ホーム (ISR 24h) に掲載終了した求人が残らないようにする
    if (stats.closed > 0) revalidateAfterJobChange()

    // ---- 4. 進捗テーブル更新（明示指定モードでも記録する） ----
    await recordBatchResult(prisma, {
      dataId,
      lastPage: Math.max(fetchResult.lastPage, startPage - 1),
      // 取得の途中で API が止まった場合は末尾ではない。次の巡回で続きから取る
      exhausted: fetchResult.exhausted && !apiUnavailable,
      fetched: fetchResult.jobs.length,
    })

    return Response.json({
      success: true,
      dataId,
      startPage,
      pagesPerRun,
      lastPage: fetchResult.lastPage,
      exhausted: fetchResult.exhausted && !apiUnavailable,
      fetched: fetchResult.jobs.length,
      created: stats.created,
      updated: stats.updated,
      closed: stats.closed,
      skipped: stats.skipped,
      excluded: stats.excluded,
      errors: stats.errors,
      durationMs: Date.now() - t0,
      timestamp: new Date().toISOString(),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error"
    console.error(`[cron/hellowork-import] failed: ${message}`)
    // 失敗しても lastRunAt だけは進める。進めないと次回も同じ dataId (最も古い
    // lastRunAt) が選ばれ続け、特定ページの不調で巡回全体が止まってしまう。
    // lastPage は変えないので、一巡後に同じページから再開する。
    if (failedDataId) {
      await recordRunWithoutProgress(prisma, failedDataId).catch(() => {})
    }
    return Response.json(
      { success: false, error: message, durationMs: Date.now() - t0 },
      { status: 500 }
    )
  }
}

function clampInt(
  raw: string | null,
  defaultVal: number,
  min: number,
  max: number
): number {
  if (!raw) return defaultVal
  const n = parseInt(raw, 10)
  if (isNaN(n)) return defaultVal
  return Math.max(min, Math.min(max, n))
}

function requiredEnv(key: string): string {
  const v = process.env[key]
  if (!v) {
    throw new Error(`環境変数 ${key} が未設定`)
  }
  return v
}
