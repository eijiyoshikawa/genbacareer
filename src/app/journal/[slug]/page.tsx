import { after } from "next/server"
import { cache } from "react"
import { notFound } from "next/navigation"
import Link from "next/link"
import { buildPublicJobOrderBy } from "@/lib/job-sort"
import { prisma, withDbRetry, isDbUnderPressure } from "@/lib/db"
import { cachedQuery } from "@/lib/cached-query"
import { publishedArticleFilter } from "@/lib/articles"
import { ChevronRight } from "lucide-react"
import { Buildings, Clock, ArrowLeft, ArrowRight, Tag } from "@phosphor-icons/react/dist/ssr"
import { getAuthorByName } from "@/lib/authors"
import { estimateReadingMinutes } from "@/lib/reading-time"
import type { Metadata } from "next"
import { trackEvent } from "@/lib/track"
import { ShareButtons } from "@/components/journal/share-buttons"
import { JobCard } from "@/components/jobs/job-card"
import { CONSTRUCTION_CATEGORY_VALUES } from "@/lib/categories"
import {
  generateArticleSchema,
  generateBreadcrumbSchema,
  toJsonLdScript,
} from "@/lib/structured-data"
import { CATEGORY_LABELS } from "@/lib/article-categories"

const SITE_URL = process.env.NEXT_PUBLIC_BASE_URL ?? "https://www.genbacareer.jp"

type Props = {
  params: Promise<{ slug: string }>
}

/** 記事と関連情報のキャッシュ秒数。マガジン一覧と揃える。 */
const ARTICLE_CACHE_SECONDS = 300

/**
 * 公開中の記事を 1 件返す。無ければ null。
 *
 * generateStaticParams の無い動的ルートでは `export const revalidate` を書いても
 * ISR にならず、1 表示ごとに記事・関連求人・関連記事・前後の記事で最大 5 本の
 * クエリが走っていた。巡回が集中すると接続を使い切る一因で、枯渇中は記事が
 * 60 秒待った末にエラーになっていた (2026-12-27 03:23-03:28 UTC)。
 * 短時間キャッシュし、期限切れ後も更新に失敗する間は前回の内容を出す。
 * 管理画面での編集・削除は revalidatePath(`/journal/[slug]`) で即時に反映される。
 *
 * 予約投稿だけは、公開時刻の前に開かれていると最大 5 分ほど遅れて表示される。
 * React の cache() は、メタデータと本体で 1 回の取得を共有するため。
 */
const loadArticle = cache(async (slug: string) => {
  const row = await cachedQuery(
    ["article-detail", slug],
    ARTICLE_CACHE_SECONDS,
    () =>
      withDbRetry(() =>
        prisma.article.findFirst({
          where: { slug, ...publishedArticleFilter() },
        })
      ),
    { light: true }
  )
  if (!row) return null
  // キャッシュ経由の日時は文字列で返るため Date に戻す
  return {
    ...row,
    publishedAt: row.publishedAt ? new Date(row.publishedAt) : null,
    updatedAt: new Date(row.updatedAt),
  }
})

type LoadedArticle = NonNullable<Awaited<ReturnType<typeof loadArticle>>>

/** 記事下の関連求人・関連記事・前後の記事。接続を取り合わないよう順に取得する。 */
async function loadArticleExtras(article: LoadedArticle) {
  // 関連求人 CTA: subcategory が建設 9 カテゴリに該当すれば、その職種の掲載中求人 3 件
  const relatedJobs = (CONSTRUCTION_CATEGORY_VALUES as readonly string[]).includes(
    article.subcategory ?? ""
  )
    ? await prisma.job.findMany({
        where: { status: "active", category: article.subcategory! },
        orderBy: buildPublicJobOrderBy("recommended"),
        take: 3,
        select: {
          id: true,
          title: true,
          category: true,
          employmentType: true,
          salaryMin: true,
          salaryMax: true,
          salaryType: true,
          prefecture: true,
          city: true,
          source: true,
          tags: true,
          company: { select: { name: true, logoUrl: true, gbizData: true } },
        },
      })
    : []

  const related = await prisma.article.findMany({
    where: {
      ...publishedArticleFilter(),
      category: article.category,
      id: { not: article.id },
    },
    select: { slug: true, title: true, publishedAt: true },
    orderBy: { publishedAt: "desc" },
    take: 5,
  })

  // 前後の記事 (publishedAt 順、同カテゴリ内)
  const prevArticle = article.publishedAt
    ? await prisma.article.findFirst({
        where: {
          ...publishedArticleFilter(),
          category: article.category,
          publishedAt: { lt: article.publishedAt },
        },
        orderBy: { publishedAt: "desc" },
        select: { slug: true, title: true },
      })
    : null
  const nextArticle = article.publishedAt
    ? await prisma.article.findFirst({
        where: {
          ...publishedArticleFilter(),
          category: article.category,
          // publishedArticleFilter() の「公開日時が現在以前」を上書きしないよう両方指定する
          // (予約投稿の記事タイトルが「次の記事」に先出しされ、リンク先は 404 だった)
          publishedAt: { gt: article.publishedAt, lte: new Date() },
        },
        orderBy: { publishedAt: "asc" },
        select: { slug: true, title: true },
      })
    : null

  return { relatedJobs, related, prevArticle, nextArticle }
}

