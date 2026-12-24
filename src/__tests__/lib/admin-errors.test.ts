import { describe, expect, it } from "vitest"
import {
  ADMIN_ERRORS,
  ADMIN_MANUAL_PATH,
  UNKNOWN_ADMIN_ERROR,
  describeHttpFailure,
  explainError,
  getAdminError,
  manualHref,
  redactSecrets,
  safeRawMessage,
} from "@/lib/admin-errors"
import { describeImportError } from "@/lib/let-jobs/alert"

describe("admin-errors 辞書", () => {
  it("コードとアンカーが重複せず、アンカーは err- で始まる", () => {
    const codes = ADMIN_ERRORS.map((e) => e.code)
    expect(new Set(codes).size).toBe(codes.length)
    for (const e of ADMIN_ERRORS) {
      expect(e.anchor).toBe(`err-${e.code}`)
      expect(e.patterns.length).toBeGreaterThan(0)
      expect(e.title && e.cause && e.fix).toBeTruthy()
    }
    expect(codes).not.toContain("unknown")
    expect(UNKNOWN_ADMIN_ERROR.anchor).toBe("err-unknown")
  })

  it("マニュアルへのリンクはページ＋アンカー", () => {
    expect(manualHref(getAdminError("hub-expired"))).toBe(`${ADMIN_MANUAL_PATH}#err-hub-expired`)
    expect(getAdminError("no-such-code")).toBe(UNKNOWN_ADMIN_ERROR)
  })
})

describe("explainError", () => {
  const cases: Array<[unknown, string]> = [
    ["人事システムから求人を取得できませんでした (HTTP 401)", "letjobs-fetch"],
    ["人事システムに接続できませんでした", "letjobs-fetch"],
    ["人事システムの応答が時間内に返ってきませんでした", "letjobs-fetch"],
    [new Error("人事システムの応答の形が想定と違います"), "letjobs-shape"],
    ["人事システムから公開中の求人が 1 件も届きませんでした", "letjobs-empty"],
    ["求人 3 件をゲンバキャリアに保存できませんでした", "letjobs-save"],
    ["ゲンバキャリアの紹介求人の取り込みが3回続けて失敗しています", "letjobs-failing"],
    ["HelloWork API 認証情報が未設定: HELLOWORK_API_USER", "crawler-credentials"],
    ["HelloWork API リクエスト失敗: 503 Service Unavailable (https://x)", "crawler-api"],
    ["closeOrphans は全件取得のときだけ指定できます (HTTP 400)", "crawler-orphans"],
    ["認証に失敗しました。有効な API キーを Authorization ヘッダーに設定してください。 (HTTP 401)", "crawler-api-key"],
    ["HUB_EXPIRED", "hub-expired"],
    ["HUB_INVALID", "hub-invalid"],
    ["HUB_UNAVAILABLE", "hub-unavailable"],
    ["RATE_LIMITED", "rate-limited"],
    ["他の操作でステータスが変更されました。再読み込みしてください (HTTP 409)", "conflict"],
    ["この企業はすでに承認済みです (HTTP 400)", "conflict"],
    ["同名の企業が既に登録されています (HTTP 409)", "duplicate"],
    ["企業が見つかりません (HTTP 404)", "not-found"],
    ["入力内容に誤りがあります (HTTP 400)", "invalid-input"],
    ["Update failed (HTTP 500)", "job-update-failed"],
    ["管理者権限が必要です (HTTP 401)", "session-expired"],
    ["Unauthorized (HTTP 401)", "session-expired"],
    ["Forbidden (HTTP 403)", "forbidden"],
    ["通信エラーが発生しました", "network"],
    [new TypeError("Failed to fetch"), "network"],
    ["The operation was aborted due to timeout", "timeout"],
    ["Can't reach database server at db:5432", "database"],
    ["操作に失敗しました (HTTP 502)", "server"],
  ]
  it.each(cases)("%s → %s", (input, code) => {
    expect(explainError(input).code).toBe(code)
  })

  it("当たらない・空のときは unknown", () => {
    expect(explainError("なにか変なこと")).toBe(UNKNOWN_ADMIN_ERROR)
    expect(explainError("")).toBe(UNKNOWN_ADMIN_ERROR)
    expect(explainError(undefined)).toBe(UNKNOWN_ADMIN_ERROR)
    expect(explainError(null)).toBe(UNKNOWN_ADMIN_ERROR)
  })

  it("紹介求人の取り込みの理由文（describeImportError）はすべて辞書に当たる", () => {
    const errors = [
      new Error("人事システムから求人を取得できませんでした (HTTP 500)"),
      Object.assign(new Error("x"), { name: "TimeoutError" }),
      new Error("fetch failed"),
      new Error("something else"),
    ]
    for (const err of errors) {
      expect(explainError(describeImportError(err)).code).not.toBe("unknown")
    }
  })
})

describe("秘密を伏せる", () => {
  it("接続文字列・Bearer・URL の問い合わせ部分・長い英数字を伏せる", () => {
    const out = redactSecrets(
      "fail postgres://user:pw@host:5432/db Bearer abc.def https://api.example.com/x?key=123 tok=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    )
    expect(out).not.toContain("user:pw")
    expect(out).not.toContain("abc.def")
    expect(out).not.toContain("key=123")
    expect(out).not.toContain("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")
    expect(out).toContain("https://api.example.com/x?")
  })

  it("1 行目だけを 200 文字までにして出す（スタックトレースは出さない）", () => {
    const err = new Error("短いエラー")
    expect(safeRawMessage(err)).toBe("短いエラー")
    expect(safeRawMessage("1行目\n    at foo (file.js:1:1)")).toBe("1行目")
    const long = safeRawMessage("あ".repeat(500))
    expect(long.length).toBe(201)
    expect(long.endsWith("…")).toBe(true)
  })
})

describe("describeHttpFailure", () => {
  it("本文の error とステータスを 1 行にまとめる", () => {
    expect(describeHttpFailure(404, { error: "企業が見つかりません" })).toBe(
      "企業が見つかりません (HTTP 404)"
    )
    expect(describeHttpFailure(500, {})).toBe("操作に失敗しました (HTTP 500)")
    expect(describeHttpFailure(500, null)).toBe("操作に失敗しました (HTTP 500)")
  })
})
