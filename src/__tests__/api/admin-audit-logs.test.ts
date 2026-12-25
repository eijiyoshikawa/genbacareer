import { describe, it, expect, vi, beforeEach } from "vitest"

/**
 * 運営 (admin) のお金に関わる操作が監査ログに残ること。
 *
 * 回帰テスト: 以前は成果報酬単価の変更・請求の状態変更・掲載プランの変更などに
 * 記録が無く、請求額の食い違いをあとから追えなかった。
 */

const JOB_ID = "11111111-2222-4333-8444-555555555555"
const COMPANY_ID = "66666666-7777-4888-9999-aaaaaaaaaaaa"

const mocks = vi.hoisted(() => ({
  session: {
    user: { id: "admin-1", email: "admin@example.com", role: "admin" },
  } as { user: { id: string; email: string; role: string } } | null,
  logAudit: vi.fn(async () => undefined),
  job: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  billingEvent: {
    findUnique: vi.fn(),
    update: vi.fn(async () => ({})),
    updateMany: vi.fn(async () => ({ count: 1 })),
  },
  company: {
    findUnique: vi.fn(),
    update: vi.fn(async () => ({})),
  },
  hiringBonus: {
    findUnique: vi.fn(),
    update: vi.fn(async () => ({})),
  },
  earlyResignation: {
    findUnique: vi.fn(),
    updateMany: vi.fn(async () => ({ count: 1 })),
  },
}))

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => mocks.session),
}))

vi.mock("@/lib/audit-log", () => ({
  logAudit: mocks.logAudit,
  buildActorFromSession: vi.fn(async () => ({
    actorType: "admin",
    actorId: "admin-1",
    actorEmail: "admin@example.com",
  })),
}))

vi.mock("@/lib/db", () => ({
  prisma: {
    job: mocks.job,
    billingEvent: mocks.billingEvent,
    company: mocks.company,
    hiringBonus: mocks.hiringBonus,
    earlyResignation: mocks.earlyResignation,
  },
}))

import { PATCH as patchHiringFee } from "@/app/api/admin/jobs/[id]/hiring-fee/route"
import { POST as markBillingEvent } from "@/app/api/admin/billing-events/[id]/mark/route"
import { POST as updatePlan } from "@/app/api/admin/companies/[id]/plan/route"
import { PATCH as patchHiringBonus } from "@/app/api/admin/hiring-bonuses/[id]/route"
import { PATCH as patchEarlyResignation } from "@/app/api/admin/early-resignations/[id]/route"

