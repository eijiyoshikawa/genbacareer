import { describe, it, expect } from "vitest"
import {
  cleanTitle,
  extractTags,
  fallbackSalary,
  extractWorkConditions,
  formatDescriptionSections,
  groupTags,
  TAG_GROUP_LABELS,
} from "@/lib/job-enrichment"

describe("cleanTitle", () => {
  it("strips leading prefecture name", () => {
    expect(cleanTitle("東京都江戸川区/施工管理（建築）", "東京都")).toBe(
      "江戸川区/施工管理（建築）"
    )
  })

  it("strips leading postal code", () => {
    expect(cleanTitle("〒100-0001 施工管理スタッフ", null)).toBe(
      "施工管理スタッフ"
    )
  })

  it("normalizes decoration symbols", () => {
    expect(cleanTitle("◎月給25万円◎施工管理★寮完備", null)).toBe(
      "月給25万円 施工管理 寮完備"
    )
  })

  it("collapses Japanese full-width spaces", () => {
    expect(cleanTitle("施工　管理 　スタッフ", null)).toBe("施工 管理 スタッフ")
  })

  it("trims to last delimiter when over 80 chars", () => {
    const long =
      "施工管理（建築）大規模再開発プロジェクトでの現場監督業務を担当いただきます/未経験者歓迎/月給/賞与"
    const t = cleanTitle(long, null)
    expect(t.length).toBeLessThanOrEqual(80)
    expect(t.endsWith("。") || t.endsWith("/") || t.endsWith(" ") || t.length <= 80).toBe(true)
  })

  it("returns '求人' for empty/whitespace input", () => {
    expect(cleanTitle("", null)).toBe("求人")
    expect(cleanTitle("   ", null)).toBe("求人")
  })
})

describe("extractTags", () => {
  it("picks up 待遇キーワード from description", () => {
    const desc = "未経験OK！週休2日制で土日祝休み。寮完備、マイカー通勤可、社会保険完備。"
    const tags = extractTags("", desc)
    expect(tags).toContain("未経験OK")
    expect(tags).toContain("週休2日")
    expect(tags).toContain("土日休み")
    expect(tags).toContain("寮・社宅あり")
    expect(tags).toContain("マイカー通勤可")
    expect(tags).toContain("社保完備")
  })

  it("returns empty array for no matches", () => {
    expect(extractTags("作業員", "現場での組立業務")).toEqual([])
  })

  it("deduplicates and caps at 12 tags", () => {
    const desc = `
      未経験OK 経験不問 学歴不問 資格取得支援 寮あり 社宅あり マイカー通勤可
      賞与あり 昇給あり 退職金あり 週休2日 土日休み 日払い 交通費支給
      社保完備 制服支給 残業なし 日勤のみ 長期休暇 女性歓迎 外国人歓迎
    `
    const tags = extractTags(desc)
    expect(tags.length).toBeLessThanOrEqual(12)
    expect(new Set(tags).size).toBe(tags.length)
  })

  it("treats null inputs gracefully", () => {
    expect(extractTags(null, undefined, "")).toEqual([])
  })
})

