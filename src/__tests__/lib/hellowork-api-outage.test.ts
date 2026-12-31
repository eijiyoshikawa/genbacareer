import { describe, expect, it, vi } from "vitest"
import type { PrismaClient } from "@prisma/client"
import { isApiReturningNothing } from "@/lib/crawler/rotation-planner"

function fakePrisma(other: { dataId: string } | null) {
  return {
    importProgress: { findFirst: vi.fn(async () => other) },
  } as unknown as PrismaClient
}

describe("isApiReturningNothing", () => {
  it("取得できていた dataId は page 1 で確かめ、取れれば本当の末尾とみなす", async () => {
    const fetchPage = vi.fn(async () => [{}])
    const r = await isApiReturningNothing(fakePrisma(null), {
      dataId: "M113",
      lastPage: 7,
      fetchPage,
    })
    expect(r).toBe(false)
    expect(fetchPage).toHaveBeenCalledWith("M113", 1)
  })

  it("途中で API が止まり page 1 も空なら、末尾とみなさない", async () => {
    const r = await isApiReturningNothing(fakePrisma(null), {
      dataId: "M113",
      lastPage: 7,
      fetchPage: async () => [],
    })
    expect(r).toBe(true)
  })

  it("page 1 から空なら、データのある別の dataId で確かめる", async () => {
    const fetchPage = vi.fn(async (id: string) => (id === "M127" ? [{}] : []))
    const params = { dataId: "M300", lastPage: 0, fetchPage }
    // 別の dataId は取れる = M300 は本当に 0 件 (完了にして巡回を進める)
    expect(await isApiReturningNothing(fakePrisma({ dataId: "M127" }), params)).toBe(false)
    expect(fetchPage).toHaveBeenCalledWith("M127", 1)
    // 別の dataId も空 = API の停止
    expect(await isApiReturningNothing(fakePrisma({ dataId: "M114" }), params)).toBe(true)
  })

  it("比べる dataId が無ければ従来どおり完了とみなす", async () => {
    const fetchPage = vi.fn(async () => [])
    expect(
      await isApiReturningNothing(fakePrisma(null), { dataId: "M100", lastPage: 0, fetchPage })
    ).toBe(false)
    expect(fetchPage).not.toHaveBeenCalled()
  })
})
