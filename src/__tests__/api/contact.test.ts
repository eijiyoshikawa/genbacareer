import { beforeEach, describe, expect, it, vi } from "vitest"

const sendEmail = vi.fn()
vi.mock("@/lib/email", () => ({ sendEmail: (...a: unknown[]) => sendEmail(...a) }))

import { POST } from "@/app/api/contact/route"

let ip = 0
function post(extra: Record<string, unknown> = {}) {
  return POST(
    new Request("https://www.genbacareer.jp/api/contact", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": `192.0.2.${++ip}` },
      body: JSON.stringify({
        name: "山田 太郎",
        email: "taro@example.com",
        subject: "掲載について",
        message: "相談したいです",
        ...extra,
      }),
    }) as never
  )
}

describe("POST /api/contact", () => {
  beforeEach(() => {
    sendEmail.mockReset().mockResolvedValue({ success: true })
  })

  it("通常の問い合わせは印なしで転送する", async () => {
    const res = await post({ website: "" })
    expect(res.status).toBe(200)
    expect(sendEmail.mock.calls[0][0].subject).toBe("[ゲンバキャリア お問い合わせ] 掲載について")
  })

  it("honeypot が埋まっていても破棄せず、印を付けて転送する", async () => {
    const res = await post({ website: "https://example.com" })
    expect(res.status).toBe(200)
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(sendEmail.mock.calls[0][0].subject).toContain("[迷惑メールの疑い]")
  })

  it("honeypot が埋まった問い合わせの転送に失敗したら成功と答えない", async () => {
    sendEmail.mockResolvedValue({ success: false })
    const res = await post({ website: "https://example.com" })
    expect(res.status).toBe(500)
  })
})
