// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  executeRaw: vi.fn(),
  createEvent: vi.fn(),
  pressure: false,
}))

vi.mock("@/lib/db", () => ({
  prisma: {
    article: { findFirst: mocks.findFirst },
    $executeRaw: mocks.executeRaw,
    analyticsEvent: { create: mocks.createEvent },
  },
  isDbUnderPressure: () => mocks.pressure,
  noteDbError: () => false,
}))
vi.mock("@/lib/session-id", () => ({ getSessionIdIfExists: async () => null }))

import { type NextRequest } from "next/server"
import { POST } from "@/app/api/journal/[slug]/view/route"

const BROWSER = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1"
function view(ip: string, slug = "guide", ua = BROWSER) {
  const request = new Request(`https://www.genbacareer.jp/api/journal/${slug}/view`, {
    method: "POST",
    headers: { "x-forwarded-for": ip, "user-agent": ua },
  }) as unknown as NextRequest
  return POST(request, { params: Promise.resolve({ slug }) })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.pressure = false
  mocks.findFirst.mockResolvedValue({ id: "a1", slug: "guide", category: "career", subcategory: null })
  mocks.executeRaw.mockResolvedValue(1)
  mocks.createEvent.mockResolvedValue({})
})

describe("POST /api/journal/[slug]/view", () => {
  it("閲覧数を加算して view_article を記録し、同じ人の再読込は数えない", async () => {
    expect(await (await view("10.0.0.1")).json()).toEqual({ ok: true, recorded: true })
    expect(await (await view("10.0.0.1")).json()).toEqual({ ok: true, recorded: false })
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1)
    expect(mocks.createEvent.mock.calls[0][0].data.name).toBe("view_article")
  })

  it("bot と接続枯渇中は DB に触れない", async () => {
    await view("10.0.0.2", "guide", "Mozilla/5.0 (compatible; Googlebot/2.1)")
    mocks.pressure = true
    await view("10.0.0.3")
    expect(mocks.findFirst).not.toHaveBeenCalled()
  })

  it("無い記事は 404、DB エラーでも 500 にしない", async () => {
    mocks.findFirst.mockResolvedValueOnce(null)
    expect((await view("10.0.0.4")).status).toBe(404)
    mocks.findFirst.mockRejectedValueOnce(new Error("db down"))
    expect((await view("10.0.0.5")).status).toBe(200)
  })
})
