import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

// CompanyUser.totpLastUsedStep だけを持つ簡易ストア。updateMany は本物と同じく
// 「記録が無い、または記録済みの枠より新しいときだけ書く」を 1 操作で判定する。
const store = vi.hoisted(() => ({
  rows: new Map<string, { totpLastUsedStep: number | null }>(),
}))

vi.mock("@/lib/db", () => ({
  prisma: {
    companyUser: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const row = store.rows.get(where.id)
        return row ? { totpLastUsedStep: row.totpLastUsedStep } : null
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string; OR: [{ totpLastUsedStep: null }, { totpLastUsedStep: { lt: number } }] }
          data: { totpLastUsedStep: number }
        }) => {
          const row = store.rows.get(where.id)
          if (!row) return { count: 0 }
          const lt = where.OR[1].totpLastUsedStep.lt
          if (row.totpLastUsedStep !== null && !(row.totpLastUsedStep < lt)) {
            return { count: 0 }
          }
          row.totpLastUsedStep = data.totpLastUsedStep
          return { count: 1 }
        }
      ),
    },
  },
}))

import { generateTotpSecret, currentCode } from "@/lib/totp"
import { claimTotpStep, verifyAndClaimTotp } from "@/lib/totp-replay"
import { prisma } from "@/lib/db"

const PERIOD = 30
const NOW_SEC = 1_800_000_010
const NOW_STEP = Math.floor(NOW_SEC / PERIOD)
const USER = "company-user-1"

describe("verifyAndClaimTotp (6 桁コードは 1 つの時間枠につき 1 回だけ)", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(NOW_SEC * 1000))
    store.rows.clear()
    store.rows.set(USER, { totpLastUsedStep: null })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("列がまだ無い (P2022) ときは再利用チェックを省いて正しいコードを通す", async () => {
    const secret = generateTotpSecret()
    const missing = Object.assign(new Error("column does not exist"), { code: "P2022" })
    vi.mocked(prisma.companyUser.findUnique).mockRejectedValueOnce(missing)
    vi.spyOn(console, "warn").mockImplementation(() => {})
    expect(await verifyAndClaimTotp(USER, currentCode(secret), secret)).toBe(true)
    vi.mocked(prisma.companyUser.findUnique).mockRejectedValueOnce(missing)
    expect(await verifyAndClaimTotp(USER, "000000", secret)).toBe(
      currentCode(secret) === "000000"
    )
  })

  it("初回の正しいコードは通り、その枠が記録される", async () => {
    const secret = generateTotpSecret()
    expect(await verifyAndClaimTotp(USER, currentCode(secret), secret)).toBe(true)
    expect(store.rows.get(USER)?.totpLastUsedStep).toBe(NOW_STEP)
  })

  // 回帰テスト: 以前は同じコードで何度でもログインできた。
  it("同じコードの 2 回目は通らない", async () => {
    const secret = generateTotpSecret()
    const code = currentCode(secret)
    expect(await verifyAndClaimTotp(USER, code, secret)).toBe(true)
    expect(await verifyAndClaimTotp(USER, code, secret)).toBe(false)
  })

  it("次の枠の新しいコードはまた通る", async () => {
    const secret = generateTotpSecret()
    expect(await verifyAndClaimTotp(USER, currentCode(secret), secret)).toBe(true)
    vi.setSystemTime(new Date((NOW_SEC + PERIOD) * 1000))
    expect(await verifyAndClaimTotp(USER, currentCode(secret), secret)).toBe(true)
    expect(store.rows.get(USER)?.totpLastUsedStep).toBe(NOW_STEP + 1)
  })

  it("間違ったコードは通らず、記録も変えない", async () => {
    const secret = generateTotpSecret()
    const wrong = String((Number(currentCode(secret)) + 1) % 1_000_000).padStart(6, "0")
    expect(await verifyAndClaimTotp(USER, wrong, secret)).toBe(false)
    expect(store.rows.get(USER)?.totpLastUsedStep).toBeNull()
  })

  it("同じ枠を同時に取りに来ても、通るのは 1 件だけ", async () => {
    // 両方が「まだ未使用」と読んだあとに書き込みへ進んだ状況
    const results = await Promise.all([
      claimTotpStep(USER, NOW_STEP),
      claimTotpStep(USER, NOW_STEP),
    ])
    expect(results.filter(Boolean)).toHaveLength(1)
  })

  it("記録済みより古い枠では上書きしない", async () => {
    store.rows.set(USER, { totpLastUsedStep: NOW_STEP })
    expect(await claimTotpStep(USER, NOW_STEP - 1)).toBe(false)
    expect(store.rows.get(USER)?.totpLastUsedStep).toBe(NOW_STEP)
  })
})
