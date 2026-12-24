import { describe, expect, it } from "vitest"
import { formatManYen } from "@/lib/salary-format"

describe("formatManYen", () => {
  it("切りのよい金額は整数で出す", () => {
    expect(formatManYen(250000)).toBe("25")
    expect(formatManYen(3000000)).toBe("300")
  })

  it("端数は四捨五入せず 0.1 万円単位で切り捨てる", () => {
    expect(formatManYen(185000)).toBe("18.5")
    expect(formatManYen(255000)).toBe("25.5")
    expect(formatManYen(199999)).toBe("19.9")
    expect(formatManYen(180500)).toBe("18")
  })
})
