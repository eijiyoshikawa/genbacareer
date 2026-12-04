/**
 * 14.1 Indeed XML Feed (求人アグリゲーション連携)。
 *
 * Indeed Publisher / Job Aggregator が読み取れる形式の XML feed。
 * 仕様: https://docs.indeed.com/job-feeds
 *
 * - GET /feed/indeed.xml
 * - active な公開求人を 5000 件まで出力 (Indeed の推奨上限以内)
 * - 60 分 ISR でキャッシュ (force-dynamic で build 失敗回避)
 *
 * Indeed への申請手順:
 *   1. https://employers.indeed.com/p/cpc/feed-options で「XML feed」選択
 *   2. URL: https://www.genbacareer.jp/feed/indeed.xml を登録
 *   3. 審査通過後、Indeed が定期クロール
 */

import { buildPublicJobOrderBy } from "@/lib/job-sort"
import { prisma } from "@/lib/db"
import { mapEmploymentTypeToIndeed } from "@/lib/indeed-feed"
import { CONSTRUCTION_CATEGORY_VALUES, getCategoryLabel } from "@/lib/categories"
import { LET_AGENCY_COMPANY_ID } from "@/lib/let-agency"

export const dynamic = "force-dynamic"
export const revalidate = 3600

const SITE_URL = process.env.NEXT_PUBLIC_BASE_URL ?? "https://www.genbacareer.jp"

function escapeXml(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

function cdata(s: string): string {
  // CDATA で囲む。`]]>` は分割エスケープ
  return `<![CDATA[${s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "").replace(/]]>/g, "]]]]><![CDATA[>")}]]>`
}

function formatSalary(job: {
  salaryMin: number | null
  salaryMax: number | null
  salaryType: string | null
}): string {
  // 0 以下は未入力扱い。最大 0 のまま出すと「300万〜0 円」になっていた。
  const lo = job.salaryMin != null && job.salaryMin > 0 ? job.salaryMin : null
  const hi = job.salaryMax != null && job.salaryMax > 0 ? job.salaryMax : null
  if (lo == null && hi == null) return ""
  const unit =
    job.salaryType === "hourly"
      ? "yearly" // Indeed は yearly を推奨だが時給は別途扱う
      : "yearly"
  const min = lo ?? hi ?? 0
  const max = Math.max(hi ?? lo ?? 0, min)
  // 月給/時給は Indeed 仕様で yearly に換算
  // 日給 (HelloWork 由来) は年 250 日換算。未換算だと日給 15,000 円が年収 15,000 円と表示される。
  const factor =
    job.salaryType === "hourly"
      ? 8 * 250
      : job.salaryType === "daily"
        ? 250
        : job.salaryType === "annual" || job.salaryType === "yearly"
          ? 1
          : 12 // monthly / 未設定は月給扱い (未設定を年収扱いにすると月給 25 万円が年収 25 万円になる)
  const yearlyMin = min * factor
  const yearlyMax = max * factor
  return `<salary>${yearlyMin}〜${yearlyMax} JPY/${unit}</salary>`
}

export async function GET() {
  const jobs = await prisma.job.findMany({
    where: {
      status: "active",
      // ハローワーク取り込み求人は外部配信しない (src/lib/indeed-feed.ts の方針どおり)
      source: "direct",
      // 紹介求人 (LET の人材紹介が扱う求人) は企業名を載せていないため、外部配信しない
      companyId: { not: LET_AGENCY_COMPANY_ID },
      category: { in: [...CONSTRUCTION_CATEGORY_VALUES] },
      // 説明文が空の求人は Indeed の品質要件を満たさないので除外
      NOT: { description: null },
      // 外部配信は課金プランが有効な企業のみ (/jobs.xml と同じ条件)。
      // 無料キャンペーン・契約切れの企業の求人もこの URL からは配信されていた。
      company: {
        OR: [
          { planType: "success_fee" },
          {
            planType: { in: ["monthly_12", "monthly_24", "sns_client"] },
            planPaidUntil: { gt: new Date() },
          },
        ],
      },
    },
    select: {
      id: true,
      title: true,
      description: true,
      category: true,
      employmentType: true,
      salaryMin: true,
      salaryMax: true,
      salaryType: true,
      prefecture: true,
      city: true,
      address: true,
      publishedAt: true,
      updatedAt: true,
      company: { select: { name: true } },
    },
    orderBy: buildPublicJobOrderBy("recommended"),
    take: 5000,
  }).catch((err) => {
    console.error("[feed/indeed.xml] query failed:", err)
    return null
  })

  // DB 障害時に空フィードを 200 で返すと全求人が削除扱いになるため 503 を返す
  if (!jobs) {
    return new Response("Service Unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store", "Retry-After": "300" },
    })
  }

  const items = jobs
    .map((j) => {
      const pubDate = (j.publishedAt ?? j.updatedAt).toUTCString()
      const url = `${SITE_URL}/jobs/${j.id}`
      const companyName = j.company?.name ?? "ゲンバキャリア"
      const location = [j.prefecture, j.city, j.address].filter(Boolean).join(" ")
      return `    <job>
      <title>${cdata(j.title)}</title>
      <date>${pubDate}</date>
      <referencenumber>${j.id}</referencenumber>
      <url>${escapeXml(url)}</url>
      <company>${cdata(companyName)}</company>
      <city>${cdata(j.city ?? "")}</city>
      <state>${cdata(j.prefecture)}</state>
      <country>JP</country>
      <postalcode></postalcode>
      <description>${cdata(j.description ?? "")}</description>
      ${formatSalary(j)}
      <education></education>
      <jobtype>${cdata(mapEmploymentTypeToIndeed(j.employmentType))}</jobtype>
      <category>${cdata(getCategoryLabel(j.category))}</category>
      <experience></experience>
      <location>${cdata(location)}</location>
    </job>`
    })
    .join("\n")

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<source>
  <publisher>ゲンバキャリア</publisher>
  <publisherurl>${SITE_URL}</publisherurl>
  <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
${items}
</source>`

  return new Response(xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600, s-maxage=3600",
    },
  })
}