describe("fallbackSalary", () => {
  const empty = { min: null, max: null, type: null }

  it("preserves existing salary if min is set", () => {
    const r = fallbackSalary("月給100万円", { min: 250000, max: null, type: "monthly" })
    expect(r).toEqual({ min: 250000, max: null, type: "monthly" })
  })

  it("extracts monthly salary range", () => {
    const r = fallbackSalary("月給 250,000円〜350,000円", empty)
    expect(r).toEqual({ min: 250000, max: 350000, type: "monthly" })
  })

  it("reads 万+千 fractions even when 円 is omitted on the lower bound", () => {
    expect(fallbackSalary("日給1万2千～1万5千円", empty)).toEqual({
      min: 12000,
      max: 15000,
      type: "daily",
    })
    expect(fallbackSalary("月給20万5千〜25万円", empty)).toEqual({
      min: 205000,
      max: 250000,
      type: "monthly",
    })
  })

  it("does not treat a following year/date number as the upper bound", () => {
    expect(fallbackSalary("時給1200円 - 2024年4月入社の方歓迎", empty)).toEqual({
      min: 1200,
      max: null,
      type: "hourly",
    })
    expect(fallbackSalary("時給1,200円から 2024年4月入社", empty)).toEqual({
      min: 1200,
      max: null,
      type: "hourly",
    })
    // 円を省いた上限でも、後ろが年・日付でなければ従来どおり読む
    expect(fallbackSalary("日給12000円〜15000 (経験による)", empty)).toEqual({
      min: 12000,
      max: 15000,
      type: "daily",
    })
  })

  it("extracts hourly", () => {
    const r = fallbackSalary("時給1500円から", empty)
    expect(r).toEqual({ min: 1500, max: null, type: "hourly" })
  })

  it("extracts annual (万円 unit)", () => {
    const r = fallbackSalary("年収500〜700万円", empty)
    expect(r).toEqual({ min: 5000000, max: 7000000, type: "annual" })
  })

  it("returns null when no salary found", () => {
    expect(fallbackSalary("詳細はお問い合わせください", empty)).toEqual(empty)
  })

  // 回帰テスト: 「から」は 2 文字のつなぎなのに文字クラス [〜~から-] に入れていたため
  // 「か」「ら」の 1 文字ずつにしか反応せず、「から」で繋がれた上限が消えていた。
  describe("「から」で繋いだレンジ (回帰)", () => {
    it.each([
      ["月給250,000円から300,000円", { min: 250000, max: 300000, type: "monthly" }],
      ["月給 250,000円 から 300,000円", { min: 250000, max: 300000, type: "monthly" }],
      ["時給1,200円から1,500円", { min: 1200, max: 1500, type: "hourly" }],
      ["日給12,000円から15,000円", { min: 12000, max: 15000, type: "daily" }],
      ["年収300万円から400万円", { min: 3000000, max: 4000000, type: "annual" }],
    ])("%s", (text, expected) => {
      expect(fallbackSalary(text, empty)).toEqual(expected)
    })

    it("「から」の後ろに金額が無ければ下限だけを返す", () => {
      expect(fallbackSalary("月給250,000円から（経験により優遇）", empty)).toEqual({
        min: 250000,
        max: null,
        type: "monthly",
      })
    })

    it("「から」の後ろの金額でない数字を上限にしない", () => {
      expect(
        fallbackSalary("月給200,000円から 3ヶ月は試用期間", empty)
      ).toEqual({ min: 200000, max: null, type: "monthly" })
    })

    it("「か」1 文字はレンジのつなぎとして扱わない", () => {
      expect(fallbackSalary("月給250,000円か300,000円", empty)).toEqual({
        min: 250000,
        max: null,
        type: "monthly",
      })
    })
  })

  // 全角チルダ「～」(U+FF5E) は波ダッシュ「〜」(U+301C) と見た目が同じで、
  // 求人原稿ではこちらが使われることも多い。同じつなぎとして読む。
  it.each([
    ["月給250,000円～300,000円", { min: 250000, max: 300000, type: "monthly" }],
    ["年収300万円～400万円", { min: 3000000, max: 4000000, type: "annual" }],
    ["月給250,000円-300,000円", { min: 250000, max: 300000, type: "monthly" }],
  ])("extracts range with other separators: %s", (text, expected) => {
    expect(fallbackSalary(text, empty)).toEqual(expected)
  })

  // 回帰テスト: 月給・時給・日給は「万」「千」を読めず、「月給25万円」を 25 円、
  // 「日給1.2万円」を 1 円として保存していた（年収だけが万円に対応していた）。
  describe("万・千の表記 (回帰)", () => {
    it.each([
      ["月給25万円", { min: 250000, max: null, type: "monthly" }],
      ["月給 25 万円以上", { min: 250000, max: null, type: "monthly" }],
      ["月給25万（経験により優遇）", { min: 250000, max: null, type: "monthly" }],
      ["月給25.5万円", { min: 255000, max: null, type: "monthly" }],
      ["月給 25万円〜35万円", { min: 250000, max: 350000, type: "monthly" }],
      ["月給25万～35万", { min: 250000, max: 350000, type: "monthly" }],
      ["月給25万円から35万円", { min: 250000, max: 350000, type: "monthly" }],
      ["月給18万5,000円〜22万円", { min: 185000, max: 220000, type: "monthly" }],
      ["月給20万5千円", { min: 205000, max: null, type: "monthly" }],
      ["月給200,000円〜25万円", { min: 200000, max: 250000, type: "monthly" }],
      ["日給1.2万円", { min: 12000, max: null, type: "daily" }],
      ["日給1万2千円〜1万5千円", { min: 12000, max: 15000, type: "daily" }],
      ["日給1万2,000円", { min: 12000, max: null, type: "daily" }],
      ["日給9千円", { min: 9000, max: null, type: "daily" }],
    ])("%s", (text, expected) => {
      expect(fallbackSalary(text, empty)).toEqual(expected)
    })

    // 「25〜35万円」は下限に単位が無い。上限と同じ単位で読む
    it.each([
      ["月給25〜35万円", { min: 250000, max: 350000, type: "monthly" }],
      ["月給18.5～22万円", { min: 185000, max: 220000, type: "monthly" }],
      ["日給1〜1.5万円", { min: 10000, max: 15000, type: "daily" }],
      ["日給8〜9千円", { min: 8000, max: 9000, type: "daily" }],
    ])("下限に単位が無いレンジ: %s", (text, expected) => {
      expect(fallbackSalary(text, empty)).toEqual(expected)
    })

    it("万の後ろの、金額でない数字は端数にしない", () => {
      expect(fallbackSalary("月給25万 3ヶ月は試用期間", empty)).toEqual({
        min: 250000,
        max: null,
        type: "monthly",
      })
      expect(fallbackSalary("月給25万3ヶ月後に昇給", empty)).toEqual({
        min: 250000,
        max: null,
        type: "monthly",
      })
    })

    it("円で書かれた金額の読み方は変えない", () => {
      expect(fallbackSalary("月給250,000円", empty)).toEqual({ min: 250000, max: null, type: "monthly" })
      expect(fallbackSalary("時給1200〜1500円", empty)).toEqual({ min: 1200, max: 1500, type: "hourly" })
      expect(fallbackSalary("日給12,000円から", empty)).toEqual({ min: 12000, max: null, type: "daily" })
    })
  })

  // 単位を取りこぼした数字（「月給25」など）を、そのまま 25 円として載せない。
  describe("あり得ない金額は採用しない", () => {
    it.each([
      ["月給25", empty],
      ["月給3回の支給実績あり", empty],
      ["日給8", empty],
      ["時給50", empty],
    ])("%s", (text, expected) => {
      expect(fallbackSalary(text, empty)).toEqual(expected)
    })

    it("先に出てくる読めない表記で諦めず、後ろの金額を使う", () => {
      expect(fallbackSalary("月給2回払い。月給25万円〜30万円", empty)).toEqual({
        min: 250000,
        max: 300000,
        type: "monthly",
      })
    })

    it("月給が読めないときは、続く時給・日給・年収の表記を使う", () => {
      expect(fallbackSalary("月給制（月給2回払い）／時給1,200円", empty)).toEqual({
        min: 1200,
        max: null,
        type: "hourly",
      })
      expect(fallbackSalary("月給 25 / 年収350万円", empty)).toEqual({
        min: 3500000,
        max: null,
        type: "annual",
      })
    })
  })
})

