/**
 * 既存の active なハローワーク求人を現行の建設業判定ルール (inferCategory) で
 * 再審査するモジュール。
 *
 * 背景: 取り込みルール（BLOCKED_OCCUPATION_PATTERN / ドライバー文脈判定 等）は
 * 運用の中で随時強化されるが、強化前に取り込まれた求人は DB に active のまま
 * 残り続け、運送・警備・倉庫など建設業と無関係の求人が掲載されてしまう。
 *
 * 処理内容（hellowork 由来の求人のみ。企業が直接掲載した求人は触らない）:
 *   - 現行ルールで建設業カテゴリに該当しなくなった求人 → status を "closed" に変更
 *   - 運営の除外キーワード (/admin/blocklists) に一致する求人 → 同じく "closed"
 *   - カテゴリが変わった求人 → category を更新
 *
 * 冪等なので cron から毎日実行してよい。1 回の実行は budgetMs 内で打ち切り、
 * 次回実行時に先頭から再スキャンする（closed 済みは where で外れるため再処理されない）。
 */

import type { PrismaClient } from "@prisma/client"
import { inferCategory, matchBlocklist } from "./import-batch"

export interface RescreenStats {
  /** 今回スキャンした active 求人の件数 */
  scanned: number
  /** 非建設と判定して closed にした件数 */
  closed: number
  /** カテゴリを付け替えた件数 */
  recategorized: number
  /** 全件スキャンし終えたか（false = 時間切れで途中打ち切り） */
  finished: boolean
  /** 処理時間（ミリ秒） */
  durationMs: number
}

export async function rescreenActiveJobs(
  prisma: PrismaClient,
  options: { batchSize?: number; budgetMs?: number } = {}
): Promise<RescreenStats> {
  const batchSize = Math.min(2000, Math.max(100, options.batchSize ?? 1000))
  const budgetMs = Math.min(
    570_000,
    Math.max(5_000, options.budgetMs ?? 540_000)
  )
  const t0 = Date.now()

  let scanned = 0
  let closed = 0
  let recategorized = 0
  let finished = false
  let lastId: string | null = null

  // 運営が登録した除外キーワード（取り込み時と同じルールを掲載中の求人にも適用する）
  const blocklistRules = await prisma.blocklist
    .findMany({
      where: { enabled: true },
      select: { id: true, keyword: true, scope: true },
    })
    .catch(() => [])

  type RescreenRow = {
    id: string
    title: string
    description: string | null
    occupationCategoryName: string | null
    category: string
    company: { name: string } | null
  }

  for (;;) {
    const rows: RescreenRow[] = await prisma.job.findMany({
      where: {
        source: "hellowork",
        status: "active",
        ...(lastId ? { id: { gt: lastId } } : {}),
      },
      select: {
        id: true,
        title: true,
        description: true,
        occupationCategoryName: true,
        category: true,
        company: { select: { name: true } },
      },
      orderBy: { id: "asc" },
      take: batchSize,
    })
    if (rows.length === 0) {
      finished = true
      break
    }
    lastId = rows[rows.length - 1].id
    scanned += rows.length

    const closeIds: string[] = []
    const moveIds = new Map<string, string[]>()
    for (const row of rows) {
      const blocked = matchBlocklist(
        {
          title: row.title,
          description: row.description,
          companyName: row.company?.name ?? null,
        },
        blocklistRules
      )
      const cat = blocked
        ? null
        : inferCategory(row.title, row.description, row.occupationCategoryName)
      if (cat === null) {
        closeIds.push(row.id)
      } else if (cat !== row.category) {
        const list = moveIds.get(cat)
        if (list) list.push(row.id)
        else moveIds.set(cat, [row.id])
      }
    }

    if (closeIds.length > 0) {
      const result = await prisma.job.updateMany({
        where: { id: { in: closeIds } },
        data: { status: "closed" },
      })
      closed += result.count
    }
    for (const [category, ids] of moveIds) {
      const result = await prisma.job.updateMany({
        where: { id: { in: ids } },
        data: { category },
      })
      recategorized += result.count
    }

    if (rows.length < batchSize) {
      finished = true
      break
    }
    if (Date.now() - t0 > budgetMs) break
  }

  return {
    scanned,
    closed,
    recategorized,
    finished,
    durationMs: Date.now() - t0,
  }
}
