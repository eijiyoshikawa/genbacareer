import { describe, expect, it } from "vitest"
import { buildJobWhere, formatSearchLabel } from "@/lib/saved-searches"

describe("buildJobWhere", () => {
  it("ブロックした企業を除外する (企業未紐付けの求人は残す)", () => {
    const where = buildJobWhere({ blockedCompanyIds: ["c1"] })
    expect(where.AND).toContainEqual({
      OR: [{ companyId: null }, { companyId: { notIn: ["c1"] } }],
    })
  })

  it("月給の下限指定では年収・時給・日給の求人を混ぜない", () => {
    const where = buildJobWhere({ salaryMin: 300000 })
    expect(where.salaryMin).toEqual({ gte: 300000 })
    expect(where.AND).toContainEqual({
      OR: [{ salaryType: "monthly" }, { salaryType: null }],
    })
  })

  it("条件が無ければ AND を付けない", () => {
    expect(buildJobWhere({}).AND).toBeUndefined()
  })
})

describe("formatSearchLabel", () => {
  it("職種を内部コードではなく日本語で出す", () => {
    expect(formatSearchLabel({ prefecture: "東京都", category: "construction" })).toBe(
      "東京都 / 建築・躯体工事",
    )
  })
})
