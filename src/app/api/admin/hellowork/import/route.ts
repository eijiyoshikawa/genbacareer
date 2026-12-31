/**
 * ハローワーク求人インポート Admin API
 *
 * POST /api/admin/hellowork/import
 *
 * 厚生労働省「ハローワーク求人・求職情報提供サービス」の公式 API から求人を取得し、
 * データベースにインポートするバッチ処理を起動するエンドポイント。
 *
 * 認証: 次のどちらかで通る。
 *   - 環境変数 ADMIN_API_KEY による API キー認証 (Bearer)。スクリプト・定期実行向け
 *   - 管理者 (role=admin) としてログインしているセッション。管理画面 /admin/crawler の
 *     「手動実行」向け。ブラウザに ADMIN_API_KEY を渡さないための経路で、別サイトからの
 *     送信を防ぐため Origin が自サイトと違う POST は拒否する。
 * HelloWork API 認証情報は HELLOWORK_API_USER / HELLOWORK_API_PASS から読み込む。
 *
 * リクエストボディ:
 * ```json
 * {
 *   "dryRun": false,         // 任意: ドライランモード (デフォルト false)
 *   "closeOrphans": true,    // 任意: 今回バッチに含まれない HW 求人を closed にする
 *   "maxJobs": 1000          // 任意: 取得する求人の上限件数
 * }
 * ```
 *
 * 公式 API は職種・賃金等での絞り込みに対応していないため、全件取得して
 * 自前 DB に保存する設計。
 *
 * @module admin-hellowork-import
 */

import { type NextRequest } from "next/server"
import { auth } from "@/lib/auth"
import { fetchAllJobs } from "@/lib/crawler/hellowork"
import { importHelloworkJobs } from "@/lib/crawler/import-batch"

// 1,000 件の取り込みに約 2 分かかる。既定の 300 秒では「1,000 件」でも余裕が少ない
export const maxDuration = 600

// ========================================
// 認証
// ========================================

function hasValidApiKey(request: NextRequest): boolean {
  const authHeader = request.headers.get("authorization")
  if (!authHeader) return false
  const apiKey = process.env.ADMIN_API_KEY
  if (!apiKey) {
    console.error("[admin/hellowork/import] ADMIN_API_KEY が未設定です")
    return false
  }
  const [scheme, token] = authHeader.split(" ")
  if (scheme?.toLowerCase() !== "bearer") return false
  return token === apiKey
}

/** Origin が無い (同一オリジンの古いブラウザ等) か、自サイトと同じなら true */
function isSameOriginRequest(request: NextRequest): boolean {
  const origin = request.headers.get("origin")
  if (!origin) return request.headers.get("sec-fetch-site") !== "cross-site"
  try {
    return new URL(origin).host === new URL(request.url).host
  } catch {
    return false
  }
}

type AuthResult = { ok: true } | { ok: false; status: 401 | 403; error: string }

const API_KEY_ERROR =
  "認証に失敗しました。有効な API キーを Authorization ヘッダーに設定してください。"

async function authenticateAdmin(request: NextRequest): Promise<AuthResult> {
  if (hasValidApiKey(request)) return { ok: true }

  const session = await auth()
  if (!session?.user) return { ok: false, status: 401, error: API_KEY_ERROR }
  const role = (session.user as { role?: string }).role
  if (role !== "admin") {
    return { ok: false, status: 403, error: "権限がありません" }
  }
  if (!isSameOriginRequest(request)) {
    return { ok: false, status: 403, error: "権限がありません (別サイトからの送信)" }
  }
  return { ok: true }
}

// ========================================
// リクエストバリデーション
// ========================================

interface ImportRequestBody {
  dryRun?: boolean
  closeOrphans?: boolean
  maxJobs?: number
}

