import { describe, expect, it } from "vitest"
import { canonicalBaseUrl } from "@/lib/canonical-base-url"

describe("canonicalBaseUrl", () => {
  it("本番ドメインは www ありに揃える", () => {
    for (const v of [
      "https://genbacareer.jp",
      "https://genbacareer.jp/",
      "http://genbacareer.jp",
      "https://www.genbacareer.jp/",
    ]) {
      expect(canonicalBaseUrl(v)).toBe("https://www.genbacareer.jp")
    }
  })
  it("開発・プレビューの URL は変えない", () => {
    expect(canonicalBaseUrl("http://localhost:3000")).toBe("http://localhost:3000")
    expect(canonicalBaseUrl("https://x-genbacareer.vercel.app")).toBe("https://x-genbacareer.vercel.app")
  })
  it("未設定なら未設定のまま (各所の既定値を使う)", () => {
    expect(canonicalBaseUrl(undefined)).toBeUndefined()
    expect(canonicalBaseUrl("")).toBe("")
  })
})
