import { describe, it, expect } from "vitest"
import { fromJstInputValue, jstDate, jstDateTime, toJstInputValue } from "@/lib/jst"

describe("jst", () => {
  // 日本時間 12/30 05:30 = UTC 12/29 20:30。UTC のまま出すと前日になる時刻
  const d = new Date("2026-12-29T20:30:00Z")

  it("日本時間の日付・時刻で出す", () => {
    expect(jstDateTime(d)).toBe("2026-12-30 05:30")
    expect(jstDate(d)).toBe("2026-12-30")
  })

  it("datetime-local の値と往復しても時刻が変わらない", () => {
    expect(toJstInputValue(d)).toBe("2026-12-30T05:30")
    expect(fromJstInputValue("2026-12-30T05:30")).toBe(d.toISOString())
    expect(fromJstInputValue("2026-12-30T05:30:00")).toBe(d.toISOString())
  })
})
