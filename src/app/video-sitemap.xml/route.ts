import { prisma } from "@/lib/db"
import { CONSTRUCTION_CATEGORY_VALUES } from "@/lib/categories"
import { parseVideoUrls } from "@/lib/video-embed"

/**
 * Google 動画検索向け video sitemap。
 *
 * - sitemap 仕様: https://developers.google.com/search/docs/crawling-indexing/sitemaps/video-sitemaps
 * - 必須項目: <video:thumbnail_loc> <video:title> <video:description>
 * - 推奨項目: <video:content_loc> または <video:player_loc>
 *
 * 対象: videoUrls (text[]) を持つ active 建設業求人 (1 求人につき最大 3 動画)
 */

export const revalidate = 86400
// build 時 prerender でクエリが 60s timeout になると Vercel build 全体が落ちるため、
// 初回リクエスト時に動的生成して revalidate でキャッシュする方式に切替。
export const dynamic = "force-dynamic"

const BASE_URL =
  process.env.NEXT_PUBLIC_BASE_URL ?? "https://www.genbacareer.jp"

function escapeXml(str: string): string {
  return str
    // XML 1.0 で不正な制御文字を除去 (1 文字でも残ると sitemap 全体が無効になる)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

export async function GET() {
  const jobs = await prisma.job
    .findMany({
      where: {
        status: "active",
        category: { in: [...CONSTRUCTION_CATEGORY_VALUES] },
        // videoUrls には min 1 要素ある求人のみ
        NOT: { videoUrls: { isEmpty: true } },
      },
      select: {
        id: true,
        title: true,
        description: true,
        videoUrls: true,
        updatedAt: true,
        publishedAt: true,
      },
      orderBy: { updatedAt: "desc" },
      take: 500,
    })
    .catch(() => null)

  // DB エラー時に空の urlset を 200 + 24h キャッシュで返すと、検索エンジンが
  // 動画を全削除扱いにし CDN にも残り続ける。503 でリトライさせる。
  if (jobs === null) {
    return new Response("Service Unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "300" },
    })
  }

  const blocks: string[] = []

  for (const j of jobs) {
    const pageUrl = `${BASE_URL}/jobs/${j.id}`
    const thumbUrl = `${BASE_URL}/jobs/${j.id}/opengraph-image`
    const description =
      j.description && j.description.trim().length > 0
        ? j.description.slice(0, 280)
        : `${j.title} の紹介動画`

    // 対応サービス (YouTube / TikTok / Vimeo / Instagram) の動画だけを載せる。
    // 対応外の URL は求人ページにも表示されないため、ここで出すと無関係な
    // 外部ページを求人の動画として検索エンジンに渡すことになる。
    for (const video of parseVideoUrls(j.videoUrls).slice(0, 3)) {
      const playerUrl = video.embedUrl
      const publishDate = (j.publishedAt ?? j.updatedAt).toISOString()
      blocks.push(
        [
          "  <url>",
          `    <loc>${escapeXml(pageUrl)}</loc>`,
          "    <video:video>",
          `      <video:thumbnail_loc>${escapeXml(thumbUrl)}</video:thumbnail_loc>`,
          `      <video:title>${escapeXml(j.title)} の紹介動画</video:title>`,
          `      <video:description>${escapeXml(description)}</video:description>`,
          `      <video:player_loc>${escapeXml(playerUrl)}</video:player_loc>`,
          `      <video:publication_date>${publishDate}</video:publication_date>`,
          "      <video:family_friendly>yes</video:family_friendly>",
          "      <video:requires_subscription>no</video:requires_subscription>",
          "      <video:live>no</video:live>",
          "    </video:video>",
          "  </url>",
        ].join("\n"),
      )
    }
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset
  xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
  xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"
>
${blocks.join("\n")}
</urlset>`

  return new Response(xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=172800",
    },
  })
}
