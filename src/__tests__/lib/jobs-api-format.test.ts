import { describe, expect, it } from "vitest"
import { employmentTypeLabel, formatSalaryRange, salaryTypeLabel } from "@/lib/jobs-api/format"

describe("公共求人の表示 (jobs-api/format)", () => {
  it("給与に給与形態の単位を付ける", () => {
    expect(formatSalaryRange({ display: null, min: 1200, max: 1500, type: "hourly" })).toBe("時給 ￥1,200 〜 ￥1,500")
    expect(formatSalaryRange({ display: null, min: 3_000_000, max: null, type: "annual" })).toBe("年収 ￥3,000,000")
    expect(formatSalaryRange({ display: null, min: 250_000, max: 250_000, type: "monthly" })).toBe("月給 ￥250,000")
  })

  it("形態が不明・表示文字列ありはそのまま", () => {
    expect(formatSalaryRange({ display: null, min: 250_000, max: null, type: null })).toBe("￥250,000")
    expect(formatSalaryRange({ display: "月給 25万円〜", min: 1, max: 2, type: "monthly" })).toBe("月給 25万円〜")
    expect(formatSalaryRange({ display: null, min: null, max: null, type: "monthly" })).toBeNull()
  })

  it("DB のコードを日本語にする", () => {
    expect(salaryTypeLabel("hourly")).toBe("時給")
    expect(salaryTypeLabel(null)).toBeNull()
    expect(employmentTypeLabel("full_time")).toBe("フルタイム")
    expect(employmentTypeLabel("その他")).toBe("その他")
  })
})
