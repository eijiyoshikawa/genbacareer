import type { MetadataRoute } from "next"
import { prisma } from "@/lib/db"
import { CONSTRUCTION_CATEGORY_VALUES } from "@/lib/categories"
import { publishedArticleFilter } from "@/lib/articles"
import { AUTHORS } from "@/lib/authors"
import {
  SALARY_RANGES,
  LICENSE_LPS,
  EMPLOYMENT_LPS,
} from "@/lib/longtail-lp"
import { PREFECTURE_SLUGS, PREFECTURE_LABEL_TO_SLUG } from "@/lib/prefectures"
import { cachedQuery } from "@/lib/cached-query"

// Vercel ビルド時の prerender をスキップしてリクエスト時生成に切り替える。
// 多数の Prisma クエリ (Job 5000 + Company 2000 + LP 集計 + Article 2000) を
// 抱えており、ビルドフェーズで 60s タイムアウトしてデプロイ失敗するため。
// dynamic = "force-dynamic" 指定で revalidate は無視されるため、DB 取得部分は
// loadSitemapData() の中で 1 時間キャッシュしている。
export const dynamic = "force-dynamic"
export const revalidate = 3600

// Google の sitemap 上限は 50,000 URL / 50 MB。
// 求人系の URL は更新頻度の高い直近分のみ載せ、それ以外は静的 LP に任せる。
const MAX_JOBS = 5000
const MAX_COMPANIES = 2000

const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL ?? "https://www.genbacareer.jp"

type Failures = { count: number }

async function safeFindMany<T>(
  label: string,
  failures: Failures,
  fn: () => Promise<T[]>
): Promise<T[]> {
  try {
    return await fn()
  } catch (e) {
    failures.count++
    console.error(`[sitemap] ${label} failed:`, e instanceof Error ? e.message : e)
    return []
  }
}

// cachedQuery は結果を JSON で保存するため、日時は文字列で持つ
// (MetadataRoute.Sitemap の lastModified は文字列も受け付ける)。
type SitemapData = {
  journalArticles: Array<{ slug: string; updatedAt: Date | string }>
  jobs: Array<{ id: string; updatedAt: Date | string }>
  seoPages: Array<{ prefecture: string; category: string; updatedAt: Date | string }>
  companies: Array<{ id: string; createdAt: Date | string }>
  helpArticles: Array<{ slug: string; category: string; updatedAt: Date | string }>
  tagRows: Array<{ tag: string }>
}

/** 一部のクエリが失敗した取得結果。キャッシュには載せず、その回だけ使う。 */
class SitemapPartialError extends Error {
  constructor(readonly data: SitemapData) {
    super("sitemap: some queries failed")
  }
}

const EMPTY_DATA: SitemapData = {
  journalArticles: [],
  jobs: [],
  seoPages: [],
  companies: [],
  helpArticles: [],
  tagRows: [],
}

/**
 * サイトマップ用の DB 取得 (6 クエリ、求人は最大 5,000 行)。
 *
 * 以前はリクエストのたびに全クエリを実行していた。/sitemap.xml は middleware の
 * 対象外 (レート制限なし) なので、連続で取得されるとその間ずっと接続を使い続け、
 * 接続枯渇 (P2024) の一因になっていた。1 時間キャッシュして共有する。
 * クエリが 1 本でも失敗した回はキャッシュしない (求人の無いサイトマップを
 * 1 時間配り続けないため)。
 */
async function loadSitemapData(): Promise<SitemapData> {
  try {
    return await cachedQuery(["sitemap-data-v1"], 3600, async () => {
      const failures: Failures = { count: 0 }
      const data = await querySitemapData(failures)
      if (failures.count > 0) throw new SitemapPartialError(data)
      return data
    })
  } catch (e) {
    if (e instanceof SitemapPartialError) return e.data
    console.error("[sitemap] load failed:", e instanceof Error ? e.message : e)
    return EMPTY_DATA
  }
}

// 都道府県スラッグは @/lib/prefectures から取得 (47 件、重複定義の排除)

