/**
 * 公開求人一覧の表示順を組み立てる共通ヘルパー。
 *
 * すべての公開 API・ページで `Job.displayPriority` を主キーとし、
 * その後に各ソートモード固有のキーを並べる。これにより
 *   Tier 0 (紹介求人 = LET の人材紹介が扱う求人) →
 *   Tier 1 (direct) → Tier 2 (月給完全) → Tier 3 (月給不完全) →
 *   Tier 4 (時給/日給) → Tier 5 (その他)
 * の順序を全画面で統一する。
 *
 * 適用箇所:
 *   - /jobs               (page.tsx の buildOrderBy)
 *   - /api/jobs           (公開検索 API)
 *   - /jobs/feed          (スワイプ求人)
 *   - /api/jobs/feed      (フィード API)
 *   - /api/jobs/suggest   (おすすめ API)
 *   - / (top page)         (ホームのセクション表示)
 *   - /salary, /employment-type, /journal などの一覧
 *
 * 適用外（意図的に displayPriority を入れない）:
 *   - admin / company ダッシュボードの自社求人一覧（編集都合の時系列）
 *   - 重複排除 / 分析用クエリ（内部処理）
 */

import type { Prisma } from "@prisma/client"

export type PublicJobSort =
  | "recommended"
  | "newest"
  | "salary_high"
  | "salary_low"
  | "popular"

const DISPLAY_PRIORITY_ASC = { displayPriority: "asc" as const }

export function buildPublicJobOrderBy(
  sort: PublicJobSort,
  options: { includeCompanyTier?: boolean } = {}
): Prisma.JobOrderByWithRelationInput[] {
  const { includeCompanyTier = false } = options

  const tail: Prisma.JobOrderByWithRelationInput[] = (() => {
    switch (sort) {
      case "salary_high":
        return [
          { salaryMin: { sort: "desc", nulls: "last" } },
          { publishedAt: "desc" },
        ]
      case "salary_low":
        return [{ salaryMin: "asc" }, { publishedAt: "desc" }]
      case "popular":
        return [{ viewCount: "desc" }, { publishedAt: "desc" }]
      case "newest":
        return [{ publishedAt: "desc" }]
      case "recommended":
      default:
        if (includeCompanyTier) {
          // /jobs ページの recommended のみ、企業プランによるローテーションを噛ませる。
          // /api 系の単純呼び出しでは省略して軽量化。
          return [
            { company: { planTier: "desc" } },
            { company: { rotationKey: "asc" } },
            { rankScore: "desc" },
            { publishedAt: "desc" },
          ]
        }
        return [{ rankScore: "desc" }, { publishedAt: "desc" }]
    }
  })()

  // 同じ並び替えキーの求人 (ハローワーク一括取込で publishedAt 等が揃う) が多いと、
  // Postgres はページごとに違う順で返し得るため、ページ送りで同じ求人が重複したり
  // 一度も出ない求人が出たりする。一意な id を最後に足して順序を固定する。
  return [DISPLAY_PRIORITY_ASC, ...tail, { id: "asc" }]
}
