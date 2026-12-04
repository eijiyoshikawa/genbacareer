import { describe, it, expect, vi, afterEach } from "vitest"
import { buildDocumentPath } from "@/lib/storage"

const USER_ID = "3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c"

describe("buildDocumentPath", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("利用者・種別ごとのフォルダに、時刻と乱数つきの名前で置く", () => {
    const path = buildDocumentPath(USER_ID, "resume", "pdf")
    expect(path).toMatch(
      new RegExp(`^${USER_ID}/resume/\\d{13}-[a-f0-9]{32}\\.pdf$`)
    )
  })

  // 回帰テスト: 以前は時刻 (ミリ秒) しか変わる部分が無く、userId が分かれば
  // アップロード時刻の総当たりで他人の履歴書に届き得た。
  it("同じ時刻・同じ利用者でも毎回違うパスになる (時刻だけでは決まらない)", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-12-04T00:00:00Z"))
    const paths = new Set(
      Array.from({ length: 50 }, () => buildDocumentPath(USER_ID, "cv", "docx"))
    )
    expect(paths.size).toBe(50)
  })

  it("公開 URL にしても UploadedFile.fileUrl の上限 (500 文字) に収まる", () => {
    const path = buildDocumentPath(USER_ID, "other", "docx")
    const url = `https://abcdefghijklmnopqrst.supabase.co/storage/v1/object/public/documents/${path}`
    expect(url.length).toBeLessThan(500)
  })
})
