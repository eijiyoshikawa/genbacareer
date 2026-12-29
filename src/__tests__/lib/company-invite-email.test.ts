import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

const { sendEmail } = vi.hoisted(() => ({ sendEmail: vi.fn() }))
vi.mock("@/lib/email", () => ({ sendEmail }))

import { sendCompanyInviteEmail } from "@/lib/company-invitation"

const args = { email: "a@example.com", companyName: "テスト建設", token: "t".repeat(64) }

describe("sendCompanyInviteEmail", () => {
  beforeEach(() => sendEmail.mockReset())
  afterEach(() => vi.unstubAllEnvs())

  it("送信されなかったら例外にする (管理画面で「送信しました」と出さない)", async () => {
    sendEmail.mockResolvedValue({ success: false, skipped: true })
    await expect(sendCompanyInviteEmail(args)).rejects.toThrow()
  })

  it("NEXTAUTH_URL が無くてもサイトの URL でリンクを作る", async () => {
    vi.stubEnv("NEXTAUTH_URL", undefined)
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", undefined)
    vi.stubEnv("NEXT_PUBLIC_BASE_URL", "https://www.genbacareer.jp")
    sendEmail.mockResolvedValue({ success: true })
    await sendCompanyInviteEmail(args)
    const { html } = sendEmail.mock.calls[0][0]
    expect(html).toContain(`https://www.genbacareer.jp/company/invite/${args.token}`)
    expect(html).not.toContain("localhost")
  })
})
