import { describe, it, expect } from "vitest"
import {
  findUnsupportedVideoUrl,
  isAllowedVideoUrl,
  parseVideoUrl,
  parseVideoUrls,
} from "@/lib/video-embed"

describe("parseVideoUrl", () => {
  it("YouTube は横長（portrait=false）", () => {
    const v = parseVideoUrl("https://youtu.be/abcdefghijk")
    expect(v?.provider).toBe("youtube")
    expect(v?.embedUrl).toBe("https://www.youtube.com/embed/abcdefghijk")
    expect(v?.portrait).toBe(false)
  })

  it("YouTube Shorts も embed に正規化される", () => {
    const v = parseVideoUrl("https://www.youtube.com/shorts/abcdefghijk")
    expect(v?.provider).toBe("youtube")
    expect(v?.embedUrl).toBe("https://www.youtube.com/embed/abcdefghijk")
    expect(v?.portrait).toBe(false)
  })

  it("TikTok は縦型（portrait=true）", () => {
    const v = parseVideoUrl(
      "https://www.tiktok.com/@user/video/1234567890123456789"
    )
    expect(v?.provider).toBe("tiktok")
    expect(v?.embedUrl).toBe(
      "https://www.tiktok.com/embed/v2/1234567890123456789"
    )
    expect(v?.portrait).toBe(true)
  })

  it("Vimeo は横長（portrait=false）", () => {
    const v = parseVideoUrl("https://vimeo.com/123456789")
    expect(v?.provider).toBe("vimeo")
    expect(v?.embedUrl).toBe("https://player.vimeo.com/video/123456789")
    expect(v?.portrait).toBe(false)
  })

  it("Instagram の投稿 /p/ は縦型 embed になる", () => {
    const v = parseVideoUrl("https://www.instagram.com/p/AbCdEf123/")
    expect(v?.provider).toBe("instagram")
    expect(v?.embedUrl).toBe("https://www.instagram.com/p/AbCdEf123/embed/")
    expect(v?.portrait).toBe(true)
  })

  it("Instagram のリール /reel/ も種別を保持して embed 化", () => {
    const v = parseVideoUrl("https://www.instagram.com/reel/XyZ_987/")
    expect(v?.provider).toBe("instagram")
    expect(v?.embedUrl).toBe("https://www.instagram.com/reel/XyZ_987/embed/")
    expect(v?.portrait).toBe(true)
  })

  it("未対応 URL は null", () => {
    expect(parseVideoUrl("https://example.com/foo")).toBeNull()
    expect(parseVideoUrl("not a url")).toBeNull()
  })
})

describe("parseVideoUrls", () => {
  it("対応分だけ抽出し、未対応はスキップする", () => {
    const out = parseVideoUrls([
      "https://youtu.be/abcdefghijk",
      "https://example.com/x",
      "https://www.instagram.com/reel/XyZ_987/",
    ])
    expect(out).toHaveLength(2)
    expect(out.map((v) => v.provider)).toEqual(["youtube", "instagram"])
  })
})

describe("isAllowedVideoUrl / findUnsupportedVideoUrl (求人に登録できる動画 URL)", () => {
  it.each([
    "https://youtu.be/abcdefghijk",
    "https://www.youtube.com/watch?v=abcdefghijk",
    "https://www.youtube.com/shorts/abcdefghijk",
    "https://www.tiktok.com/@user/video/1234567890123456789",
    "https://vimeo.com/123456789",
    "https://www.instagram.com/reel/Cabc123_-x/",
  ])("対応サービスの動画ページは登録できる: %s", (url) => {
    expect(isAllowedVideoUrl(url)).toBe(true)
  })

  // 回帰テスト: 以前は URL の形をしていれば何でも保存でき、構造化データと
  // 動画サイトマップにそのまま出ていた。
  it.each([
    ["無関係な外部サイト", "https://example.com/video.mp4"],
    ["ホスト名が似ているだけの別サイト", "https://evilyoutube.com/watch?v=abcdefghijk"],
    ["対応サービスを装ったサブドメイン", "https://youtube.com.example.com/watch?v=abcdefghijk"],
    ["チャンネルのトップページ", "https://www.youtube.com/@example_construction"],
    ["短縮 URL (動画 ID が取れない)", "https://vm.tiktok.com/ZSabcdef/"],
    ["javascript: スキーム", "javascript://youtube.com/watch?v=abcdefghijk"],
    ["data: スキーム", "data:text/html,<script>alert(1)</script>"],
    ["URL ではない文字列", "youtube"],
  ])("%s は登録できない", (_label, url) => {
    expect(isAllowedVideoUrl(url)).toBe(false)
    expect(parseVideoUrl(url)).toBeNull()
  })

  it("登録できない URL のうち最初の 1 件を返す", () => {
    expect(
      findUnsupportedVideoUrl([
        "https://youtu.be/abcdefghijk",
        "https://example.com/a",
        "https://example.com/b",
      ])
    ).toBe("https://example.com/a")
  })

  it("すべて登録できる / 空なら null", () => {
    expect(findUnsupportedVideoUrl(["https://youtu.be/abcdefghijk"])).toBeNull()
    expect(findUnsupportedVideoUrl([])).toBeNull()
  })
})
