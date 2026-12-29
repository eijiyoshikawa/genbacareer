import { describe, it, expect, vi, beforeEach } from "vitest"
import type { NextRequest } from "next/server"

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }))
vi.mock("@/lib/db", () => ({ prisma: { application: { findMany } } }))
vi.mock("@/lib/auth", () => ({
  auth: async () => ({ user: { id: "u", role: "company_admin", companyId: "c" } }),
}))
vi.mock("@/lib/company-auth", () => ({ getSuspendedCompanyError: async () => null }))

import { GET } from "@/app/api/company/applications/export/route"
import { GET as GET_ATS } from "@/app/api/company/applications/export-ats/route"

const req = (path: string) => new Request(`http://localhost${path}`) as unknown as NextRequest

describe("応募者の書き出し", () => {
  beforeEach(() => {
    findMany.mockReset().mockResolvedValue([
      {
        id: "a1",
        createdAt: new Date("2026-12-29T20:30:00Z"),
        status: "withdrawn",
        message: null,
        internalNotes: null,
        interviewAt: new Date("2027-01-05T05:00:00Z"),
        interviewVenue: null,
        job: { id: "j1", title: "鳶工" },
        user: { name: "山田", email: "y@example.com", phone: null, prefecture: null, city: null },
      },
    ])
  })

  it("応募日時・面接日時を日本時間で出す", async () => {
    const csv = await (await GET(req("/x"))).text()
    expect(csv).toContain("2026-12-30 05:30")
    expect(csv).toContain("2027-01-05 14:00")
  })

  it("応募取り消しで絞り込める (以前は全員分が出ていた)", async () => {
    await GET(req("/x?status=withdrawn"))
    await GET_ATS(req("/x?status=withdrawn&format=csv"))
    for (const [arg] of findMany.mock.calls) {
      expect(arg.where).toMatchObject({ companyId: "c", status: "withdrawn" })
    }
    expect(findMany).toHaveBeenCalledTimes(2)
  })
})
