import { describe, it, expect } from "vitest"
import { formatFeedSalary } from "./format-feed-salary"

const f = (
  salaryMin: number | null,
  salaryMax: number | null,
  salaryType: string | null
) => formatFeedSalary({ salaryMin, salaryMax, salaryType })

describe("formatFeedSalary", () => {
  it("日給を月給として表示しない", () => {
    expect(f(15000, 20000, "daily")).toBe("15,000〜20,000 円/日")
  })
  it("時給・月給・年収・形態不明", () => {
    expect(f(1200, null, "hourly")).toBe("1,200 円/時〜")
    expect(f(250000, 250000, "monthly")).toBe("250,000 円/月")
    expect(f(3_456_789, 5_000_000, "annual")).toBe("345.6〜500 万円/年")
    expect(f(250000, null, null)).toBe("250,000 円/月〜")
  })
  it("上限だけの求人を応相談にしない", () => {
    expect(f(null, 300000, "monthly")).toBe("〜300,000 円/月")
    expect(f(null, null, "monthly")).toBe("応相談")
  })
})