function jsonRequest(body: unknown, method = "POST"): Request {
  return new Request("https://www.genbacareer.jp/api/admin/test", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
}

function params(id: string) {
  return { params: Promise.resolve({ id }) }
}

function lastAudit(): Record<string, unknown> {
  const calls = mocks.logAudit.mock.calls as unknown as Array<[Record<string, unknown>]>
  return calls[calls.length - 1][0]
}

describe("運営操作の監査ログ", () => {
  beforeEach(() => {
    mocks.session = { user: { id: "admin-1", email: "admin@example.com", role: "admin" } }
    mocks.logAudit.mockClear()
  })

  describe("成果報酬単価の変更", () => {
    it("変更前後の金額と操作者を記録する", async () => {
      mocks.job.findUnique.mockResolvedValueOnce({ hiringFeeAmount: 300000, title: "型枠大工" })
      mocks.job.update.mockResolvedValueOnce({ id: JOB_ID, hiringFeeAmount: 500000 })

      const res = await patchHiringFee(
        jsonRequest({ hiringFeeAmount: 500000 }, "PATCH"),
        params(JOB_ID)
      )

      expect(res.status).toBe(200)
      expect(mocks.logAudit).toHaveBeenCalledTimes(1)
      expect(lastAudit()).toMatchObject({
        actorType: "admin",
        actorId: "admin-1",
        actorEmail: "admin@example.com",
        resourceType: "job",
        resourceId: JOB_ID,
        action: "hiring_fee_update",
        diff: { previousAmount: 300000, newAmount: 500000 },
      })
      expect(String(lastAudit().summary)).toContain("300,000 円 → 500,000 円")
    })

    it("個別の単価を外した (既定に戻した) ことも記録する", async () => {
      mocks.job.findUnique.mockResolvedValueOnce({ hiringFeeAmount: 500000, title: "型枠大工" })
      mocks.job.update.mockResolvedValueOnce({ id: JOB_ID, hiringFeeAmount: null })

      await patchHiringFee(jsonRequest({ hiringFeeAmount: null }, "PATCH"), params(JOB_ID))

      expect(lastAudit()).toMatchObject({
        diff: { previousAmount: 500000, newAmount: null },
      })
      expect(String(lastAudit().summary)).toContain("500,000 円 → 既定の単価")
    })

    it("求人が無いときは 404 を返し、何も記録しない", async () => {
      mocks.job.findUnique.mockResolvedValueOnce(null)

      const res = await patchHiringFee(
        jsonRequest({ hiringFeeAmount: 500000 }, "PATCH"),
        params(JOB_ID)
      )

      expect(res.status).toBe(404)
      expect(mocks.logAudit).not.toHaveBeenCalled()
    })

    it("管理者以外は変更も記録もできない", async () => {
      mocks.session = { user: { id: "c-1", email: "c@example.com", role: "company_admin" } }

      const res = await patchHiringFee(
        jsonRequest({ hiringFeeAmount: 500000 }, "PATCH"),
        params(JOB_ID)
      )

      expect(res.status).toBe(403)
      expect(mocks.logAudit).not.toHaveBeenCalled()
    })
  })

  describe("請求の状態を手で変える", () => {
    it.each([
      ["mark_invoiced", "pending", "invoiced"],
      ["mark_paid", "invoiced", "paid"],
      ["mark_failed", "pending", "failed"],
    ])("%s: %s → %s を記録する", async (action, from, to) => {
      mocks.billingEvent.findUnique.mockResolvedValueOnce({ id: "be-1", status: from })

      const res = await markBillingEvent(jsonRequest({ action }), params("be-1"))

      expect(res.status).toBe(200)
      expect(lastAudit()).toMatchObject({
        resourceType: "billing_event",
        resourceId: "be-1",
        action,
        diff: { previousStatus: from, newStatus: to },
      })
    })

    it("状態が合わず断ったときは記録しない", async () => {
      mocks.billingEvent.findUnique.mockResolvedValueOnce({ id: "be-1", status: "paid" })

      const res = await markBillingEvent(jsonRequest({ action: "mark_failed" }), params("be-1"))

      expect(res.status).toBe(409)
      expect(mocks.logAudit).not.toHaveBeenCalled()
    })
  })

  it("掲載プランの変更: 変更前後のプランを記録する", async () => {
    mocks.company.findUnique.mockResolvedValueOnce({
      id: COMPANY_ID,
      planType: "success_fee",
      planActivatedAt: null,
      planPaidUntil: null,
      source: "direct",
    })

    const res = await updatePlan(
      jsonRequest({
        planType: "monthly_12",
        planPaidUntil: "2027-12-31",
        planActivatedAt: null,
        planPrepaidFull: false,
        planNotes: null,
      }),
      params(COMPANY_ID)
    )

    expect(res.status).toBe(200)
    expect(lastAudit()).toMatchObject({
      resourceType: "company",
      resourceId: COMPANY_ID,
      action: "plan_update",
      diff: { previousPlanType: "success_fee", newPlanType: "monthly_12", previousPaidUntil: null },
    })
  })

  it("採用決定ボーナス: 支払済みにしたことを記録する", async () => {
    mocks.hiringBonus.findUnique.mockResolvedValueOnce({ id: "hb-1", status: "approved" })

    const res = await patchHiringBonus(
      jsonRequest({ action: "mark_paid" }, "PATCH") as never,
      params("hb-1")
    )

    expect(res.status).toBe(200)
    expect(lastAudit()).toMatchObject({
      resourceType: "hiring_bonus",
      resourceId: "hb-1",
      action: "mark_paid",
      diff: { previousStatus: "approved", newStatus: "paid" },
    })
  })

  it("戻入申請: 却下とその理由を記録する", async () => {
    mocks.earlyResignation.findUnique.mockResolvedValueOnce({ id: "er-1", status: "reported" })

    const res = await patchEarlyResignation(
      jsonRequest({ action: "reject", adminNote: "在籍期間が対象外" }, "PATCH"),
      params("er-1")
    )

    expect(res.status).toBe(200)
    expect(lastAudit()).toMatchObject({
      resourceType: "early_resignation",
      resourceId: "er-1",
      action: "reject",
      diff: { previousStatus: "reported", newStatus: "rejected", adminNote: "在籍期間が対象外" },
    })
  })

  it("戻入申請: 先に別の操作で処理されていたら上書きせず 409 を返す", async () => {
    mocks.earlyResignation.findUnique.mockResolvedValueOnce({ id: "er-1", status: "reported" })
    mocks.earlyResignation.updateMany.mockResolvedValueOnce({ count: 0 })

    const res = await patchEarlyResignation(
      jsonRequest({ action: "approve" }, "PATCH"),
      params("er-1")
    )

    expect(res.status).toBe(409)
  })
})
