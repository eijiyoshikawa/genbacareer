// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { signIn, AuthError } = vi.hoisted(() => {
  class AuthError extends Error {
    code?: string
    constructor(code?: string) {
      super(code)
      this.code = code
    }
  }
  return { signIn: vi.fn(), AuthError }
})

vi.mock("@/lib/auth", () => ({ signIn }))
vi.mock("next-auth", () => ({ AuthError }))

import { GET, POST } from "@/app/api/admin/hub-login/route"

// テスト専用の値 (本番の秘密とは無関係)
const SECRET = "test-only-genba-sso-secret-0123456789abcdef"
const URL_ = "https://www.genbacareer.jp/api/admin/hub-login"
const HUB = "https://hub.let-inc.net"

function post(options: { origin?: string | null; ticket?: string | null } = {}) {
  const { origin = HUB, ticket = "payload.signature" } = options
  const body = new URLSearchParams()
  if (ticket !== null) body.set("ticket", ticket)
  const headers = new Headers({
    "Content-Type": "application/x-www-form-urlencoded",
  })
  if (origin !== null) headers.set("Origin", origin)
  return new Request(URL_, { method: "POST", headers, body })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv("GENBACAREER_SSO_SECRET", SECRET)
  vi.stubEnv("HUB_SSO_ORIGIN", "")
  vi.spyOn(console, "error").mockImplementation(() => {})
  signIn.mockResolvedValue("https://www.genbacareer.jp/admin")
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("POST /api/admin/hub-login", () => {
  it("ハブからのチケットを Auth.js に渡し、通れば管理画面へ送る", async () => {
    const res = await POST(post({ ticket: "abc.def" }))
    expect(signIn).toHaveBeenCalledWith("admin-hub", {
      ticket: "abc.def",
      redirect: false,
      redirectTo: "/admin",
    })
    expect(res.status).toBe(303)
    expect(res.headers.get("location")).toBe("https://www.genbacareer.jp/admin")
    expect(res.headers.get("cache-control")).toBe("no-store")
  })

  it("ハブ以外のサイトからの送信・Origin なしは、チケットを確かめる前に断る", async () => {
    for (const origin of ["https://evil.example", "null", null]) {
      const res = await POST(post({ origin }))
      expect(res.status).toBe(303)
      expect(res.headers.get("location")).toBe(
        "https://www.genbacareer.jp/admin/login?error=HUB_INVALID"
      )
    }
    expect(signIn).not.toHaveBeenCalled()
  })

  it("チケットが無い送信は断る", async () => {
    const res = await POST(post({ ticket: null }))
    expect(res.headers.get("location")).toBe(
      "https://www.genbacareer.jp/admin/login?error=HUB_INVALID"
    )
    expect(signIn).not.toHaveBeenCalled()
  })

  it("秘密が未設定なら無効 (パスワードでのログインを案内する)", async () => {
    vi.stubEnv("GENBACAREER_SSO_SECRET", "")
    const res = await POST(post())
    expect(res.headers.get("location")).toBe(
      "https://www.genbacareer.jp/admin/login?error=HUB_UNAVAILABLE"
    )
    expect(signIn).not.toHaveBeenCalled()
  })

  it("検証に失敗したら、理由をつけてログイン画面へ戻す", async () => {
    for (const code of ["HUB_EXPIRED", "HUB_INVALID", "HUB_UNAVAILABLE", "RATE_LIMITED"]) {
      signIn.mockRejectedValueOnce(new AuthError(code))
      const res = await POST(post())
      expect(res.status).toBe(303)
      expect(res.headers.get("location")).toBe(
        `https://www.genbacareer.jp/admin/login?error=${code}`
      )
    }
  })

  it("想定外の理由は中身を出さずに丸める", async () => {
    signIn.mockRejectedValueOnce(new AuthError("credentials"))
    expect((await POST(post())).headers.get("location")).toBe(
      "https://www.genbacareer.jp/admin/login?error=HUB_INVALID"
    )
    signIn.mockRejectedValueOnce(new AuthError('x"><script>'))
    expect((await POST(post())).headers.get("location")).toBe(
      "https://www.genbacareer.jp/admin/login?error=HUB_INVALID"
    )
    signIn.mockRejectedValueOnce(new Error("boom: internal detail"))
    expect((await POST(post())).headers.get("location")).toBe(
      "https://www.genbacareer.jp/admin/login?error=HUB_UNAVAILABLE"
    )
  })
})

describe("GET /api/admin/hub-login", () => {
  it("直接開かれたらログイン画面へ送る", () => {
    const res = GET(new Request(URL_))
    expect(res.status).toBe(303)
    expect(res.headers.get("location")).toBe(
      "https://www.genbacareer.jp/admin/login"
    )
  })
})
