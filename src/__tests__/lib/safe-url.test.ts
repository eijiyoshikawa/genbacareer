import { describe, it, expect } from "vitest"
import { isSafeHttpsUrl } from "@/lib/safe-url"
import { parseSchedulingUrls } from "@/lib/scheduling-urls"

describe("isSafeHttpsUrl", () => {
  it.each([
    "https://example.com/logo.png",
    "https://abcdefghijklmnopqrst.supabase.co/storage/v1/object/public/company-media/logo/a.webp",
    "https://images.unsplash.com/photo-1?auto=format&w=1200",
    "https://calendar.app.google/abc",
  ])("https の公開 URL は通す: %s", (url) => {
    expect(isSafeHttpsUrl(url)).toBe(true)
  })

  it.each([
    ["http", "http://example.com/logo.png"],
    ["javascript:", "javascript:alert(1)"],
    ["data:", "data:image/svg+xml;base64,AAAA"],
    ["file:", "file:///etc/passwd"],
    ["相対パス", "/images/logo.png"],
    ["空文字", ""],
    ["localhost", "https://localhost/a.png"],
    ["*.localhost", "https://app.localhost/a.png"],
    ["127.0.0.1", "https://127.0.0.1/a.png"],
    ["127.x", "https://127.1.2.3/a.png"],
    ["0.0.0.0", "https://0.0.0.0/a.png"],
    ["10.x", "https://10.0.0.5/a.png"],
    ["172.16.x", "https://172.16.0.1/a.png"],
    ["172.31.x", "https://172.31.255.1/a.png"],
    ["192.168.x", "https://192.168.1.1/a.png"],
    ["リンクローカル (クラウドのメタデータ)", "https://169.254.169.254/latest/meta-data"],
    ["IPv6 ループバック", "https://[::1]/a.png"],
    ["IPv6 ユニークローカル", "https://[fd12:3456:789a::1]/a.png"],
    ["IPv6 リンクローカル", "https://[fe80::1]/a.png"],
  ])("%s は通さない", (_label, url) => {
    expect(isSafeHttpsUrl(url)).toBe(false)
  })

  it("プライベート範囲に見えるだけの公開アドレスは通す", () => {
    expect(isSafeHttpsUrl("https://172.15.0.1/a.png")).toBe(true)
    expect(isSafeHttpsUrl("https://172.32.0.1/a.png")).toBe(true)
    expect(isSafeHttpsUrl("https://10.example.com/a.png")).toBe(false) // 先頭が 10. のホスト名は安全側で拒否
  })

  it.each([
    "https://[::ffff:127.0.0.1]/a.png",
    "https://[::ffff:a9fe:a9fe]/a.png",
    "https://[::127.0.0.1]/a.png",
    "https://[64:ff9b::7f00:1]/a.png",
    "https://localhost./a.png",
    "https://0.0.0.1/a.png",
    "https://100.64.0.1/a.png",
  ])("IPv4 射影アドレスや末尾ドットなどの抜け道も通さない: %s", (url) => {
    expect(isSafeHttpsUrl(url)).toBe(false)
  })

  it("末尾ドット付きの公開ホストや 100.64/10 の外側は通す", () => {
    expect(isSafeHttpsUrl("https://example.com./a.png")).toBe(true)
    expect(isSafeHttpsUrl("https://100.128.0.1/a.png")).toBe(true)
  })

  it("500 文字を超える URL は通さない", () => {
    expect(isSafeHttpsUrl(`https://example.com/${"a".repeat(500)}`)).toBe(false)
  })
})

describe("parseSchedulingUrls (表示側も同じ基準)", () => {
  it("安全でない URL の行だけを落とす", () => {
    const parsed = parseSchedulingUrls([
      { name: "Google カレンダー", url: "https://calendar.app.google/abc" },
      { name: "社内", url: "https://192.168.0.10/schedule" },
      { name: "http", url: "http://example.com/schedule" },
      { name: "IPv6 ループバック", url: "https://[::1]/schedule" },
    ])
    expect(parsed.map((p) => p.name)).toEqual(["Google カレンダー"])
  })
})
