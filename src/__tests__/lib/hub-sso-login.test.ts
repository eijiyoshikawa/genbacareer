// @vitest-environment node
import { createHmac } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { create } = vi.hoisted(() => ({ create: vi.fn() }))

vi.mock("@/lib/db", () => ({
  prisma: { auditLog: { create } },
}))

import {
  claimHubTicket,
  hubTicketLogId,
  loginWithHubTicket,
} from "@/lib/hub-sso-login"

// テスト専用の値 (本番の秘密とは無関係)
const SECRET = "test-only-genba-sso-secret-0123456789abcdef"
const JTI = "0123456789abcdef0123456789abcdef"
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function issue(overrides: Record<string, unknown> = {}): string {
  const now = Math.floor(Date.now() / 1000)
  const claims = {
    v: 1,
    aud: "genbacareer-admin",
    email: "admin@example.com",
    name: "山田 太郎",
    role: "exec",
    iat: now,
    exp: now + 60,
    jti: JTI,
    ...overrides,
  }
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url")
  const sig = createHmac("sha256", SECRET).update(payload).digest("base64url")
  return `${payload}.${sig}`
}

const uniqueViolation = () => Object.assign(new Error("Unique constraint"), { code: "P2002" })

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv("GENBACAREER_SSO_SECRET", SECRET)
  vi.spyOn(console, "warn").mockImplementation(() => {})
  vi.spyOn(console, "error").mockImplementation(() => {})
  create.mockResolvedValue({})
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("hubTicketLogId", () => {
  it("同じ通し番号からは必ず同じ UUID、違う通し番号からは違う UUID", () => {
    expect(hubTicketLogId(JTI)).toMatch(UUID_RE)
    expect(hubTicketLogId(JTI)).toBe(hubTicketLogId(JTI))
    expect(hubTicketLogId(JTI)).not.toBe(hubTicketLogId(`${JTI}x`))
  })
})

describe("claimHubTicket", () => {
  const ticket = {
    email: "admin@example.com",
    name: "山田 太郎",
    role: "exec",
    jti: JTI,
    iat: 1,
    exp: 61,
  }

  it("初回は監査ログを 1 件書いて通す (誰が・どこから入ったかが残る)", async () => {
    const result = await claimHubTicket(ticket, {
      ipAddress: "203.0.113.5",
      userAgent: "Mozilla/5.0",
    })
    expect(result).toBe("claimed")
    expect(create).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith({
      data: {
        id: hubTicketLogId(JTI),
        actorType: "admin",
        actorId: "admin",
        actorEmail: "admin@example.com",
        resourceType: "admin_session",
        resourceId: JTI,
        action: "hub_login",
        summary: "LET 経営ハブからログイン: 山田 太郎",
        diff: { hubRole: "exec" },
        ipAddress: "203.0.113.5",
        userAgent: "Mozilla/5.0",
      },
    })
  })

  it("同じチケットの 2 回目は一意制約違反になり、使い回しとして拒否する", async () => {
    create.mockRejectedValueOnce(uniqueViolation())
    expect(await claimHubTicket(ticket)).toBe("replayed")
  })

  it("DB に記録できないときは通さない (記録なしのログインを作らない)", async () => {
    create.mockRejectedValueOnce(new Error("connection refused"))
    expect(await claimHubTicket(ticket)).toBe("unavailable")
  })
})

describe("loginWithHubTicket", () => {
  it("正しいチケットなら管理者として通す (名前とメールはハブのもの)", async () => {
    const result = await loginWithHubTicket(issue())
    expect(result).toEqual({
      ok: true,
      user: {
        id: "admin",
        email: "admin@example.com",
        name: "山田 太郎",
        role: "admin",
        viaHub: true,
      },
    })
    expect(create).toHaveBeenCalledTimes(1)
  })

  it("同じチケットを 2 回使うと 2 回目は通さない", async () => {
    const ticket = issue()
    expect((await loginWithHubTicket(ticket)).ok).toBe(true)
    create.mockRejectedValueOnce(uniqueViolation())
    expect(await loginWithHubTicket(ticket)).toEqual({
      ok: false,
      code: "HUB_EXPIRED",
    })
  })

  it("署名が違う・期限切れのチケットは、DB に触れる前に拒否する", async () => {
    const forged = `${issue().split(".")[0]}.AAAA`
    expect(await loginWithHubTicket(forged)).toEqual({
      ok: false,
      code: "HUB_INVALID",
    })
    const now = Math.floor(Date.now() / 1000)
    expect(
      await loginWithHubTicket(issue({ iat: now - 120, exp: now - 60 }))
    ).toEqual({ ok: false, code: "HUB_EXPIRED" })
    expect(await loginWithHubTicket(undefined)).toEqual({
      ok: false,
      code: "HUB_INVALID",
    })
    expect(create).not.toHaveBeenCalled()
  })

  it("秘密が未設定なら無効。DB に記録できないときも通さない", async () => {
    vi.stubEnv("GENBACAREER_SSO_SECRET", "")
    expect(await loginWithHubTicket(issue())).toEqual({
      ok: false,
      code: "HUB_UNAVAILABLE",
    })
    vi.stubEnv("GENBACAREER_SSO_SECRET", SECRET)
    create.mockRejectedValueOnce(new Error("db down"))
    expect(await loginWithHubTicket(issue())).toEqual({
      ok: false,
      code: "HUB_UNAVAILABLE",
    })
  })
})
