/**
 * POST /api/journal/[slug]/view
 *
 * 記事の閲覧記録 (閲覧数の加算と view_article イベント)。記事ページは ISR なので、
 * クライアントのビーコン (ArticleViewBeacon) から呼ぶ。
 * - bot の UA は数えない
 * - 同じ IP から同じ記事への記録は 5 分に 1 回まで (再読込での水増しを防ぐ)
 */

import { type NextRequest } from "next/server"
import { publishedArticleFilter } from "@/lib/articles"
import { isDbUnderPressure, noteDbError, prisma } from "@/lib/db"
import { checkRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit"
import { getSessionIdIfExists } from "@/lib/session-id"
import { trackEvent } from "@/lib/track"
import { isLikelyBot } from "@/lib/tracking"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

const MAX_SLUG_LENGTH = 255

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const ip = getClientIp(request)
  const rl = checkRateLimit({
    key: `article-view:${ip}`,
    limit: 120,
    windowMs: 60 * 1000,
  })
  if (!rl.allowed) return rateLimitResponse(rl)

  const { slug } = await params
  if (!slug || slug.length > MAX_SLUG_LENGTH) {
    return Response.json({ ok: false }, { status: 400 })
  }
  // 記録は無くても困らないので、接続が逼迫している間は行わない
  if (isLikelyBot(request.headers.get("user-agent")) || isDbUnderPressure()) {
    return Response.json({ ok: true, recorded: false })
  }
  const repeat = checkRateLimit({
    key: `article-view:${ip}:${slug}`,
    limit: 1,
    windowMs: 5 * 60 * 1000,
  })
  if (!repeat.allowed) return Response.json({ ok: true, recorded: false })

  try {
    const article = await prisma.article.findFirst({
      where: { slug, ...publishedArticleFilter() },
      select: { id: true, slug: true, category: true, subcategory: true },
    })
    if (!article) return Response.json({ ok: false }, { status: 404 })

    // 生 SQL で加算する: prisma.article.update だと @updatedAt も更新され、閲覧のたびに
    // 記事の「更新日」表示・構造化データの dateModified・サイトマップの lastmod が動く。
    await prisma.$executeRaw`UPDATE articles SET view_count = view_count + 1 WHERE id = ${article.id}::uuid`
    await trackEvent({
      name: "view_article",
      sessionId: await getSessionIdIfExists().catch(() => null),
      payload: {
        articleId: article.id,
        slug: article.slug,
        category: article.category,
        subcategory: article.subcategory,
      },
    })
    return Response.json({ ok: true, recorded: true })
  } catch (error) {
    noteDbError(error)
    return Response.json({ ok: true, recorded: false })
  }
}