async function querySitemapData(failures: Failures): Promise<SitemapData> {
  const journalArticles = await safeFindMany("journalArticles", failures, () =>
    prisma.article.findMany({
      where: {
        ...publishedArticleFilter(),
        category: { notIn: ["help-seeker", "help-employer"] },
      },
      select: { slug: true, updatedAt: true },
      orderBy: { updatedAt: "desc" },
      take: 2000,
    })
  )

  const jobs = await safeFindMany("jobs", failures, () =>
    prisma.job.findMany({
      where: {
        status: "active",
        dedupedTo: null,
        category: { in: [...CONSTRUCTION_CATEGORY_VALUES] },
      },
      select: { id: true, updatedAt: true },
      // 直接掲載 (displayPriority が小さい) を先に取る。更新順だけだと、毎時の
      // HW 取り込みと順位再計算で updatedAt が動く HW 求人が上位 5,000 件を占め、
      // 数日前に編集しただけの直接掲載求人がサイトマップから漏れていた。
      orderBy: [{ displayPriority: "asc" }, { updatedAt: "desc" }],
      take: MAX_JOBS,
    })
  )

  // 都道府県 × 職種の LP。以前は seo_pages テーブルを読んでいたが、このテーブルへ
  // 書き込む処理がどこにも無く常に 0 件で、LP が 1 本もサイトマップに載っていなかった。
  // 掲載中の求人が実際にある組み合わせだけを求人テーブルから求める。
  const seoPages = (
    await safeFindMany("seoPages", failures, () =>
      prisma.job.groupBy({
        by: ["prefecture", "category"],
        where: {
          status: "active",
          dedupedTo: null,
          category: { in: [...CONSTRUCTION_CATEGORY_VALUES] },
        },
        _max: { updatedAt: true },
      })
    )
  ).flatMap((row) => {
    if (!Object.hasOwn(PREFECTURE_LABEL_TO_SLUG, row.prefecture)) return []
    const prefecture = PREFECTURE_LABEL_TO_SLUG[row.prefecture]
    return [
      {
        prefecture,
        category: row.category,
        updatedAt: row._max.updatedAt ?? new Date(),
      },
    ]
  })

  const companies = await safeFindMany("companies", failures, () =>
    prisma.company.findMany({
      where: { status: "approved", source: "direct" },
      select: { id: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: MAX_COMPANIES,
    })
  )

  const helpArticles = await safeFindMany("helpArticles", failures, () =>
    prisma.article.findMany({
      where: {
        ...publishedArticleFilter(),
        category: { in: ["help-seeker", "help-employer"] },
      },
      select: { slug: true, category: true, updatedAt: true },
      orderBy: { updatedAt: "desc" },
      take: 2000,
    })
  )

  const tagRows = await safeFindMany<{ tag: string }>(
    "articleTags",
    failures,
    () =>
      prisma.$queryRaw<Array<{ tag: string }>>`
        SELECT DISTINCT UNNEST(tags) AS tag
        FROM articles
        WHERE status = 'published'
          AND published_at <= NOW()
        LIMIT 500
      `,
  )

  return { journalArticles, jobs, seoPages, companies, helpArticles, tagRows }
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { journalArticles, jobs, seoPages, companies, helpArticles, tagRows } =
    await loadSitemapData()

  const staticPages: MetadataRoute.Sitemap = [
    {
      url: BASE_URL,
      lastModified: new Date(),
      changeFrequency: "daily",
      priority: 1.0,
    },
    {
      url: `${BASE_URL}/jobs`,
      lastModified: new Date(),
      changeFrequency: "hourly",
      priority: 0.9,
    },
    {
      url: `${BASE_URL}/hw-jobs`,
      lastModified: new Date(),
      changeFrequency: "hourly",
      priority: 0.9,
    },
    {
      url: `${BASE_URL}/journal`,
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 0.8,
    },
    {
      url: `${BASE_URL}/guide`,
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 0.7,
    },
    {
      url: `${BASE_URL}/shindan`,
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: `${BASE_URL}/help`,
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${BASE_URL}/help/seeker`,
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${BASE_URL}/help/employer`,
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${BASE_URL}/for-employers`,
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: `${BASE_URL}/about`,
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 0.5,
    },
    {
      url: `${BASE_URL}/terms`,
      lastModified: new Date(),
      changeFrequency: "yearly",
      priority: 0.3,
    },
    {
      url: `${BASE_URL}/privacy`,
      lastModified: new Date(),
      changeFrequency: "yearly",
      priority: 0.3,
    },
    {
      url: `${BASE_URL}/legal`,
      lastModified: new Date(),
      changeFrequency: "yearly",
      priority: 0.3,
    },
    {
      url: `${BASE_URL}/faq`,
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: `${BASE_URL}/authors`,
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 0.5,
    },
    {
      url: `${BASE_URL}/editorial-policy`,
      lastModified: new Date(),
      changeFrequency: "yearly",
      priority: 0.4,
    },
  ]

  // Journal articles
  // /journal/[slug] は DB の公開記事のみを配信する。以前は固定の slug 配列を
  // 出力しており、管理画面から公開した記事が sitemap に載らなかった。
  const journalPages: MetadataRoute.Sitemap = journalArticles.map((a) => ({
    url: `${BASE_URL}/journal/${a.slug}`,
    lastModified: a.updatedAt,
    changeFrequency: "monthly" as const,
    priority: 0.6,
  }))

  // Active job detail pages（建設業カテゴリのみ、更新順 上位 5,000 件）
  // dedupedTo: null は重複として close されていないことを担保（防御的）。
  // 重複求人をサイトマップに含めると Search Console が
  // 「user-declared canonical と Google's choice が違う」と判定するため除外。
  const jobPages: MetadataRoute.Sitemap = jobs.map((job) => ({
    url: `${BASE_URL}/jobs/${job.id}`,
    lastModified: job.updatedAt,
    changeFrequency: "weekly" as const,
    priority: 0.7,
  }))

  // Prefecture-only landing pages（/[prefecture]/page.tsx に対応）
  const prefecturePages: MetadataRoute.Sitemap = PREFECTURE_SLUGS.map(
    (slug) => ({
      url: `${BASE_URL}/${slug}`,
      lastModified: new Date(),
      changeFrequency: "daily" as const,
      priority: 0.85,
    })
  )

  // National category landing pages（/categories/[category]/page.tsx に対応）
  const categoryPages: MetadataRoute.Sitemap = CONSTRUCTION_CATEGORY_VALUES.map(
    (slug) => ({
      url: `${BASE_URL}/categories/${slug}`,
      lastModified: new Date(),
      changeFrequency: "daily" as const,
      priority: 0.85,
    })
  )

  // Prefecture x category SEO landing pages (上限あり)
  const seoCombos: MetadataRoute.Sitemap = seoPages.map((page) => ({
    url: `${BASE_URL}/${page.prefecture}/${page.category}`,
    lastModified: page.updatedAt,
    changeFrequency: "daily" as const,
    priority: 0.8,
  }))

  // 公開されている直接掲載企業の詳細ページ (上限あり)
  const companyPages: MetadataRoute.Sitemap = companies.map((c) => ({
    url: `${BASE_URL}/companies/${c.id}`,
    lastModified: c.createdAt,
    changeFrequency: "weekly" as const,
    priority: 0.7,
  }))

  // 公開済みヘルプ記事を sitemap に追加（未来日付の記事は除外）
  const helpPages: MetadataRoute.Sitemap = helpArticles.map((a) => {
    const audience = a.category === "help-seeker" ? "seeker" : "employer"
    return {
      url: `${BASE_URL}/help/${audience}/${a.slug}`,
      lastModified: a.updatedAt,
      changeFrequency: "monthly" as const,
      priority: 0.5,
    }
  })

  // 著者ページ /authors/[slug] (E-E-A-T 強化)
  const authorPages: MetadataRoute.Sitemap = AUTHORS.map((a) => ({
    url: `${BASE_URL}/authors/${a.slug}`,
    lastModified: new Date(),
    changeFrequency: "monthly" as const,
    priority: 0.5,
  }))

  // タグページ /tags/[tag] — 記事から登場する distinct なタグを抽出
  // PostgreSQL の text[] カラムから distinct unnest するため $queryRaw を使う
  const tagPages: MetadataRoute.Sitemap = tagRows
    .filter((t) => t.tag && t.tag.length > 0)
    .map((t) => ({
      url: `${BASE_URL}/tags/${encodeURIComponent(t.tag)}`,
      lastModified: new Date(),
      changeFrequency: "weekly" as const,
      priority: 0.5,
    }))

  // ロングテール LP — 年収レンジ / 資格 / 雇用形態
  const salaryPages: MetadataRoute.Sitemap = SALARY_RANGES.map((r) => ({
    url: `${BASE_URL}/salary/${r.slug}`,
    lastModified: new Date(),
    changeFrequency: "daily" as const,
    priority: 0.7,
  }))
  const licensePages: MetadataRoute.Sitemap = LICENSE_LPS.map((l) => ({
    url: `${BASE_URL}/license/${l.slug}`,
    lastModified: new Date(),
    changeFrequency: "weekly" as const,
    priority: 0.7,
  }))
  const employmentPages: MetadataRoute.Sitemap = EMPLOYMENT_LPS.map((e) => ({
    url: `${BASE_URL}/employment-type/${e.slug}`,
    lastModified: new Date(),
    changeFrequency: "daily" as const,
    priority: 0.7,
  }))

  return [
    ...staticPages,
    ...journalPages,
    ...prefecturePages,
    ...categoryPages,
    ...jobPages,
    ...seoCombos,
    ...companyPages,
    ...helpPages,
    ...authorPages,
    ...tagPages,
    ...salaryPages,
    ...licensePages,
    ...employmentPages,
  ]
}
