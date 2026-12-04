import { describe, it, expect, vi, beforeEach } from "vitest"
import type { NextRequest } from "next/server"

/**
 * POST /api/company/jobs/suggest の回数制限。
 *
 * 回帰テスト: 以前は回数の上限が無く、ログイン済みの企業アカウントから
 * 料金のかかる AI API をいくらでも呼び出せた。
 */

const mocks = vi.hoisted(() => ({
  companyId: "company-a",
  generateTitleSuggestions: vi.fn(async () => ["案1", "案2", "案3"]),
  generateDescriptionDraft: vi.fn(async () => "仕事内容の下書き"),
}))

vi.mock("@/lib/company-auth", () => ({
  requireCompanyAuth: vi.fn(async () => ({ companyId: mocks.companyId })),
  isCompanyAuthError: () => false,
}))

vi.mock("@/lib/ai-job-suggest", () => ({
  generateTitleSuggestions: mocks.generateTitleSuggestions,
  generateDescriptionDraft: mocks.generateDescriptionDraft,
  isAiSuggestConfigured: () => true,
}))

import { POST } from "@/app/api/company/jobs/suggest/route"

function titleRequest(overrides: Record<string, unknown> = {}): NextRequest {
  return new Request("https://www.genbacareer.jp/api/company/jobs/suggest", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "title",
      category: "construction",
      prefecture: "大阪府",
      ...overrides,
    }),
  }) as unknown as NextRequest
}

describe("POST /api/company/jobs/suggest の回数制限", () => {
  beforeEach(() => {
    mocks.generateTitleSuggestions.mockClear()
    mocks.generateDescriptionDraft.mockClear()
  })

  it("同じ企業の 31 回目は 429 を返し、AI API を呼ばない", async () => {
    mocks.companyId = "company-limit-test"

    for (let i = 0; i < 30; i++) {
      const res = await POST(titleRequest())
      expect(res.status).toBe(200)
    }
    expect(mocks.generateTitleSuggestions).toHaveBeenCalledTimes(30)

    const blocked = await POST(titleRequest())
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get("Retry-After")).toBeTruthy()
    expect(mocks.generateTitleSuggestions).toHaveBeenCalledTimes(30)

    // ほかの企業は影響を受けない
    mocks.companyId = "company-other"
    const other = await POST(titleRequest())
    expect(other.status).toBe(200)
  })

  it("入力に誤りがあるリクエストは回数に数えない", async () => {
    mocks.companyId = "company-invalid-input"

    for (let i = 0; i < 40; i++) {
      const res = await POST(titleRequest({ category: "" }))
      expect(res.status).toBe(400)
    }
    const res = await POST(titleRequest())
    expect(res.status).toBe(200)
  })

  it("極端に長い入力は AI に渡さない", async () => {
    mocks.companyId = "company-long-input"

    const tooManyTags = await POST(
      titleRequest({ tags: Array.from({ length: 51 }, (_, i) => `タグ${i}`) })
    )
    expect(tooManyTags.status).toBe(400)

    const tooLongTag = await POST(titleRequest({ tags: ["あ".repeat(501)] }))
    expect(tooLongTag.status).toBe(400)

    expect(mocks.generateTitleSuggestions).not.toHaveBeenCalled()
  })
})
