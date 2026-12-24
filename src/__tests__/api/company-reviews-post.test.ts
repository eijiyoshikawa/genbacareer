import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

/**
 * POST /api/companies/[id]/reviews
 * - 自社の社員アカウントからは投稿させない
 * - user_id には求職者 (users) の id だけを入れる (企業担当者・運営の id を入れない)
 */

const COMPANY_ID = "11111111-1111-4111-8111-111111111111"
const OTHER_COMPANY_ID = "22222222-2222-4222-8222-222222222222"
const SEEKER_ID = "33333333-3333-4333-8333-333333333333"
const STAFF_ID = "44444444-4444-4444-8444-444444444444"

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  create: vi.fn(),
  findUnique: vi.fn(),
}))

vi.mock("@/lib/auth", () => ({ auth: mocks.auth }))
vi.mock("@/lib/db", () => ({
  prisma: {
    company: { findUnique: mocks.findUnique },
    companyReview: { create: mocks.create },
  },
}))
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: () => ({ allowed: true }),
  getClientIp: () => "203.0.113.1",
  rateLimitResponse: () => new Response(null, { status: 429 }),
}))

import { POST } from "@/app/api/companies/[id]/reviews/route"

function post(companyId: string) {
  const req = new NextRequest(`https://www.genbacareer.jp/api/companies/${companyId}/reviews`, {
    method: "POST",
    body: JSON.stringify({ employmentStatus: "former", rating: 4 }),
  })
  return POST(req, { params: Promise.resolve({ id: companyId }) })
}

beforeEach(() => {
  mocks.auth.mockReset()
  mocks.create.mockReset().mockResolvedValue({})
  mocks.findUnique.mockReset().mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve({ id: where.id })
  )
})

describe("POST /api/companies/[id]/reviews", () => {
  it("求職者の投稿は user_id に求職者の id を入れる", async () => {
    mocks.auth.mockResolvedValue({ user: { id: SEEKER_ID, role: "seeker" } })
    const res = await post(COMPANY_ID)
    expect(res.status).toBe(201)
    expect(mocks.create.mock.calls[0][0].data.userId).toBe(SEEKER_ID)
  })

  it("自社の社員アカウントからの投稿は 403 で保存しない", async () => {
    mocks.auth.mockResolvedValue({ user: { id: STAFF_ID, role: "company_admin", companyId: COMPANY_ID } })
    const res = await post(COMPANY_ID)
    expect(res.status).toBe(403)
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it("他社の企業担当者の投稿は匿名扱い (company_users の id を user_id に入れない)", async () => {
    mocks.auth.mockResolvedValue({ user: { id: STAFF_ID, role: "company_admin", companyId: OTHER_COMPANY_ID } })
    const res = await post(COMPANY_ID)
    expect(res.status).toBe(201)
    expect(mocks.create.mock.calls[0][0].data.userId).toBeNull()
  })

  it("未ログイン・運営は匿名扱い", async () => {
    mocks.auth.mockResolvedValue(null)
    expect((await post(COMPANY_ID)).status).toBe(201)
    mocks.auth.mockResolvedValue({ user: { id: "admin", role: "admin" } })
    expect((await post(COMPANY_ID)).status).toBe(201)
    expect(mocks.create.mock.calls.map((c) => c[0].data.userId)).toEqual([null, null])
  })
})