function validateRequestBody(
  body: unknown
): { valid: true; data: ImportRequestBody } | { valid: false; message: string } {
  if (body !== null && body !== undefined && typeof body !== "object") {
    return { valid: false, message: "リクエストボディが不正です" }
  }
  const b = (body as Record<string, unknown> | null) ?? {}

  if (b.maxJobs !== undefined) {
    if (typeof b.maxJobs !== "number" || b.maxJobs < 1 || b.maxJobs > 100000) {
      return {
        valid: false,
        message: "maxJobs は 1〜100000 の範囲で指定してください",
      }
    }
  }

  return {
    valid: true,
    data: {
      dryRun: typeof b.dryRun === "boolean" ? b.dryRun : false,
      // closeOrphans=true は「今回バッチに含まれない HW 求人を全部 closed にする」破壊的操作。
      // ローテーション取り込みでは絶対に false にすべきで、UI 側からも明示的に true を送ってきた
      // 場合のみ実行されるよう、デフォルトを false に変更（旧デフォルト true は事故の元）。
      closeOrphans:
        typeof b.closeOrphans === "boolean" ? b.closeOrphans : false,
      maxJobs: typeof b.maxJobs === "number" ? b.maxJobs : undefined,
    },
  }
}

// ========================================
// API ハンドラー
// ========================================

export async function POST(request: NextRequest) {
  const authResult = await authenticateAdmin(request)
  if (!authResult.ok) {
    return Response.json(
      { success: false, error: authResult.error },
      { status: authResult.status }
    )
  }

  let body: unknown = null
  const contentLength = request.headers.get("content-length")
  if (contentLength && parseInt(contentLength, 10) > 0) {
    try {
      body = await request.json()
    } catch {
      return Response.json(
        { success: false, error: "不正な JSON フォーマットです" },
        { status: 400 }
      )
    }
  }

  const validation = validateRequestBody(body)
  if (!validation.valid) {
    return Response.json(
      { success: false, error: validation.message },
      { status: 400 }
    )
  }

  const { dryRun, closeOrphans, maxJobs } = validation.data

  // closeOrphans は「今回取得できなかった HW 求人をすべて掲載終了にする」。件数を
  // 絞った取得と組み合わせると、取得しなかっただけの求人まで閉じてしまうので拒否する。
  if (closeOrphans && maxJobs !== undefined) {
    return Response.json(
      {
        success: false,
        error:
          "closeOrphans は全件取得のときだけ指定できます (maxJobs と同時には使えません)",
      },
      { status: 400 }
    )
  }

  try {
    console.info(
      `[admin/hellowork/import] バッチ開始: dryRun=${dryRun}, maxJobs=${maxJobs ?? "unlimited"}`
    )

    const crawlResult = await fetchAllJobs(undefined, { maxJobs })

    console.info(
      `[admin/hellowork/import] API 取得完了: ${crawlResult.jobs.length} 件`
    )

    // 「全件」でも 1 データ ID あたりのページ数には上限がある。打ち切られた結果で
    // closeOrphans を実行すると、取得しなかっただけの掲載中の求人まで閉じてしまう。
    if (closeOrphans && crawlResult.truncated) {
      return Response.json(
        {
          success: false,
          error:
            "取得が上限で打ち切られたか、途中で API がデータを返さなくなり、全件を取得できていないため、closeOrphans は実行しませんでした。closeOrphans を OFF にしてやり直してください (DB は変更していません)",
        },
        { status: 400 }
      )
    }

    const stats = await importHelloworkJobs(crawlResult.jobs, {
      dryRun,
      closeOrphans,
    })

    return Response.json({
      success: true,
      stats: {
        created: stats.created,
        updated: stats.updated,
        closed: stats.closed,
        skipped: stats.skipped,
        errors: stats.errors,
        totalProcessed: stats.totalProcessed,
        durationMs: stats.durationMs,
        startedAt: stats.startedAt.toISOString(),
        finishedAt: stats.finishedAt.toISOString(),
      },
      crawl: {
        totalFound: crawlResult.totalCount,
      },
      dryRun: dryRun ?? false,
    })
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "不明なエラーが発生しました"
    console.error(`[admin/hellowork/import] バッチエラー: ${message}`)
    return Response.json({ success: false, error: message }, { status: 500 })
  }
}