type ArticleExtras = Awaited<ReturnType<typeof loadArticleExtras>>

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params
  const article = await loadArticle(slug).catch(() => undefined)
  if (article === undefined) return { title: { absolute: "ゲンバキャリア マガジン" } }
  if (!article) return { title: "記事が見つかりません" }

  const description =
    article.metaDescription ?? article.excerpt ?? undefined
  const ogImage = article.imageUrl
    ? [
        {
          url: article.imageUrl,
          width: 1200,
          height: 630,
          alt: article.title,
        },
      ]
    : undefined

  return {
    title: article.title,
    description,
    keywords: article.tags ?? undefined,
    authors: article.authorName
      ? [{ name: article.authorName }]
      : undefined,
    alternates: { canonical: `/journal/${slug}` },
    openGraph: {
      type: "article",
      title: article.title,
      description,
      url: `/journal/${slug}`,
      images: ogImage,
      authors: article.authorName ? [article.authorName] : undefined,
      publishedTime: article.publishedAt?.toISOString(),
      modifiedTime: article.updatedAt.toISOString(),
      section: article.category,
      tags: article.tags ?? undefined,
    },
    twitter: {
      card: "summary_large_image",
      title: article.title,
      description,
      images: ogImage?.map((img) => img.url),
    },
  }
}

