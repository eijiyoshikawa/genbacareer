import { describe, expect, it } from "vitest"
import { checkRateLimit, refundRateLimit } from "@/lib/rate-limit"

describe("refundRateLimit", () => {
  it("成功した試行を差し引くと、成功だけなら何回でも通る", () => {
    const key = `test-refund:${Math.random()}`
    for (let i = 0; i < 30; i++) {
      expect(checkRateLimit({ key, limit: 3, windowMs: 60_000 }).allowed).toBe(true)
      refundRateLimit(key)
    }
  })

  it("差し引かない (失敗した) 試行は上限で止まる", () => {
    const key = `test-norefund:${Math.random()}`
    for (let i = 0; i < 3; i++) expect(checkRateLimit({ key, limit: 3, windowMs: 60_000 }).allowed).toBe(true)
    expect(checkRateLimit({ key, limit: 3, windowMs: 60_000 }).allowed).toBe(false)
  })
})
