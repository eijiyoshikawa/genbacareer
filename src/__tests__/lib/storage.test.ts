import { describe, it, expect, vi, afterEach } from "vitest"
import { buildDocumentPath, detectDocumentType, uploadFile } from "@/lib/storage"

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

const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

describe("detectDocumentType", () => {
  it("PDF のヘッダを見つける", () => {
    expect(detectDocumentType(bytes("%PDF-1.7\n%âãÏÓ\n"))).toBe("pdf")
  })

  it("先頭に BOM や余分な行が付いた PDF も PDF と判定する", () => {
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...bytes("%PDF-1.4\n")])
    expect(detectDocumentType(withBom)).toBe("pdf")
    expect(detectDocumentType(bytes("\n\n%PDF-1.4\n"))).toBe("pdf")
  })

  it("ZIP の署名で始まるファイルを docx と判定する", () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00])
    expect(detectDocumentType(zip)).toBe("docx")
  })

  it.each([
    ["HTML", "<!DOCTYPE html><html><script>alert(1)</script></html>"],
    ["Windows の実行ファイル", "MZ\u0090\u0000\u0003"],
    ["テキスト", "履歴書\n氏名: 山田 太郎"],
    ["空", ""],
    ["署名の途中まで", "%PDF"],
  ])("%s は PDF / Word ではない", (_label, content) => {
    expect(detectDocumentType(bytes(content))).toBeNull()
  })

  it("1024 バイトより後ろに %PDF- があっても PDF とは判定しない", () => {
    const late = bytes("x".repeat(1024) + "%PDF-1.7")
    expect(detectDocumentType(late)).toBeNull()
  })
})

describe("uploadFile の中身チェック", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  // 回帰テスト: 以前はブラウザが送る MIME だけを見ていたため、PDF と名乗れば
  // どんなファイルでも履歴書として保存できた。ストレージに届く前に断る
  // (ここで断られなければ、テスト環境では Supabase の設定エラーになる)。
  it("PDF と名乗る HTML は保存しない", async () => {
    const file = new File(["<html><script>alert(1)</script></html>"], "resume.pdf", {
      type: "application/pdf",
    })
    await expect(uploadFile(USER_ID, file, "resume")).rejects.toThrow(
      /PDF \/ Word \(\.docx\) として読み取れません/
    )
  })

  it("Word と名乗る PDF (申告と中身の食い違い) は保存しない", async () => {
    const file = new File(["%PDF-1.7\n"], "cv.docx", { type: DOCX_MIME })
    await expect(uploadFile(USER_ID, file, "cv")).rejects.toThrow(/読み取れません/)
  })

  it("本物の PDF は中身チェックを通過する", async () => {
    // 接続先を空にして、実際のストレージには触れないようにする
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "")
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "")
    const file = new File(["%PDF-1.7\n1 0 obj\n"], "resume.pdf", {
      type: "application/pdf",
    })
    // 中身チェックは通り、その先 (Supabase への接続) で止まる
    await expect(uploadFile(USER_ID, file, "resume")).rejects.toThrow(/Supabase/)
  })
})
