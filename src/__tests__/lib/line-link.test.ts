import { beforeEach, describe, expect, it, vi } from "vitest"

const { user, lineLead } = vi.hoisted(() => ({
  user: { updateMany: vi.fn(), update: vi.fn() },
  lineLead: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
}))
vi.mock("@/lib/db", () => ({ prisma: { user, lineLead } }))

import { bindLineUserToAccount } from "@/lib/line-link"

const input = { userId: "u", lineUserId: "U1", displayName: null, email: null }

describe("bindLineUserToAccount", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    user.updateMany.mockResolvedValue({ count: 0 })
    lineLead.findFirst.mockResolvedValue(null)
    lineLead.create.mockResolvedValue({})
  })

  it("LINE の ID を保存できなければ失敗として伝える (連携完了と表示しない)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    user.update.mockRejectedValue(new Error("db down"))
    await expect(bindLineUserToAccount(input)).rejects.toThrow("db down")
    expect(lineLead.create).not.toHaveBeenCalled()
  })

  it("保存できれば配信先の行を作る", async () => {
    user.update.mockResolvedValue({})
    await bindLineUserToAccount(input)
    expect(lineLead.create).toHaveBeenCalledTimes(1)
  })
})
