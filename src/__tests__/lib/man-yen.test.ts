import { describe, it, expect } from "vitest"
import { formatManYen } from "@/lib/man-yen"

describe("formatManYen", () => {
  it("0.1 万円単位で切り捨て、実際より高く見せない", () => {
    expect(formatManYen(200_000)).toBe("20")
    expect(formatManYen(255_000)).toBe("25.5")
    expect(formatManYen(195_000)).toBe("19.5")
    expect(formatManYen(259_999)).toBe("25.9")
    expect(formatManYen(3_000_000)).toBe("300")
    expect(formatManYen(10_000)).toBe("1")
  })
})
