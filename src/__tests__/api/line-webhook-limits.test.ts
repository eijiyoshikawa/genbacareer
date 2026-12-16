import { describe, it, expect, vi, beforeEach } from "vitest"
import type { NextRequest } from "next/server"

/**
 * POST /api/line/webhook の回数制限 (AI 自動応答 / 応募の自動紐付け)。
 *
 * 回帰テスト: 以前はどちらにも上限が無く、
 * - 定型応答に当たらない文面を送り続けるだけで、料金のかかる AI API をいくらでも呼べた
 * - 電話番号を変えながら送り続けて、その番号で応募した人がいるかを探れた
 */

const mocks = vi.hoisted(() => ({
  generateAiReply: vi.fn(async () => "AI の返信"),
  replyMessage: vi.fn(async () => undefined),
  lineLeadFindMany: vi.fn(async (): Promise<unknown[]> => []),
  lineLeadUpdate: vi.fn(async () => ({})),
}))

vi.mock("@/lib/line-messaging", () => ({
  verifyWebhookSignature: () => true,
  isMessagingConfigured: () => true,
  getUserProfile: vi.fn(async () => ({ displayName: "テスト" })),
  replyMessage: mocks.replyMessage,
}))

vi.mock("@/lib/ai-reply", () => ({
  generateAiReply: mocks.generateAiReply,
  isAiReplyConfigured: () => true,
}))

vi.mock("@/lib/db", () => ({
  prisma: {
    lineLead: {
      findMany: mocks.lineLeadFindMany,
      findFirst: vi.fn(async () => null),
      updateMany: vi.fn(async () => ({ count: 0 })),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      create: vi.fn(async () => ({})),
      update: mocks.lineLeadUpdate,
    },
  },
}))

import { POST } from "@/app/api/line/webhook/route"

function textEvent(text: string, userId: string | undefined): NextRequest {
  return new Request("https://www.genbacareer.jp/api/line/webhook", {
    method: "POST",
    headers: { "x-line-signature": "test" },
    body: JSON.stringify({
      events: [
        {
          type: "message",
          replyToken: "reply-token",
          source: userId ? { userId } : {},
          message: { type: "text", text },
        },
      ],
    }),
  }) as unknown as NextRequest
}

// 定型応答 (求人 / 料金 / 会社 / ありがとう) にも、配信停止・再開にも当たらない文面
const FREE_QUESTION = "玉掛けの資格は何日で取れますか"

describe("POST /api/line/webhook の回数制限", () => {
  beforeEach(() => {
    mocks.generateAiReply.mockClear()
    mocks.replyMessage.mockClear()
    mocks.lineLeadFindMany.mockClear()
  })

  it("同じ LINE ユーザーの AI 応答は 1 時間 20 回まで。超えた分は AI を呼ばず応答もしない", async () => {
    const userId = "U-ai-limit"
    for (let i = 0; i < 20; i++) {
      const res = await POST(textEvent(FREE_QUESTION, userId))
      expect(res.status).toBe(200)
    }
    expect(mocks.generateAiReply).toHaveBeenCalledTimes(20)
    expect(mocks.replyMessage).toHaveBeenCalledTimes(20)

    const res = await POST(textEvent(FREE_QUESTION, userId))
    // LINE には常に 200 を返す (エラーを返すと再送される)
    expect(res.status).toBe(200)
    expect(mocks.generateAiReply).toHaveBeenCalledTimes(20)
    expect(mocks.replyMessage).toHaveBeenCalledTimes(20)

    // ほかの利用者は影響を受けない
    await POST(textEvent(FREE_QUESTION, "U-ai-other"))
    expect(mocks.generateAiReply).toHaveBeenCalledTimes(21)
  })

  it("送信者が分からないイベントでは AI を呼ばない (回数を数えられないため)", async () => {
    await POST(textEvent(FREE_QUESTION, undefined))
    expect(mocks.generateAiReply).not.toHaveBeenCalled()
  })

  it("定型応答に当たる文面は AI を呼ばず、回数にも数えない", async () => {
    const userId = "U-faq"
    for (let i = 0; i < 25; i++) {
      await POST(textEvent("料金を教えてください", userId))
    }
    expect(mocks.generateAiReply).not.toHaveBeenCalled()
    expect(mocks.replyMessage).toHaveBeenCalledTimes(25)

    await POST(textEvent(FREE_QUESTION, userId))
    expect(mocks.generateAiReply).toHaveBeenCalledTimes(1)
  })

  it("電話番号の照合は同じ LINE ユーザーにつき 1 時間 5 回まで", async () => {
    const userId = "U-autobind-limit"
    for (let i = 0; i < 5; i++) {
      await POST(textEvent(`090-1234-56${String(i).padStart(2, "0")}`, userId))
    }
    expect(mocks.lineLeadFindMany).toHaveBeenCalledTimes(5)

    await POST(textEvent("090-1234-5699", userId))
    expect(mocks.lineLeadFindMany).toHaveBeenCalledTimes(5)

    // ほかの利用者は照合できる
    await POST(textEvent("090-1234-5600", "U-autobind-other"))
    expect(mocks.lineLeadFindMany).toHaveBeenCalledTimes(6)
  })

  it("1 通に番号やアドレスを大量に並べても、照合するのは先頭の数件だけ", async () => {
    const numbers = Array.from(
      { length: 50 },
      (_, i) => `090-5555-${String(1000 + i)}`
    ).join(" ")
    const emails = "a@example.com b@example.com c@example.com"
    await POST(textEvent(`${numbers} ${emails}`, "U-autobind-bulk"))
    expect(mocks.lineLeadFindMany).toHaveBeenCalledTimes(1)
    const calls = mocks.lineLeadFindMany.mock.calls as unknown as [
      { where: { OR: unknown[] } },
    ][]
    // 電話 2 件 × 表記 2 通り + メール 1 件
    expect(calls[0][0].where.OR).toHaveLength(5)
  })

  it("末尾 8 桁だけ同じ別人の番号 (090 と 080) の応募には紐付けない", async () => {
    mocks.lineLeadUpdate.mockClear()
    mocks.lineLeadFindMany.mockResolvedValueOnce([
      { id: "lead-b", name: "別人", phone: "080-1234-5678", email: "b@example.com", job: null },
    ])
    await POST(textEvent("090-1234-5678", "U-autobind-other"))
    expect(mocks.lineLeadUpdate).not.toHaveBeenCalled()
  })

  it("番号全体が一致する応募には +81 表記でも紐付ける", async () => {
    mocks.lineLeadUpdate.mockClear()
    mocks.lineLeadFindMany.mockResolvedValueOnce([
      { id: "lead-b", name: "別人", phone: "080-1234-5678", email: "b@example.com", job: null },
      { id: "lead-a", name: "本人", phone: "090-1234-5678", email: "a@example.com", job: null },
    ])
    await POST(textEvent("+81 90-1234-5678", "U-autobind-self"))
    expect(mocks.lineLeadUpdate).toHaveBeenCalledTimes(1)
    const arg = (mocks.lineLeadUpdate.mock.calls as unknown as [{ where: { id: string } }][])[0][0]
    expect(arg.where.id).toBe("lead-a")
  })
})
