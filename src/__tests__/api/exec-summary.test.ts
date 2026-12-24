// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { prisma } = vi.hoisted(() => ({
  prisma: {
    $queryRaw: vi.fn(),
    job: { groupBy: vi.fn(), count: vi.fn() },
    crawlerSyncCheckpoint: { findUnique: vi.fn() },
  },
}))
vi.mock("@/lib/db", () => ({ prisma }))

import { GET } from "@/app/api/exec-summary/route"
import { buildExecSummary, fiscalStartMonthFrom, resolvePeriod } from "@/lib/exec-summary"
import { LET_AGENCY_COMPANY_ID } from "@/lib/let-agency"
import { CONSTRUCTION_CATEGORY_VALUES } from "@/lib/categories"
import { middleware } from "@/middleware"
import { NextRequest } from "next/server"

// テスト専用の値 (本番の鍵とは無関係)
const KEY = "test-only-exec-summary-key-0123456789"
const URL_ = "https://www.genbacareer.jp/api/exec-summary?asOf=2026-12-09&fyStart=2026-10"

function req(key: string | null, url = URL_) {
  const headers = new Headers()
  if (key !== null) headers.set("x-exec-summary-key", key)
  return new Request(url, { headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv("EXEC_SUMMARY_KEY", KEY)
  vi.stubEnv("JINJI_PUBLIC_JOBS_KEY", "configured")
  vi.spyOn(console, "error").mockImplementation(() => {})
  // 1 回目 = applications、2 回目 = line_leads
  prisma.$queryRaw
    .mockResolvedValueOnce([
      { month: "2026-11", total: 4, let_total: 0 },
      { month: "2026-12", total: 2, let_total: 0 },
    ])
    .mockResolvedValueOnce([
      { month: "2026-10", total: 7, let_total: 0 },
      { month: "2026-11", total: 10, let_total: 1 },
      { month: "2026-12", total: 5, let_total: 3 },
    ])
  prisma.job.groupBy.mockResolvedValue([
    { category: "management", _count: 30 },
    { category: "construction", _count: 50 },
  ])
  prisma.job.count.mockResolvedValue(12)
  prisma.crawlerSyncCheckpoint.findUnique.mockResolvedValue({
    lastSyncedAt: new Date(Date.now() - 30 * 60 * 1000),
    lastCursor: JSON.stringify({ v: 1, fails: 0, alerting: false, alertAt: null, lastRunAt: null }),
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("GET /api/exec-summary の認証", () => {
  it("EXEC_SUMMARY_KEY が未設定なら 503", async () => {
    vi.stubEnv("EXEC_SUMMARY_KEY", "")
    const res = await GET(req(KEY))
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ ok: false, error: "EXEC_SUMMARY_KEY が未設定です" })
    expect(prisma.$queryRaw).not.toHaveBeenCalled()
  })

  it("鍵が無い・違う (長さが違う場合も) なら 401", async () => {
    for (const k of [null, "", "wrong", `${KEY}x`, KEY.slice(0, -1) + "X"]) {
      const res = await GET(req(k))
      expect(res.status).toBe(401)
      expect(await res.json()).toEqual({ ok: false, error: "unauthorized" })
      expect(res.headers.get("cache-control")).toBe("no-store")
    }
    expect(prisma.$queryRaw).not.toHaveBeenCalled()
  })

  it("集計に失敗したら 500 (中身は出さない)", async () => {
    prisma.job.count.mockRejectedValue(new Error("connection string postgres://secret"))
    const res = await GET(req(KEY))
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body).toEqual({ ok: false, error: "集計に失敗しました" })
  })
})

describe("GET /api/exec-summary の中身", () => {
  it("共通仕様の形で件数を返す", async () => {
    const res = await GET(req(KEY))
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    const body = await res.json()
    expect(body).toMatchObject({
      ok: true,
      system: "genbacareer",
      label: "ゲンバキャリア",
      asOf: "2026-12-09",
      fyStart: "2026-10",
      headline: { key: "applications", unit: "count", fytd: 28, month: 7, prevMonth: 14 },
    })
    expect(body.monthly).toEqual([
      { month: "2026-10", values: { applications: 7, siteApplications: 0, lineLeads: 7, letApplications: 0 } },
      { month: "2026-11", values: { applications: 14, siteApplications: 4, lineLeads: 10, letApplications: 1 } },
      { month: "2026-12", values: { applications: 7, siteApplications: 2, lineLeads: 5, letApplications: 3 } },
    ])
    const kpi = Object.fromEntries(body.kpis.map((k: { key: string }) => [k.key, k]))
    expect(kpi.applications_month).toMatchObject({ value: 7, prev: 14 })
    expect(kpi.let_applications_month).toMatchObject({ value: 3, prev: 1 })
    expect(kpi.active_jobs.value).toBe(80)
    expect(kpi.let_active_jobs.value).toBe(12)
    expect(kpi.let_active_jobs.note).toMatch(/^最後の取り込み成功: \d{4}年/)
    expect(body.breakdown[0].items).toEqual([
      { label: "建築・躯体工事", value: 50 },
      { label: "施工管理・現場監督", value: 30 },
    ])
    expect(body.letJobsImport).toMatchObject({ configured: true, consecutiveFailures: 0 })
    expect(body.alerts).toEqual([])
    // 数値は全部整数
    for (const k of body.kpis) expect(Number.isInteger(k.value)).toBe(true)
  })

  it("掲載中の求人は建設の 8 職種だけ、紹介求人は掲載元の企業で数える", async () => {
    await GET(req(KEY))
    const where = prisma.job.groupBy.mock.calls[0][0].where
    expect(where).toEqual({ status: "active", category: { in: [...CONSTRUCTION_CATEGORY_VALUES] } })
    expect(prisma.job.count.mock.calls[0][0].where).toMatchObject({ companyId: LET_AGENCY_COMPANY_ID })
  })

  it("LINE は友だち追加・配信停止だけの行 (follower) を応募に数えない", async () => {
    await GET(req(KEY))
    const sqls = prisma.$queryRaw.mock.calls.map((call: unknown[]) =>
      (call[0] as { strings: string[] }).strings.join("?")
    )
    const lineSql = sqls.find((s: string) => s.includes(`"line_leads"`))
    const siteSql = sqls.find((s: string) => s.includes(`"applications"`))
    expect(lineSql).toContain(`x."status" <> 'follower'`)
    expect(siteSql).not.toContain("follower")
  })

  it("応募者の個人情報や紹介先の企業名の列を読まない", async () => {
    await GET(req(KEY))
    for (const call of prisma.$queryRaw.mock.calls) {
      const sql = (call[0] as { strings: string[] }).strings.join("?")
      expect(sql).not.toMatch(/name|phone|email|address/i)
    }
  })
})

describe("buildExecSummary の注意 (alerts)", () => {
  const base = {
    asOf: "2026-12-09",
    fyStart: "2026-10",
    generatedAt: "2026-12-08T22:00:00.000Z",
    counts: new Map(),
    activeJobsByCategory: [],
    letActiveJobs: 0,
    now: new Date("2026-12-09T06:00:00.000Z"),
  }
  it("3 回続けて失敗していれば risk", () => {
    const s = buildExecSummary({
      ...base,
      letImport: { configured: true, lastSuccessAt: new Date("2026-12-09T02:20:00Z"), consecutiveFailures: 3 },
    })
    expect(s.alerts).toEqual([{ level: "risk", text: "紹介求人の取り込みが 3 回続けて失敗しています" }])
  })
  it("最後の成功が 3 時間より前なら warn (cron が止まった場合も)", () => {
    const s = buildExecSummary({
      ...base,
      letImport: { configured: true, lastSuccessAt: new Date("2026-12-09T02:20:00Z"), consecutiveFailures: 0 },
    })
    expect(s.alerts[0]).toEqual({ level: "warn", text: "紹介求人の取り込みが 2026年12月9日 11:20 から成功していません" })
  })
  it("未設定なら info。データが無くても headline は必ず返す", () => {
    const s = buildExecSummary({ ...base, letImport: { configured: false, lastSuccessAt: null, consecutiveFailures: 0 } })
    expect(s.alerts[0].level).toBe("info")
    expect(s.headline).toEqual({ key: "applications", label: "応募数（サイト＋LINE）", unit: "count", fytd: 0, month: 0, prevMonth: 0 })
    expect(s.monthly.map((m) => m.month)).toEqual(["2026-10", "2026-11", "2026-12"])
  })
})

describe("resolvePeriod", () => {
  const now = new Date("2026-12-09T03:00:00Z")
  it("省略時は今日 (JST) と、10 月始まりの年度", () => {
    expect(resolvePeriod(new URLSearchParams(), now, 10)).toEqual({ asOf: "2026-12-09", fyStart: "2026-10" })
    expect(resolvePeriod(new URLSearchParams("asOf=2026-09-30"), now, 10)).toEqual({ asOf: "2026-09-30", fyStart: "2025-10" })
  })
  it("暦にない日付・月は既定に戻す (500 にしない)", () => {
    expect(resolvePeriod(new URLSearchParams("asOf=2026-13-01"), now, 10)).toEqual({ asOf: "2026-12-09", fyStart: "2026-10" })
    expect(resolvePeriod(new URLSearchParams("asOf=2026-02-31"), now, 10)).toEqual({ asOf: "2026-12-09", fyStart: "2026-10" })
    expect(resolvePeriod(new URLSearchParams("asOf=2026-11-30&fyStart=2026-00"), now, 10)).toEqual({ asOf: "2026-11-30", fyStart: "2026-10" })
  })
  it("24 か月より前の fyStart は既定に戻す (当月が monthly から落ちないように)", () => {
    expect(resolvePeriod(new URLSearchParams("asOf=2026-12-09&fyStart=2020-01"), now, 10)).toEqual({ asOf: "2026-12-09", fyStart: "2026-10" })
    expect(resolvePeriod(new URLSearchParams("asOf=2026-12-09&fyStart=2025-01"), now, 10)).toEqual({ asOf: "2026-12-09", fyStart: "2025-01" })
    expect(resolvePeriod(new URLSearchParams("asOf=2026-12-09&fyStart=2024-12"), now, 10)).toEqual({ asOf: "2026-12-09", fyStart: "2026-10" })
  })

  it("期首月の設定が 1〜12 の整数でなければ 10 月に戻す", () => {
    expect(fiscalStartMonthFrom("4")).toBe(4)
    expect(fiscalStartMonthFrom("13")).toBe(10)
    expect(fiscalStartMonthFrom("4.5")).toBe(10)
    expect(fiscalStartMonthFrom(undefined)).toBe(10)
    expect(resolvePeriod(new URLSearchParams("asOf=2026-12-09"), now, 13)).toEqual({ asOf: "2026-12-09", fyStart: "2026-10" })
  })

  it("おかしな値・asOf より後の fyStart は既定に戻す", () => {
    expect(resolvePeriod(new URLSearchParams("asOf=x&fyStart=2027-01"), now, 10)).toEqual({ asOf: "2026-12-09", fyStart: "2026-10" })
  })
})

describe("middleware", () => {
  it("/api/exec-summary は UA の判定・正規ホストへの転送で止めない", () => {
    vi.stubEnv("VERCEL_ENV", "production")
    const r1 = middleware(new NextRequest("https://www.genbacareer.jp/api/exec-summary", { headers: { "user-agent": "node" } }))
    expect(r1.status).not.toBe(403)
    const r2 = middleware(new NextRequest("https://genbacareer.jp/api/exec-summary", { headers: {} }))
    expect(r2.status).not.toBe(301)
    expect(r2.status).not.toBe(403)
  })
})
