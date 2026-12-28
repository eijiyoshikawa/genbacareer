import { describe, it, expect } from "vitest"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * サーバー (Vercel) は UTC で動くため、日時の表示で timeZone を省くと日本時間より
 * 9 時間早い時刻になる。管理画面の監査ログ・申請日時などで実際にずれていた。
 */
const ROOT = join(process.cwd(), "src")
const DATE_WITHOUT_TZ =
  /(?:At|birthDate|Date\([^()]*\))\??\.toLocale(?:Date|Time)?String\(\s*(?:"ja-JP"\s*)?\)/

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name)
    if (e.isDirectory()) return e.name === "__tests__" ? [] : sourceFiles(path)
    return /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [path] : []
  })
}

describe("日時の表示", () => {
  it("timeZone を指定せずに日時を文字列にしない", () => {
    const hits = sourceFiles(ROOT).filter((f) =>
      DATE_WITHOUT_TZ.test(readFileSync(f, "utf8"))
    )
    expect(hits).toEqual([])
  })
})
