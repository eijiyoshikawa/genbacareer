import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

/**
 * src/app/layout.tsx の title.template が「| ゲンバキャリア」を付けるので、
 * 各ページの title に同じサイト名を書くと「… | ゲンバキャリア | ゲンバキャリア」になる。
 * サイト名を含む title は { absolute: … } で返す。
 */
const APP_DIR = join(process.cwd(), "src/app")

const pages = (readdirSync(APP_DIR, { recursive: true }) as string[])
  .filter((p) => /(^|[\\/])page\.tsx$/.test(p))
  // トップページは layout と同じ階層なので template が適用されない
  .filter((p) => p !== "page.tsx")

describe("ページ title のサイト名の重複", () => {
  it("対象ページを見つけられている", () => {
    expect(pages.length).toBeGreaterThan(50)
  })

  it.each(pages)("%s", (page) => {
    const src = readFileSync(join(APP_DIR, page), "utf8")

    // export const metadata 直下 (インデント 2) の title。openGraph.title は template の対象外
    expect(src).not.toMatch(/^ {2}title: ["`].*\| ゲンバキャリア["`]/m)

    // generateMetadata で title 変数にサイト名を含めている場合は absolute で返す
    if (/const title =[^;]*?\| ゲンバキャリア/.test(src)) {
      expect(src).toContain("title: { absolute: title }")
    }
  })
})