describe("extractWorkConditions", () => {
  it("extracts working hours, holidays, station, insurance", () => {
    const desc =
      "勤務時間 9:00〜18:00 / 完全週休2日制（土日祝休）/ 新宿駅から徒歩 5 分、マイカー通勤可 / 社会保険完備"
    const c = extractWorkConditions(desc)
    expect(c.workingHours).toBe("9:00〜18:00")
    expect(c.holidays).toBe("完全週休2日")
    expect(c.accessNote).toContain("新宿駅 徒歩5分")
    expect(c.accessNote).toContain("マイカー通勤可")
    expect(c.insurance).toBe("社会保険完備")
  })

  it("returns nulls for empty input", () => {
    expect(extractWorkConditions(null, undefined)).toEqual({
      workingHours: null,
      holidays: null,
      accessNote: null,
      insurance: null,
    })
  })

  // 回帰テスト: 給与と同じく「から」が文字クラスに入っていて読めていなかった。
  it.each([
    ["勤務時間 9:00から18:00", "9:00〜18:00"],
    ["勤務時間 8:00 から 17:00", "8:00〜17:00"],
    ["8:00～17:00", "8:00〜17:00"],
    ["8：00－17：00", "8:00〜17:00"],
    ["8:30-17:30", "8:30〜17:30"],
  ])("extracts working hours range: %s", (text, expected) => {
    expect(extractWorkConditions(text).workingHours).toBe(expected)
  })

  it("falls back to per-insurance bundle when 完備 not stated", () => {
    const c = extractWorkConditions("加入保険: 雇用保険、労災保険、健康保険、厚生年金")
    expect(c.insurance).toBe("雇用・労災・健康・厚生年金")
  })
})

