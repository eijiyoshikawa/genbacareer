import { describe, expect, it } from "vitest"
import { sanitizeOgText } from "@/lib/og-text"

describe("sanitizeOgText", () => {
  it("≪≫ を CJK 括弧に置換する", () => {
    expect(sanitizeOgText("≪急募≫大工")).toBe("《急募》大工")
  })

  it("本番で 400 になった幾何学記号・罫線を除去する", () => {
    expect(sanitizeOgText("型枠大工◇日払い□寮完備")).toBe("型枠大工日払い寮完備")
    expect(sanitizeOgText("◇＋手当あり")).toBe("＋手当あり")
    expect(sanitizeOgText("土木作業員│◇日給1.5万")).toBe("土木作業員日給1.5万")
    expect(sanitizeOgText("★☆未経験OK★☆ ◆◇ 月給30万")).toBe("未経験OK 月給30万")
  })

  it("取得できない二重矢印は単線矢印に置き換え、その他の特殊矢印は落とす", () => {
    expect(sanitizeOgText("大阪⇔京都 送迎あり")).toBe("大阪↔京都 送迎あり")
    expect(sanitizeOgText("見習い⇒職長")).toBe("見習い→職長")
    expect(sanitizeOgText("⇦戻る ↻更新")).toBe("←戻る 更新")
    expect(sanitizeOgText("経験者→優遇 ↑昇給")).toBe("経験者→優遇 ↑昇給")
  })

  it("通常の日本語・【】・全角記号・絵文字はそのまま残す", () => {
    const s = "【正社員】施工管理（東京都）月給30万円〜／賞与あり！🏠"
    expect(sanitizeOgText(s)).toBe(s)
  })

  it("truncate で分断された孤立サロゲートを除去する", () => {
    expect(sanitizeOgText("重機オペレーター\ud83c")).toBe("重機オペレーター")
  })

  it("本番で 400 になった二重矢印・数学記号を取得できる字形に置き換える", () => {
    expect(sanitizeOgText("日勤⇔夜勤")).toBe("日勤↔夜勤")
    expect(sanitizeOgText("未経験⇒正社員登用")).toBe("未経験→正社員登用")
    expect(sanitizeOgText("月給≧25万円 年収≒400万")).toBe("月給≥25万円 年収≈400万")
    expect(sanitizeOgText("室温25℃")).toBe("室温25°C")
  })

  it("基本の矢印は残し、置き換え先の無い矢印は除去する", () => {
    expect(sanitizeOgText("→←↑↓↔↕")).toBe("→←↑↓↔↕")
    expect(sanitizeOgText("↻日払い⇶")).toBe("日払い")
  })
})