export default async function ArticlePage({ params }: Props) {
  const { slug } = await params
  const article = await loadArticle(slug)

  if (!article) notFound()

  // Increment view count (non-blocking)
  // 生 SQL で加算する: prisma.article.update だと @updatedAt も更新され、閲覧のたびに
  // 記事の「更新日」表示・構造化データの dateModified・サイトマップの lastmod が動いていた。
  // 接続が逼迫している間は加算しない (無くても表示できる書き込みが接続待ちの列を
  // 埋めて、復旧を遅らせるため)。
  if (!isDbUnderPressure()) {
    prisma.$executeRaw`UPDATE articles SET view_count = view_count + 1 WHERE id = ${article.id}::uuid`
      .catch(() => {})
  }

  // 13.4 trackEvent("view_article")
  after(() =>
    trackEvent({
      name: "view_article",
      payload: {
        articleId: article.id,
        slug: article.slug,
        category: article.category,
        subcategory: article.subcategory,
      },
    })
  )

  // 無くても記事は読めるので、取得に失敗したらその回だけ出さない (失敗はキャッシュされない)
  const { relatedJobs, related, prevArticle, nextArticle } = await cachedQuery(
    ["article-extras", article.id],
    ARTICLE_CACHE_SECONDS,
    () => loadArticleExtras(article)
  ).catch(
    (): ArticleExtras => ({
      relatedJobs: [],
      related: [],
      prevArticle: null,
      nextArticle: null,
    })
  )

  // 読了時間
  const readingMinutes = estimateReadingMinutes(article.body)

  // 著者プロフィール (Authors テーブルから引く)
  const author = getAuthorByName(article.authorName)
  const authorSlug = author.slug

  // JSON-LD: 強化版 Article schema (wordCount / articleSection / Person author 等)
  const articleJsonLd = generateArticleSchema({
    slug: article.slug,
    title: article.title,
    description: article.excerpt ?? article.metaDescription ?? null,
    authorName: article.authorName,
    authorSlug,
    category: article.category,
    categoryLabel: CATEGORY_LABELS[article.category] ?? article.category,
    publishedAt: article.publishedAt,
    updatedAt: article.updatedAt,
    imageUrl: article.imageUrl,
    body: article.body,
    tags: article.tags ?? [],
  })

  // BreadcrumbList も併せて出す (検索結果のパンくず表示用)
  const breadcrumbJsonLd = generateBreadcrumbSchema([
    { name: "トップ", url: "/" },
    { name: "マガジン", url: "/journal" },
    {
      name: CATEGORY_LABELS[article.category] ?? article.category,
      url: `/journal?category=${article.category}`,
    },
    { name: article.title, url: `/journal/${article.slug}` },
  ])

  const categoryLabels = CATEGORY_LABELS

  return (
    <div className="bg-white">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: toJsonLdScript(articleJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: toJsonLdScript(breadcrumbJsonLd) }}
      />

      {/* Breadcrumb */}
      <div className="border-b">
        <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 py-3">
          <nav className="flex items-center gap-1 text-xs text-gray-500">
            <Link href="/" className="hover:text-primary-600">トップ</Link>
            <ChevronRight className="h-3 w-3" />
            <Link href="/journal" className="hover:text-primary-600">マガジン</Link>
            <ChevronRight className="h-3 w-3" />
            <Link href={`/journal?category=${article.category}`} className="hover:text-primary-600">
              {categoryLabels[article.category] ?? article.category}
            </Link>
          </nav>
        </div>
      </div>

      <article className="mx-auto max-w-3xl px-4 py-8 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="flex items-center gap-2">
          <span className="bg-primary-100 px-2 py-0.5 text-xs font-medium text-primary-700">
            {categoryLabels[article.category] ?? article.category}
          </span>
          {article.publishedAt && (
            <time className="text-xs text-gray-400" dateTime={article.publishedAt.toISOString()}>
              {article.publishedAt.toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" })}
            </time>
          )}
        </div>

        <h1 className="mt-3 text-2xl font-bold text-gray-900 leading-tight">
          {article.title}
        </h1>

        <div className="mt-3 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 text-xs text-gray-500">
            <Link
              href={`/authors/${authorSlug}`}
              className="press inline-flex items-center gap-1.5 font-bold text-gray-700 hover:text-primary-700"
              rel="author"
            >
              <span className="flex h-7 w-7 items-center justify-center bg-primary-50 text-primary-500">
                <Buildings weight="duotone" className="h-4 w-4" />
              </span>
              <span>{article.authorName}</span>
            </Link>
            <span className="hidden sm:inline text-gray-300">|</span>
            <span className="hidden sm:inline">
              最終更新:{" "}
              <time dateTime={article.updatedAt.toISOString()}>
                {article.updatedAt.toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" })}
              </time>
            </span>
            <span className="hidden sm:inline text-gray-300">|</span>
            <span className="hidden sm:inline-flex items-center gap-1">
              <Clock weight="duotone" className="h-3.5 w-3.5" />
              読了 {readingMinutes} 分
            </span>
          </div>
          <ShareButtons
            url={`${SITE_URL}/journal/${article.slug}`}
            title={article.title}
            articleId={article.id}
          />
        </div>
        <p className="mt-1.5 sm:hidden text-[11px] text-gray-400 inline-flex items-center gap-2">
          <span>
            最終更新:{" "}
            <time dateTime={article.updatedAt.toISOString()}>
              {article.updatedAt.toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" })}
            </time>
          </span>
          <span>·</span>
          <span className="inline-flex items-center gap-1">
            <Clock weight="duotone" className="h-3 w-3" />
            読了 {readingMinutes} 分
          </span>
        </p>

        {/* Top CTA */}
        <div className="mt-6">
          <Link
            href="/jobs"
            className="flex w-full items-center justify-center gap-2 bg-red-500 py-3 text-sm font-bold text-white hover:bg-red-600 transition"
          >
            求人を探す
          </Link>
        </div>

        {/* Article body (HTML) */}
        <div
          className="article-body mt-8"
          dangerouslySetInnerHTML={{ __html: article.body }}
        />

        {/* Tags */}
        {article.tags.length > 0 && (
          <div className="mt-8 flex flex-wrap gap-2">
            {article.tags.map((tag) => (
              <span key={tag} className="border border-gray-200 px-2.5 py-1 text-xs text-gray-500">
                {tag}
              </span>
            ))}
          </div>
        )}

        {/* Bottom share */}
        <div className="mt-8 flex justify-end">
          <ShareButtons
            url={`${SITE_URL}/journal/${article.slug}`}
            title={article.title}
            articleId={article.id}
          />
        </div>

        {/* 関連求人 CTA (13.1 ブログ → 求人へ回遊) */}
        {relatedJobs.length > 0 && (
          <section className="mt-10">
            <h2 className="text-base font-bold text-gray-900 border-b pb-2">
              この記事に関連する求人
            </h2>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {relatedJobs.map((job) => (
                <JobCard key={job.id} job={job} />
              ))}
            </div>
          </section>
        )}

        {/* Bottom CTA */}
        <div className="mt-10  bg-primary-50 border border-primary-100 p-6 text-center">
          <p className="font-bold text-gray-900">建設業界の求人を探す</p>
          <p className="mt-1 text-sm text-gray-600">
            ゲンバキャリアで、あなたに合った求人を見つけましょう。
          </p>
          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:justify-center">
            <Link href="/jobs" className="bg-primary-600 px-6 py-2.5 text-sm font-medium text-white hover:bg-primary-700">
              求人を検索する
            </Link>
            <Link href="/register" className="border border-gray-300 px-6 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50">
              無料会員登録
            </Link>
          </div>
        </div>

        {/* タグチップ → /tags/[tag] へリンク */}
        {article.tags && article.tags.length > 0 && (
          <div className="mt-10 border-t pt-6">
            <h2 className="flex items-center gap-1.5 text-xs font-bold text-gray-500 uppercase tracking-wide">
              <Tag weight="duotone" className="h-3.5 w-3.5" />
              タグ
            </h2>
            <ul className="mt-3 flex flex-wrap gap-2">
              {article.tags.map((t) => (
                <li key={t}>
                  <Link
                    href={`/tags/${encodeURIComponent(t)}`}
                    className="press inline-flex items-center bg-warm-100 hover:bg-primary-50 px-3 py-1 text-xs font-bold text-gray-700 hover:text-primary-700 border border-warm-200 hover:border-primary-300"
                  >
                    #{t}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* 前後の記事ナビゲーション */}
        {(prevArticle || nextArticle) && (
          <nav
            className="mt-8 grid grid-cols-1 sm:grid-cols-2 gap-3 border-t pt-6"
            aria-label="前後の記事"
          >
            {prevArticle ? (
              <Link
                href={`/journal/${prevArticle.slug}`}
                rel="prev"
                className="press card group p-3 flex items-start gap-2"
              >
                <ArrowLeft
                  weight="bold"
                  className="h-4 w-4 mt-0.5 shrink-0 text-gray-400 group-hover:text-primary-600"
                />
                <div className="min-w-0">
                  <p className="text-[11px] font-bold text-gray-500 uppercase tracking-wide">
                    前の記事
                  </p>
                  <p className="mt-0.5 text-sm font-bold text-gray-900 line-clamp-2 group-hover:text-primary-700 leading-snug">
                    {prevArticle.title}
                  </p>
                </div>
              </Link>
            ) : (
              <div />
            )}
            {nextArticle ? (
              <Link
                href={`/journal/${nextArticle.slug}`}
                rel="next"
                className="press card group p-3 flex items-start gap-2 sm:text-right"
              >
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] font-bold text-gray-500 uppercase tracking-wide">
                    次の記事
                  </p>
                  <p className="mt-0.5 text-sm font-bold text-gray-900 line-clamp-2 group-hover:text-primary-700 leading-snug">
                    {nextArticle.title}
                  </p>
                </div>
                <ArrowRight
                  weight="bold"
                  className="h-4 w-4 mt-0.5 shrink-0 text-gray-400 group-hover:text-primary-600"
                />
              </Link>
            ) : (
              <div />
            )}
          </nav>
        )}

        {/* Related articles */}
        {related.length > 0 && (
          <div className="mt-10">
            <h2 className="text-base font-bold text-gray-900 border-b pb-2">関連記事</h2>
            <ul className="mt-3 space-y-2">
              {related.map((r) => (
                <li key={r.slug}>
                  <Link href={`/journal/${r.slug}`} className="flex items-start gap-2 text-sm text-gray-700 hover:text-primary-600">
                    <ChevronRight className="h-4 w-4 shrink-0 mt-0.5 text-gray-300" />
                    {r.title}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="mt-8 text-center">
          <Link href="/journal" className="text-sm text-primary-600 hover:underline">
            ← マガジン一覧に戻る
          </Link>
        </div>
      </article>
    </div>
  )
}