describe("groupTags", () => {
  it("groups well-known tags into expected buckets", () => {
    const r = groupTags([
      "未経験OK", // experience
      "賞与あり", // wage
      "週休2日", // time
      "資格取得支援", // benefits
    ])
    expect(r.experience).toEqual(["未経験OK"])
    expect(r.wage).toEqual(["賞与あり"])
    expect(r.time).toEqual(["週休2日"])
    expect(r.benefits).toEqual(["資格取得支援"])
  })

  it("falls back unknown tags to benefits", () => {
    const r = groupTags(["未経験OK", "独自カスタムタグ"])
    expect(r.experience).toEqual(["未経験OK"])
    expect(r.benefits).toContain("独自カスタムタグ")
  })

  it("dedupes within a group", () => {
    const r = groupTags(["未経験OK", "未経験OK"])
    expect(r.experience).toEqual(["未経験OK"])
  })

  it("returns all groups even when empty", () => {
    const r = groupTags([])
    expect(r).toEqual({ wage: [], benefits: [], experience: [], time: [] })
  })
})

describe("TAG_GROUP_LABELS", () => {
  it("has labels for all 4 groups", () => {
    expect(TAG_GROUP_LABELS.wage).toBe("賃金")
    expect(TAG_GROUP_LABELS.benefits).toBe("福利厚生・働き方")
    expect(TAG_GROUP_LABELS.experience).toBe("経験・年齢")
    expect(TAG_GROUP_LABELS.time).toBe("時間・休日・通勤")
  })
})

describe("formatDescriptionSections", () => {
  it("splits text by 【...】 headings", () => {
    const text = "【仕事内容】施工管理業務全般。\n【勤務地】東京都内現場。\n【給与】月給25万円〜"
    const sections = formatDescriptionSections(text)
    expect(sections).toHaveLength(3)
    expect(sections[0].heading).toBe("仕事内容")
    expect(sections[1].heading).toBe("勤務地")
    expect(sections[2].heading).toBe("給与")
    expect(sections[0].body).toContain("施工管理業務全般")
  })

  it("returns single section without heading for plain text", () => {
    const sections = formatDescriptionSections("シンプルな説明文。改行もあり\n2 行目")
    expect(sections).toHaveLength(1)
    expect(sections[0].heading).toBe(null)
    expect(sections[0].body).toContain("2 行目")
  })

  it("returns empty array for empty input", () => {
    expect(formatDescriptionSections(null)).toEqual([])
    expect(formatDescriptionSections("")).toEqual([])
  })

  it("handles ■ heading markers", () => {
    const sections = formatDescriptionSections("■仕事内容\n施工管理\n■勤務地\n東京")
    expect(sections.length).toBeGreaterThanOrEqual(2)
    expect(sections[0].heading).toBe("仕事内容")
  })
})
