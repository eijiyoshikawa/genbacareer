// @vitest-environment node
import { createHmac } from "node:crypto"
import { describe, expect, it } from "vitest"
import {
  HUB_ADMIN_SESSION_MS,
  getHubLoginUrl,
  getHubOrigin,
  getHubSsoSecret,
  isFromHub,
  isHubSessionExpired,
  isHubSsoEnabled,
  verifyHubTicket,
} from "@/lib/hub-sso"

// テスト専用の値 (本番の秘密とは無関係)。ハブ側のテスト
// (eijiyoshikawa/agents の hub/tests/genba-sso.test.ts) と同じ値を使う。
const SECRET = "test-only-genba-sso-secret-0123456789abcdef"
const NOW = 1_800_000_000
/** ハブの実装が実際に出力したチケット (署名の形式がずれたらここで気づく) */
const HUB_ISSUED_TICKET =
  "eyJ2IjoxLCJhdWQiOiJnZW5iYWNhcmVlci1hZG1pbiIsImVtYWlsIjoiYWRtaW5AZXhhbXBsZS5jb20iLCJuYW1lIjoiSHViIEFkbWluIiwicm9sZSI6ImV4ZWMiLCJpYXQiOjE4MDAwMDAwMDAsImV4cCI6MTgwMDAwMDA2MCwianRpIjoiMDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWYifQ.G-U04wdttn2tQAqvFUssvehtIlZJLgEYGdXy9_d2IOE"

const env = (values: Record<string, string>) =>
  values as unknown as NodeJS.ProcessEnv

function sign(claims: Record<string, unknown>, secret = SECRET): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url")
  const sig = createHmac("sha256", secret).update(payload).digest("base64url")
  return `${payload}.${sig}`
}

function claims(overrides: Record<string, unknown> = {}) {
  return {
    v: 1,
    aud: "genbacareer-admin",
    email: "admin@example.com",
    name: "Hub Admin",
    role: "exec",
    iat: NOW,
    exp: NOW + 60,
    jti: "0123456789abcdef0123456789abcdef",
    ...overrides,
  }
}

describe("verifyHubTicket", () => {
  it("ハブが発行したチケットをそのまま検証できる", () => {
    const result = verifyHubTicket(HUB_ISSUED_TICKET, SECRET, NOW + 5)
    expect(result).toEqual({
      ok: true,
      ticket: {
        email: "admin@example.com",
        name: "Hub Admin",
        role: "exec",
        jti: "0123456789abcdef0123456789abcdef",
        iat: NOW,
        exp: NOW + 60,
      },
    })
  })

  it("秘密が違う・中身を書き換えたチケットは通さない", () => {
    expect(verifyHubTicket(HUB_ISSUED_TICKET, `${SECRET}x`, NOW)).toEqual({
      ok: false,
      error: "bad_signature",
    })
    const [, sig] = HUB_ISSUED_TICKET.split(".")
    const forged = Buffer.from(
      JSON.stringify(claims({ email: "attacker@example.com" }))
    ).toString("base64url")
    expect(verifyHubTicket(`${forged}.${sig}`, SECRET, NOW)).toEqual({
      ok: false,
      error: "bad_signature",
    })
  })

  it("期限切れ・発行時刻が未来・有効期間が長すぎるチケットは通さない", () => {
    expect(verifyHubTicket(HUB_ISSUED_TICKET, SECRET, NOW + 60)).toEqual({
      ok: false,
      error: "expired",
    })
    expect(
      verifyHubTicket(sign(claims({ iat: NOW + 300, exp: NOW + 360 })), SECRET, NOW)
    ).toEqual({ ok: false, error: "expired" })
    // 署名が正しくても、長く使えるチケットは受け付けない (ハブ側の不具合への備え)
    expect(
      verifyHubTicket(sign(claims({ exp: NOW + 3600 })), SECRET, NOW)
    ).toEqual({ ok: false, error: "expired" })
    expect(
      verifyHubTicket(sign(claims({ iat: NOW, exp: NOW })), SECRET, NOW - 10)
    ).toEqual({ ok: false, error: "expired" })
  })

  it("時計のずれ 30 秒までは発行時刻が先でも通す", () => {
    const token = sign(claims({ iat: NOW + 20, exp: NOW + 80 }))
    expect(verifyHubTicket(token, SECRET, NOW).ok).toBe(true)
  })

  it("宛先が違うチケット (ハブの共通 Cookie など) は通さない", () => {
    expect(
      verifyHubTicket(sign(claims({ aud: "other-app" })), SECRET, NOW)
    ).toEqual({ ok: false, error: "wrong_audience" })
    // let_hub Cookie と同じ形 (aud なし) を同じ秘密で署名しても通らない
    const hubCookieLike = sign({
      v: 1,
      email: "admin@example.com",
      name: "A",
      role: "exec",
      iat: NOW,
      exp: NOW + 60,
    })
    expect(verifyHubTicket(hubCookieLike, SECRET, NOW)).toEqual({
      ok: false,
      error: "wrong_audience",
    })
  })

  it("中身が欠けている・形式が違うチケットは通さない", () => {
    for (const bad of [
      claims({ email: "not-an-email" }),
      claims({ email: 123 }),
      claims({ jti: "short" }),
      claims({ jti: "has space 0123456789abcdef" }),
      claims({ jti: undefined }),
      claims({ role: 1 }),
      claims({ iat: "1800000000" }),
      claims({ exp: 1.5 }),
    ]) {
      expect(verifyHubTicket(sign(bad), SECRET, NOW)).toEqual({
        ok: false,
        error: "invalid_claims",
      })
    }
    expect(verifyHubTicket(sign(claims({ v: 2 })), SECRET, NOW)).toEqual({
      ok: false,
      error: "malformed",
    })
  })

  it("文字列でない・区切りがおかしい・長すぎる入力は通さない", () => {
    for (const bad of [
      undefined,
      null,
      "",
      123,
      "no-dot",
      "a.b.c",
      ".sig",
      "payload.",
      `${"a".repeat(5000)}.sig`,
    ]) {
      expect(verifyHubTicket(bad, SECRET, NOW)).toEqual({
        ok: false,
        error: "malformed",
      })
    }
    // JSON として読めない payload (署名は正しい)
    const payload = Buffer.from("not json").toString("base64url")
    const sig = createHmac("sha256", SECRET).update(payload).digest("base64url")
    expect(verifyHubTicket(`${payload}.${sig}`, SECRET, NOW)).toEqual({
      ok: false,
      error: "malformed",
    })
  })

  it("秘密が未設定ならどんなチケットも通さない", () => {
    expect(verifyHubTicket(HUB_ISSUED_TICKET, null, NOW)).toEqual({
      ok: false,
      error: "disabled",
    })
  })

  it("メールアドレスは小文字にそろえ、名前が空ならメールアドレスを使う", () => {
    const result = verifyHubTicket(
      sign(claims({ email: "Admin@Example.com", name: "  " })),
      SECRET,
      NOW
    )
    expect(result.ok && result.ticket).toMatchObject({
      email: "admin@example.com",
      name: "Admin@Example.com",
    })
  })
})

