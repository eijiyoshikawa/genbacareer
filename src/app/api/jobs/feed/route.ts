/**
 * GET /api/jobs/feed?cursor=<lastJobId>
 *
 * 縦スワイプフィード (11.5) の追加読み込み用 API。
 * orderBy (displayPriority asc, rankScore desc, publishedAt desc) の全キーで
 * keyset pagination する。publishedAt のみで cursor を切ると、上位ページで
 * displayPriority/rankScore の高いタイに埋もれた行より後に publishedAt が新しい
 * 低ランク求人が、以降のどのページでも二度と返らなくなるため
 * (publishedAt だけの条件では displayPriority/rankScore の低さを考慮できない)。
 */

import { type NextRequest } from "next/server"
import { isValidUuid } from "@/lib/uuid"
import { prisma } from "@/lib/db"
import { CONSTRUCTION_CATEGORY_VALUES } from "@/lib/categories"
import { auth } from "@/lib/auth"
import { isSeekerSession } from "@/lib/seeker-session"
import { buildPublicJobOrderBy } from "@/lib/job-sort"
import { getMagazineImagePool, pickPoolImage } from "@/lib/journal-images"

const PAGE_SIZE = 10

export async function GET(request: NextRequest) {
  // 求職者ログイン必須。未ログインは初期 15 件以降は閲覧不可。
  const session = await auth().catch(() => null)
  if (!session?.user?.id) {
    return Response.json(
      { error: "ログインが必要です", jobs: [] },
      { status: 401 },
    )
  }

  const { searchParams } = request.nextUrl
  // UUID でない cursor は無視する (そのまま where に渡すと P2023 で 500 になる)
  const rawCursor = searchParams.get("cursor")
  const cursor = isValidUuid(rawCursor) ? rawCursor : null

  let cursorRow: {
    displayPriority: number
    rankScore: number
    publishedAt: Date | null
  } | null = null
  if (cursor) {
    cursorRow = await prisma.job
      .findUnique({
        where: { id: cursor },
        select: { displayPriority: true, rankScore: true, publishedAt: true },
      })
      .catch(() => null)
  }

  // 写真の無い求人の背景にはマガジン記事のカバー写真を転用する
  const [jobs, imagePool] = await Promise.all([
    prisma.job.findMany({
      where: {
        status: "active",
        category: { in: [...CONSTRUCTION_CATEGORY_VALUES] },
        ...(cursor ? { id: { not: cursor } } : {}),
        ...(cursorRow
          ? {
              OR: [
                { displayPriority: { gt: cursorRow.displayPriority } },
                {
                  displayPriority: cursorRow.displayPriority,
                  rankScore: { lt: cursorRow.rankScore },
                },
                // 3 つのキーがすべて同じ求人は id で順序を決める。以前は
                // publishedAt が「より古い」ものだけを次ページにしていたため、
                // 同時刻に取り込まれた求人 (HW の一括取り込みで多発) のうち
                // ページの境目より後ろの分がどのページにも出てこなかった。
                // (publishedAt desc は NULL が先頭に並ぶ)
                ...(cursorRow.publishedAt
                  ? [
                      {
                        displayPriority: cursorRow.displayPriority,
                        rankScore: cursorRow.rankScore,
                        publishedAt: { lt: cursorRow.publishedAt },
                      },
                      {
                        displayPriority: cursorRow.displayPriority,
                        rankScore: cursorRow.rankScore,
                        publishedAt: cursorRow.publishedAt,
                        id: { gt: cursor! },
                      },
                    ]
                  : [
                      {
                        displayPriority: cursorRow.displayPriority,
                        rankScore: cursorRow.rankScore,
                        publishedAt: { not: null },
                      },
                      {
                        displayPriority: cursorRow.displayPriority,
                        rankScore: cursorRow.rankScore,
                        publishedAt: null,
                        id: { gt: cursor! },
                      },
                    ]),
              ],
            }
          : {}),
      },
      orderBy: buildPublicJobOrderBy("recommended"),
      take: PAGE_SIZE,
      select: {
        id: true,
        title: true,
        prefecture: true,
        city: true,
        salaryMin: true,
        salaryMax: true,
        salaryType: true,
        employmentType: true,
        category: true,
        tags: true,
        description: true,
        imageUrls: true,
        company: {
          select: { name: true, logoUrl: true, photos: true },
        },
      },
    }),
    getMagazineImagePool(),
  ])

  // お気に入り済みの求人のハートを最初から点灯させる (求職者のみ)
  const favoriteIds = isSeekerSession(session)
    ? new Set(
        (
          await prisma.jobFavorite
            .findMany({
              where: {
                userId: session.user.id,
                jobId: { in: jobs.map((j) => j.id) },
              },
              select: { jobId: true },
            })
            .catch(() => [])
        ).map((f) => f.jobId)
      )
    : new Set<string>()

  return Response.json({
    jobs: jobs.map((j) => ({
      id: j.id,
      title: j.title,
      prefecture: j.prefecture,
      city: j.city,
      salaryMin: j.salaryMin,
      salaryMax: j.salaryMax,
      salaryType: j.salaryType,
      employmentType: j.employmentType,
      category: j.category,
      tags: j.tags,
      description: j.description,
      companyName: j.company?.name ?? null,
      companyLogoUrl: j.company?.logoUrl ?? null,
      image:
        j.imageUrls?.[0] ??
        j.company?.photos?.[0] ??
        pickPoolImage(imagePool, j.id),
      isFavorite: favoriteIds.has(j.id),
    })),
  })
}
