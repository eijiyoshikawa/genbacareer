import { describe, it, expect, vi } from "vitest"
import type { PrismaClient } from "@prisma/client"
import { rescreenActiveJobs } from "@/lib/crawler/rescreen"

type FakeJob = {
  id: string
  source: string
  status: string
  title: string
  description: string | null
  occupationCategoryName: string | null
  category: string
}

type FakeBlocklistRule = { id: string; keyword: string; scope: string }

/**
 * rescreenActiveJobs が使う prisma.job.findMany / updateMany と
 * prisma.blocklist.findMany をインメモリ配列で再現するフェイク。
 */
function makeFakePrisma(rows: FakeJob[], blocklist: FakeBlocklistRule[] = []) {
  const prisma = {
    blocklist: {
      findMany: vi.fn(async () => blocklist),
    },
    job: {
      findMany: vi.fn(
        async (args: {
          where: { source: string; status: string; id?: { gt: string } }
          take: number
        }) => {
          const after = args.where.id?.gt
          return rows
            .filter(
              (r) =>
                r.source === args.where.source &&
                r.status === args.where.status &&
                (!after || r.id > after)
            )
            .sort((a, b) => (a.id < b.id ? -1 : 1))
            .slice(0, args.take)
            .map((r) => ({
              id: r.id,
              title: r.title,
              description: r.description,
              occupationCategoryName: r.occupationCategoryName,
              category: r.category,
              company: null,
            }))
        }
      ),
      updateMany: vi.fn(
        async (args: {
          where: { id: { in: string[] } }
          data: { status?: string; category?: string }
        }) => {
          let count = 0
          for (const r of rows) {
            if (args.where.id.in.includes(r.id)) {
              Object.assign(r, args.data)
              count++
            }
          }
          return { count }
        }
      ),
    },
  }
  return prisma as unknown as PrismaClient
}

function job(partial: Partial<FakeJob> & { id: string; title: string }): FakeJob {
  return {
    source: "hellowork",
    status: "active",
    description: null,
    occupationCategoryName: null,
    category: "construction",
    ...partial,
  }
}

describe("rescreenActiveJobs", () => {
  it("closes jobs that no longer match construction rules", async () => {
    const rows: FakeJob[] = [
      // 建設求人: そのまま残る
      job({ id: "a1", title: "型枠大工募集", category: "construction" }),
      // 過去の緩いルールで driver として取り込まれた一般運送求人: closed になる
      job({
        id: "a2",
        title: "4tトラックドライバー",
        description: "食品を店舗へ配送します",
        category: "driver",
      }),
      // 警備求人（ルール強化で除外対象になった）: closed になる
      job({
        id: "a3",
        title: "交通誘導警備員",
        description: "建設現場での交通誘導",
        category: "other",
      }),
      // カテゴリが現行ルールと異なる求人: 付け替えられる
      job({ id: "a4", title: "解体現場の躯体作業", category: "construction" }),
    ]
    const prisma = makeFakePrisma(rows)

    const stats = await rescreenActiveJobs(prisma, { batchSize: 100 })

    expect(stats.finished).toBe(true)
    expect(stats.scanned).toBe(4)
    expect(stats.closed).toBe(2)
    expect(stats.recategorized).toBe(1)

    expect(rows.find((r) => r.id === "a1")?.status).toBe("active")
    expect(rows.find((r) => r.id === "a2")?.status).toBe("closed")
    expect(rows.find((r) => r.id === "a3")?.status).toBe("closed")
    expect(rows.find((r) => r.id === "a4")?.status).toBe("active")
    expect(rows.find((r) => r.id === "a4")?.category).toBe("demolition")
  })

  it("paginates with id cursor across batches", async () => {
    // batchSize の下限 (100) を跨ぐ 250 件で、カーソル分割されても全件なめることを確認
    const rows: FakeJob[] = []
    for (let i = 0; i < 250; i++) {
      const id = `j${String(i).padStart(4, "0")}`
      // 3 件に 1 件を非建設（一般配送）にする
      if (i % 3 === 0) {
        rows.push(
          job({
            id,
            title: "ルート配送ドライバー",
            description: "雑貨の店舗配送",
            category: "driver",
          })
        )
      } else {
        rows.push(job({ id, title: "土木作業員募集", category: "civil" }))
      }
    }
    const prisma = makeFakePrisma(rows)

    const stats = await rescreenActiveJobs(prisma, { batchSize: 100 })

    expect(stats.finished).toBe(true)
    expect(stats.scanned).toBe(250)
    expect(stats.closed).toBe(84) // ceil(250 / 3)
    expect(rows.filter((r) => r.status === "closed")).toHaveLength(84)
    expect(
      rows.filter((r) => r.status === "active" && r.category === "civil")
    ).toHaveLength(166)
  })

  it("closes jobs matching admin blocklist keywords", async () => {
    const rows: FakeJob[] = [
      // 建設求人だが運営の除外キーワードに一致 → closed
      job({ id: "b1", title: "型枠大工募集（株式会社ダミー建設）" }),
      // 一致しない建設求人 → active のまま
      job({ id: "b2", title: "鉄筋工募集" }),
    ]
    const prisma = makeFakePrisma(rows, [
      { id: "r1", keyword: "ダミー建設", scope: "title" },
    ])

    const stats = await rescreenActiveJobs(prisma, { batchSize: 100 })

    expect(stats.closed).toBe(1)
    expect(rows.find((r) => r.id === "b1")?.status).toBe("closed")
    expect(rows.find((r) => r.id === "b2")?.status).toBe("active")
  })

  it("ignores non-hellowork jobs", async () => {
    const rows: FakeJob[] = [
      // 企業が直接掲載した求人は source が違うので対象外
      job({
        id: "d1",
        title: "ルート配送ドライバー",
        source: "direct",
        category: "driver",
      }),
    ]
    const prisma = makeFakePrisma(rows)

    const stats = await rescreenActiveJobs(prisma, { batchSize: 100 })

    expect(stats.scanned).toBe(0)
    expect(stats.closed).toBe(0)
    expect(rows[0].status).toBe("active")
  })
})