describe("連携の設定", () => {
  it("秘密が未設定・短すぎるときは無効", () => {
    expect(getHubSsoSecret(env({}))).toBeNull()
    expect(getHubSsoSecret(env({ GENBACAREER_SSO_SECRET: "short" }))).toBeNull()
    expect(isHubSsoEnabled(env({ GENBACAREER_SSO_SECRET: "short" }))).toBe(false)
    expect(getHubSsoSecret(env({ GENBACAREER_SSO_SECRET: ` ${SECRET} ` }))).toBe(
      SECRET
    )
    expect(isHubSsoEnabled(env({ GENBACAREER_SSO_SECRET: SECRET }))).toBe(true)
  })

  it("ハブの origin は https のみ。不正な値は本番のハブに戻す", () => {
    expect(getHubOrigin(env({}))).toBe("https://hub.let-inc.net")
    expect(
      getHubOrigin(env({ HUB_SSO_ORIGIN: "https://hub-staging.let-inc.net/path" }))
    ).toBe("https://hub-staging.let-inc.net")
    expect(getHubOrigin(env({ HUB_SSO_ORIGIN: "http://localhost:4200" }))).toBe(
      "http://localhost:4200"
    )
    expect(getHubOrigin(env({ HUB_SSO_ORIGIN: "http://evil.example" }))).toBe(
      "https://hub.let-inc.net"
    )
    expect(getHubOrigin(env({ HUB_SSO_ORIGIN: "not a url" }))).toBe(
      "https://hub.let-inc.net"
    )
    expect(getHubLoginUrl(env({}))).toBe(
      "https://hub.let-inc.net/sso/genbacareer"
    )
  })

  it("送信元がハブのときだけ受け付ける", () => {
    expect(isFromHub("https://hub.let-inc.net", env({}))).toBe(true)
    expect(isFromHub("https://evil.example", env({}))).toBe(false)
    expect(isFromHub("https://hub.let-inc.net.evil.example", env({}))).toBe(false)
    expect(isFromHub("null", env({}))).toBe(false)
    expect(isFromHub(null, env({}))).toBe(false)
  })
})

describe("ハブ経由のセッション期限", () => {
  it("12 時間で切れる。ハブ経由でないセッションには影響しない", () => {
    expect(HUB_ADMIN_SESSION_MS).toBe(12 * 60 * 60 * 1000)
    const issuedAt = 1_800_000_000_000
    const hubExp = issuedAt + HUB_ADMIN_SESSION_MS
    expect(isHubSessionExpired(hubExp, issuedAt + 1000)).toBe(false)
    expect(isHubSessionExpired(hubExp, hubExp + 1)).toBe(true)
    expect(isHubSessionExpired(undefined, hubExp + 1)).toBe(false)
    expect(isHubSessionExpired("123", hubExp + 1)).toBe(false)
  })
})
