import { beforeEach, describe, expect, it, vi } from "vitest"

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }))
vi.mock("@/lib/db", () => ({ prisma: { lineLead: { findMany } } }))

import { SEGMENT_MAX_ROWS, countSegment, resolveSegment } from "@/lib/segment"

const lead = (id: string, lineUserId: string | null) => ({
  id,
  name: "",
  phone: "",
  email: "",
  status: "line_added",
  lineUserId,
  jobId: null,
})

describe("segment", () => {
  beforeEach(() => findMany.mockReset())

  it("配信停止の一覧を取得できないときは、配信先を返さずに失敗する", async () => {
    findMany.mockRejectedValueOnce(new Error("db down"))
    await expect(resolveSegment({ lineBound: true })).rejects.toThrow("db down")
    expect(findMany).toHaveBeenCalledTimes(1)
  })

  it("配信停止した LINE アカウントを、別の応募の行も含めて除外する", async () => {
    findMany.mockResolvedValueOnce([{ lineUserId: "U1" }]).mockResolvedValueOnce([])
    await resolveSegment({})
    expect(findMany.mock.calls[1][0].where.AND).toEqual([
      { OR: [{ lineUserId: null }, { lineUserId: { notIn: ["U1"] } }] },
    ])
  })

  it("配信できる件数は応募の行数ではなく人数で数える", async () => {
    findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([lead("a", "U1"), lead("b", "U1"), lead("c", "U2"), lead("d", null)])
    expect(await countSegment({})).toEqual({ total: 4, bound: 2 })
  })

  it("配信先を取得できないときは 0 人とみなさずに失敗する", async () => {
    findMany.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("db down"))
    await expect(resolveSegment({ lineBound: true })).rejects.toThrow("db down")
  })

  it("予定数と実際の配信で同じ上限を使う", async () => {
    findMany.mockResolvedValue([])
    await countSegment({ lineBound: true })
    await resolveSegment({ lineBound: true })
    expect(findMany.mock.calls[1][0].take).toBe(SEGMENT_MAX_ROWS)
    expect(findMany.mock.calls[3][0].take).toBe(SEGMENT_MAX_ROWS)
  })
})
