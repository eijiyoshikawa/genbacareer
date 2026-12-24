// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

/**
 * /api/admin/hellowork/import の認証。
 *
 * 回帰テスト: 以前は Bearer の ADMIN_API_KEY しか受け付けず、鍵を送らない
 * 管理画面 /admin/crawler の「手動実行」がいつも 401 で失敗していた。
 * 管理者としてログインしているセッションでも通るようにした (鍵はブラウザに渡さない)。
 */

const mocks = vi.hoisted(() => ({
  session: null as { user: { id: string; email: string; role: string } } | null,
  fetchAllJobs: vi.fn(),
  importHelloworkJobs: vi.fn(),
}))

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => mocks.session),
}))

vi.mock("@/lib/crawler/hellowork", () => ({
  fetchAllJobs: mocks.fetchAllJobs,
}))

vi.mock("@/lib/crawler/import-batch", () => ({
  importHelloworkJobs: mocks.importHelloworkJobs,
}))

import { type NextRequest } from "next/server"
import { POST } from "@/app/api/admin/hellowork/import/route"

// テスト専用の値 (本番の鍵とは無関係)
const API_KEY = "test-only-admin-api-key-0123456789"
const URL_ = "https://www.genbacareer.jp/api/admin/hellowork/import"

function post(
  headers: Record<string, string> = {},
  body: unknown = { dryRun: true }
): NextRequest {
  const text = JSON.stringify(body)
  return new Request(URL_, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": String(Buffer.byteLength(text)),
      ...headers,
    },
    body: text,
  }) as unknown as NextRequest
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.session = null
  vi.stubEnv("ADMIN_API_KEY", API_KEY)
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.spyOn(console, "info").mockImplementation(() => {})
  mocks.fetchAllJobs.mockResolvedValue({ jobs: [], totalCount: 0 })
  const now = new Date()
  mocks.importHelloworkJobs.mockResolvedValue({
    created: 0,
    updated: 0,
    closed: 0,
    skipped: 0,
    errors: 0,
    totalProcessed: 0,
    durationMs: 1,
    startedAt: now,
    finishedAt: now,
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("POST /api/admin/hellowork/import の認証", () => {
  it("未ログインで鍵も無いと 401 になり、取り込みは動かない", async () => {
    const res = await POST(post())
    expect(res.status).toBe(401)
    const data = await res.json()
    expect(data.error).toMatch(/有効な API キーを Authorization/)
    expect(mocks.fetchAllJobs).not.toHaveBeenCalled()
  })

  it("鍵が違う Bearer は 401", async () => {
    const res = await POST(post({ Authorization: "Bearer wrong-key" }))
    expect(res.status).toBe(401)
    expect(mocks.fetchAllJobs).not.toHaveBeenCalled()
  })

  it("ADMIN_API_KEY が未設定なら Bearer を付けても 401", async () => {
    vi.stubEnv("ADMIN_API_KEY", "")
    const res = await POST(post({ Authorization: "Bearer " }))
    expect(res.status).toBe(401)
    expect(mocks.fetchAllJobs).not.toHaveBeenCalled()
  })

  it("正しい Bearer の ADMIN_API_KEY なら通る (スクリプトからの呼び出し)", async () => {
    const res = await POST(post({ Authorization: `Bearer ${API_KEY}` }))
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.success).toBe(true)
    expect(data.dryRun).toBe(true)
    expect(mocks.importHelloworkJobs).toHaveBeenCalledWith([], {
      dryRun: true,
      closeOrphans: false,
    })
  })

  it("管理者としてログインしていれば鍵なしで通る (管理画面の手動実行)", async () => {
    mocks.session = { user: { id: "admin-1", email: "admin@example.com", role: "admin" } }
    const res = await POST(post({ Origin: "https://www.genbacareer.jp" }))
    expect(res.status).toBe(200)
    expect((await res.json()).success).toBe(true)
    expect(mocks.fetchAllJobs).toHaveBeenCalledTimes(1)
  })

  it("管理者でないログイン (求職者・企業) は 403 で拒否する", async () => {
    for (const role of ["seeker", "company_admin", "company_member"]) {
      mocks.session = { user: { id: "u-1", email: "u@example.com", role } }
      const res = await POST(post({ Origin: "https://www.genbacareer.jp" }))
      expect(res.status).toBe(403)
    }
    expect(mocks.fetchAllJobs).not.toHaveBeenCalled()
  })

  it("管理者のセッションでも、別サイトからの送信 (Origin 違い) は 403", async () => {
    mocks.session = { user: { id: "admin-1", email: "admin@example.com", role: "admin" } }
    const res = await POST(post({ Origin: "https://evil.example.com" }))
    expect(res.status).toBe(403)
    expect(mocks.fetchAllJobs).not.toHaveBeenCalled()
  })

  it("Origin が無くても Sec-Fetch-Site が cross-site なら 403", async () => {
    mocks.session = { user: { id: "admin-1", email: "admin@example.com", role: "admin" } }
    const res = await POST(post({ "Sec-Fetch-Site": "cross-site" }))
    expect(res.status).toBe(403)
    expect(mocks.fetchAllJobs).not.toHaveBeenCalled()
  })
})

describe("closeOrphans の安全装置", () => {
  const auth = { Authorization: `Bearer ${API_KEY}` }
  const body = { dryRun: false, closeOrphans: true }

  it("取得が上限で打ち切られていたら、取り込まずに 400 を返す", async () => {
    mocks.fetchAllJobs.mockResolvedValue({ jobs: [], totalCount: 0, truncated: true })
    const res = await POST(post(auth, body))
    expect(res.status).toBe(400)
    expect(mocks.importHelloworkJobs).not.toHaveBeenCalled()
  })

  it("最後まで取得できていれば実行する", async () => {
    mocks.fetchAllJobs.mockResolvedValue({ jobs: [], totalCount: 0, truncated: false })
    const res = await POST(post(auth, body))
    expect(res.status).toBe(200)
    expect(mocks.importHelloworkJobs).toHaveBeenCalledWith([], body)
  })
})
