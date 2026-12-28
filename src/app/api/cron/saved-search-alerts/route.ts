/**
 * POST /api/cron/saved-search-alerts
 *
 * 保存検索 + フォロー企業の新着求人をユーザーへ通知する日次バッチ。
 * Vercel Cron か外部スケジューラから Bearer CRON_SECRET 付きで叩く。
 *
 * Phase 1: 各 SavedSearch (alertEnabled=true) について、lastNotifiedAt 以降の
 *          新着 active 求人を上位 5 件取得し通知。
 * Phase 2: 各 CompanyFollow について、lastNotifiedAt 以降の新着 active 求人を
 *          上位 5 件取得し通知。
 */

import { prisma } from "@/lib/db"
import { createNotification } from "@/lib/notifications"
import {
  findNewMatchingJobs,
  formatSearchLabel,
  toSearchQueryString,
} from "@/lib/saved-searches"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"
export const maxDuration = 300

export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization")
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 })
  }

  const startedAt = new Date()
  const errors: string[] = []

  // ---------- Phase 1: SavedSearch ----------
  const searches = await prisma.savedSearch.findMany({
    // 退会済み(status!=active)ユーザーには通知しない
    where: { alertEnabled: true, user: { status: "active" } },
    orderBy: { lastNotifiedAt: { sort: "asc", nulls: "first" } },
    take: 500,
    // ブロック企業 / NG キーワードは /jobs・おすすめでは除外しているのに
    // アラートでは除外しておらず、現職バレ防止でブロックした企業の求人が
    // 新着通知として届いていた
    include: {
      user: { select: { blockedCompanyIds: true, blockedKeywords: true } },
    },
  })

  let searchProcessed = 0
  let searchNotified = 0

  for (const s of searches) {
    searchProcessed++
    try {
      const matches = await findNewMatchingJobs(
        {
          ...s,
          excludeKeywords: [
            ...(s.excludeKeywords ?? []),
            ...(s.user?.blockedKeywords ?? []).filter((k) => k.trim() !== ""),
          ],
          blockedCompanyIds: s.user?.blockedCompanyIds ?? [],
        },
        5,
        startedAt,
      )
      if (matches.length === 0) {
        await prisma.savedSearch.update({
          where: { id: s.id },
          data: { lastNotifiedAt: startedAt },
        })
        continue
      }

      const qs = toSearchQueryString(s)
      // こだわり条件は表記ゆれ込みのタグ群で保存されており、3 つほど選ぶと URL が
      // 通知の linkUrl 上限 (500 文字) を超える。超えると通知の作成自体が失敗し、
      // LINE 未連携・まとめ配信の利用者には新着が一切届いていなかった。
      // 収まらないときは保存した検索の一覧へ案内する。
      const link = !qs
        ? "/jobs"
        : qs.length <= 480
          ? `/jobs?${qs}`
          : "/mypage/saved-searches"

      const delivered = await createNotification({
        userId: s.userId,
        type: "system",
        title: `🆕 「${s.name}」に新着求人 ${matches.length} 件`,
        body: `条件: ${formatSearchLabel(s)}`,
        items: matches.map((m) => m.title),
        linkUrl: link,
        linkLabel: "新着求人を見る",
        refId: s.id,
      })
      // 作成できなかった (一時的な DB 障害など) ときは記録を進めず、次回に再通知する
      if (!delivered) {
        errors.push(`search:${s.id}: notification not created`)
        continue
      }

      await prisma.savedSearch.update({
        where: { id: s.id },
        data: { lastNotifiedAt: startedAt },
      })
      searchNotified++
    } catch (e) {
      errors.push(`search:${s.id}: ${e instanceof Error ? e.message : e}`)
    }
  }

  // ---------- Phase 2: CompanyFollow ----------
  const follows = await prisma.companyFollow.findMany({
    // 退会済み(status!=active)ユーザーには通知しない
    where: { user: { status: "active" } },
    orderBy: { lastNotifiedAt: { sort: "asc", nulls: "first" } },
    take: 500,
    select: {
      userId: true,
      companyId: true,
      lastNotifiedAt: true,
      createdAt: true,
      company: { select: { name: true, status: true, source: true } },
    },
  })

  let followProcessed = 0
  let followNotified = 0

  for (const f of follows) {
    followProcessed++
    try {
      // 公開対象外の企業はスキップ（フォローレコードは保持）
      if (f.company.status !== "approved" || f.company.source !== "direct") {
        await prisma.companyFollow.update({
          where: {
            userId_companyId: { userId: f.userId, companyId: f.companyId },
          },
          data: { lastNotifiedAt: startedAt },
        })
        continue
      }

      const since = f.lastNotifiedAt ?? f.createdAt
      const matches = await prisma.job
        .findMany({
          where: {
            companyId: f.companyId,
            status: "active",
            // 上限は startedAt (次回は startedAt 以降を見るので二重通知にならない)
            publishedAt: { gte: since, lt: startedAt },
          },
          orderBy: { publishedAt: "desc" },
          take: 5,
          select: { id: true, title: true },
        })

      if (matches.length === 0) {
        await prisma.companyFollow.update({
          where: {
            userId_companyId: { userId: f.userId, companyId: f.companyId },
          },
          data: { lastNotifiedAt: startedAt },
        })
        continue
      }

      const sample = matches.slice(0, 3)
      const titleBody = sample.map((m) => `・${m.title}`).join("\n")
      const moreText =
        matches.length > 3 ? `\n... 他 ${matches.length - 3} 件` : ""

      const delivered = await createNotification({
        userId: f.userId,
        type: "system",
        title: `🆕 ${f.company.name} の新着求人 ${matches.length} 件`,
        body: `フォロー中の企業に新しい求人が公開されました。\n\n${titleBody}${moreText}`,
        linkUrl: `/companies/${f.companyId}`,
        refId: f.companyId,
      })
      if (!delivered) {
        errors.push(`follow:${f.userId}/${f.companyId}: notification not created`)
        continue
      }

      await prisma.companyFollow.update({
        where: {
          userId_companyId: { userId: f.userId, companyId: f.companyId },
        },
        data: { lastNotifiedAt: startedAt },
      })
      followNotified++
    } catch (e) {
      errors.push(
        `follow:${f.userId}/${f.companyId}: ${e instanceof Error ? e.message : e}`
      )
    }
  }

  // 失敗は応答にしか残っておらず、cron の応答は誰も見ないため気付けなかった
  if (errors.length > 0) {
    console.error(
      `[cron/saved-search-alerts] errors=${errors.length}`,
      errors.slice(0, 5)
    )
  }
  console.log(
    `[cron/saved-search-alerts] search=${searchNotified}/${searchProcessed} follow=${followNotified}/${followProcessed} errors=${errors.length}`
  )

  return Response.json({
    timestamp: startedAt.toISOString(),
    search: { processed: searchProcessed, notified: searchNotified },
    follow: { processed: followProcessed, notified: followNotified },
    errors: errors.slice(0, 10),
  })
}
