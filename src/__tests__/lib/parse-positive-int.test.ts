import { describe, expect, it } from "vitest"
import { parsePositiveInt } from "@/lib/utils"

describe("parsePositiveInt", () => {
  it("parses valid positive integers", () => {
    expect(parsePositiveInt("3", 1)).toBe(3)
    expect(parsePositiveInt(["5", "9"], 1)).toBe(5)
  })
  it("falls back on NaN / empty / zero / negative", () => {
    expect(parsePositiveInt("abc", 1)).toBe(1)
    expect(parsePositiveInt("", 1)).toBe(1)
    expect(parsePositiveInt(null, 20)).toBe(20)
    expect(parsePositiveInt(undefined, 20)).toBe(20)
    expect(parsePositiveInt("0", 1)).toBe(1)
    expect(parsePositiveInt("-4", 1)).toBe(1)
  })
  it("never returns a non-integer (Prisma skip/take safety)", () => {
    expect(parsePositiveInt("1.5", 1)).toBe(1)
    expect(Number.isInteger(parsePositiveInt("2.9", 1))).toBe(true)
  })
  it("caps at max", () => {
    expect(parsePositiveInt("999", 20, 50)).toBe(50)
    expect(parsePositiveInt("99999999", 1)).toBe(10_000)
  })
})
