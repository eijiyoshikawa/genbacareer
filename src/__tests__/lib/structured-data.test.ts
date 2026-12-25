import { describe, it, expect } from "vitest"
import { generateJobPostingSchema, toJsonLdScript } from "@/lib/structured-data"

describe("toJsonLdScript", () => {
  it("escapes </script> so untrusted strings cannot break out of the script tag", () => {
    const malicious = {
      title: '</script><script>alert(document.cookie)</script>',
    }
    const html = toJsonLdScript(malicious)

    expect(html).not.toContain("</script>")
    expect(JSON.parse(html.replace(/\\u003c/g, "<"))).toEqual(malicious)
  })

  it("produces valid JSON for normal data", () => {
    const data = { "@type": "Thing", name: "テスト" }
    expect(JSON.parse(toJsonLdScript(data))).toEqual(data)
  })
})

describe("generateJobPostingSchema", () => {
  it("generates valid JSON-LD schema with all required fields", () => {
    const schema = generateJobPostingSchema({
      id: "test-id",
      title: "施工管理",
      description: "建設現場の施工管理業務を行う正社員ポジションです。",
      category: "management",
      employmentType: "full_time",
      salaryMin: 300000,
      salaryMax: 500000,
      salaryType: "monthly",
      prefecture: "東京都",
      city: "渋谷区",
      address: "渋谷1-1-1",
      publishedAt: new Date("2026-01-01"),
      createdAt: new Date("2026-01-01"),
      company: {
        name: "テスト建設株式会社",
        logoUrl: null,
        websiteUrl: "https://example.com",
      },
    })

    expect(schema["@context"]).toBe("https://schema.org")
    expect(schema["@type"]).toBe("JobPosting")
    expect(schema.title).toBe("施工管理")
    expect(schema.description).toBe("建設現場の施工管理業務を行う正社員ポジションです。")
    expect(schema.employmentType).toBe("FULL_TIME")
    expect(schema.directApply).toBe(true)
    expect(schema.industry).toBe("施工管理・建設マネジメント")

    const hiringOrg = schema.hiringOrganization as { name: string; sameAs: string[] }
    expect(hiringOrg.name).toBe("テスト建設株式会社")
    expect(hiringOrg.sameAs).toEqual(["https://example.com"])

    const identifier = schema.identifier as { value: string; name: string }
    expect(identifier.value).toBe("test-id")
    expect(identifier.name).toBe("ゲンバキャリア")

    const applicant = schema.applicantLocationRequirements as { name: string }
    expect(applicant.name).toBe("JP")
  })

  it("falls back to richer description when description is null", () => {
    const schema = generateJobPostingSchema({
      id: "test-id",
      title: "求人タイトル",
      description: null,
      category: "construction",
      employmentType: null,
      salaryMin: null,
      salaryMax: null,
      salaryType: null,
      prefecture: "大阪府",
      city: "大阪市",
      address: null,
      publishedAt: null,
      createdAt: new Date("2026-01-01"),
      company: null,
    })

    expect(schema.title).toBe("求人タイトル")
    // フォールバックは title + 勤務地 + 業種 を含む
    expect(schema.description).toContain("求人タイトル")
    expect(schema.description).toContain("大阪府")
    expect(schema.description).toContain("建築工事業")
  })

  it("uses expiresAt as validThrough when available", () => {
    const expiresAt = new Date("2026-06-01T00:00:00.000Z")
    const schema = generateJobPostingSchema({
      id: "test-id",
      title: "求人",
      description: "建設現場の施工管理業務を行う正社員ポジションです。",
      category: "construction",
      employmentType: "full_time",
      salaryMin: null,
      salaryMax: null,
      salaryType: null,
      prefecture: "東京都",
      city: null,
      address: null,
      publishedAt: new Date("2026-01-01"),
      createdAt: new Date("2026-01-01"),
      expiresAt,
      company: null,
    })
    expect(schema.validThrough).toBe(expiresAt.toISOString())
  })

  it("never returns a past validThrough for an old job without expiry", () => {
    const schema = generateJobPostingSchema({
      id: "test-id",
      title: "求人",
      description: "建設現場の施工管理業務を行う正社員ポジションです。",
      category: "construction",
      employmentType: null,
      salaryMin: null,
      salaryMax: null,
      salaryType: null,
      prefecture: "東京都",
      city: null,
      address: null,
      publishedAt: new Date("2020-01-01T00:00:00.000Z"),
      createdAt: new Date("2020-01-01T00:00:00.000Z"),
      company: null,
    })
    expect(new Date(schema.validThrough as string).getTime()).toBeGreaterThan(Date.now())
  })

  it("falls back to datePosted + 90 days when no expiry given", () => {
    // 公開直後の求人 (90 日後がまだ未来) を想定
    const datePosted = new Date(Date.now() - 24 * 60 * 60 * 1000)
    const schema = generateJobPostingSchema({
      id: "test-id",
      title: "求人",
      description: "建設現場の施工管理業務を行う正社員ポジションです。",
      category: "construction",
      employmentType: "full_time",
      salaryMin: null,
      salaryMax: null,
      salaryType: null,
      prefecture: "東京都",
      city: null,
      address: null,
      publishedAt: datePosted,
      createdAt: datePosted,
      company: null,
    })
    const ninetyDaysLater = new Date(
      datePosted.getTime() + 90 * 24 * 60 * 60 * 1000
    )
    expect(schema.validThrough).toBe(ninetyDaysLater.toISOString())
  })

  it("maps salary unit text correctly", () => {
    const schema = generateJobPostingSchema({
      id: "test-id",
      title: "アルバイト",
      description: "建設現場での補助業務。経験不問でしっかり指導します。",
      category: "construction",
      employmentType: "part_time",
      salaryMin: 1500,
      salaryMax: 2000,
      salaryType: "hourly",
      prefecture: "東京都",
      city: null,
      address: null,
      publishedAt: null,
      createdAt: new Date("2026-01-01"),
      company: null,
    })
    const salary = schema.baseSalary as {
      value: { unitText: string; minValue: number; maxValue: number }
    }
    expect(salary.value.unitText).toBe("HOUR")
    expect(salary.value.minValue).toBe(1500)
    expect(salary.value.maxValue).toBe(2000)
  })

  describe("給与の欠損・0 値", () => {
    const base = {
      id: "test-id",
      title: "土木作業員",
      description: "道路工事の現場作業。未経験からしっかり指導します。",
      category: "civil",
      employmentType: "part_time",
      prefecture: "東京都",
      city: null,
      address: null,
      publishedAt: null,
      createdAt: new Date("2026-01-01"),
      company: null,
    }
    type Salary = {
      value: { unitText: string; value?: number; minValue?: number; maxValue?: number }
    }

    it("上限だけの時給は相場で埋めず、上限を時給として出す", () => {
      const schema = generateJobPostingSchema({
        ...base,
        salaryMin: null,
        salaryMax: 1500,
        salaryType: "hourly",
      })
      expect(schema.estimatedSalary).toBeUndefined()
      const s = schema.baseSalary as Salary
      expect(s.value).toMatchObject({ value: 1500, unitText: "HOUR" })
    })

    it("給与が無い求人には給与を出さない", () => {
      const schema = generateJobPostingSchema({
        ...base,
        salaryMin: null,
        salaryMax: null,
        salaryType: null,
      })
      expect(schema.baseSalary).toBeUndefined()
      expect(schema.estimatedSalary).toBeUndefined()
    })

    it("上限 0 は未入力扱い (minValue > maxValue を出さない)", () => {
      const schema = generateJobPostingSchema({
        ...base,
        salaryMin: 250000,
        salaryMax: 0,
        salaryType: "monthly",
      })
      const s = schema.baseSalary as Salary
      expect(s.value.maxValue).toBeUndefined()
      expect(s.value.value).toBe(250000)
    })
  })

  it("uses tags as keywords and benefits as jobBenefits", () => {
    const schema = generateJobPostingSchema({
      id: "test-id",
      title: "鳶職",
      description: "高所作業を中心に、土木現場全般の業務を担当いただきます。",
      category: "construction",
      employmentType: "full_time",
      salaryMin: 280000,
      salaryMax: null,
      salaryType: "monthly",
      prefecture: "東京都",
      city: null,
      address: null,
      publishedAt: null,
      createdAt: new Date("2026-01-01"),
      tags: ["未経験OK", "資格取得支援"],
      benefits: ["社会保険完備", "資格手当", "通勤手当"],
      company: null,
    })
    expect(schema.keywords).toBe("未経験OK, 資格取得支援")
    expect(schema.jobBenefits).toEqual([
      "社会保険完備",
      "資格手当",
      "通勤手当",
    ])
  })

  it("salaryMax が null のときは value (単一値) を出力し、minValue/maxValue は出さない", () => {
    // Search Console の警告対策: minValue 単独は schema.org 違反
    const schema = generateJobPostingSchema({
      id: "test-id",
      title: "鳶職",
      description: "高所作業を中心に、土木現場全般の業務を担当いただきます。",
      category: "construction",
      employmentType: "full_time",
      salaryMin: 280000,
      salaryMax: null,
      salaryType: "monthly",
      prefecture: "東京都",
      city: null,
      address: null,
      publishedAt: null,
      createdAt: new Date("2026-01-01"),
      company: null,
    })
    const salary = schema.baseSalary as {
      value: {
        unitText: string
        value?: number
        minValue?: number
        maxValue?: number
      }
    }
    expect(salary.value.value).toBe(280000)
    expect(salary.value.minValue).toBeUndefined()
    expect(salary.value.maxValue).toBeUndefined()
    expect(salary.value.unitText).toBe("MONTH")
  })

  it("salaryMin == salaryMax のときも value 単一値で扱う（無意味な範囲を作らない）", () => {
    const schema = generateJobPostingSchema({
      id: "test-id",
      title: "技能職",
      description: "建設現場での技能職を募集します。",
      category: "construction",
      employmentType: "full_time",
      salaryMin: 250000,
      salaryMax: 250000,
      salaryType: "monthly",
      prefecture: "東京都",
      city: null,
      address: null,
      publishedAt: null,
      createdAt: new Date("2026-01-01"),
      company: null,
    })
    const salary = schema.baseSalary as {
      value: { value?: number; minValue?: number; maxValue?: number }
    }
    expect(salary.value.value).toBe(250000)
    expect(salary.value.minValue).toBeUndefined()
    expect(salary.value.maxValue).toBeUndefined()
  })

  it("requiredExperience が無いときは experienceRequirements 自体を出力しない", () => {
    // Search Console 警告対策: monthsOfExperience は正の値必須なので、
    // 経験不問なら experienceRequirements プロパティを省略する。
    const schema = generateJobPostingSchema({
      id: "test-id",
      title: "未経験OK 鳶職",
      description: "未経験から始められる建設業の求人です。",
      category: "construction",
      employmentType: "full_time",
      salaryMin: 250000,
      salaryMax: 350000,
      salaryType: "monthly",
      prefecture: "東京都",
      city: null,
      address: null,
      publishedAt: null,
      createdAt: new Date("2026-01-01"),
      company: null,
    })
    expect(schema.experienceRequirements).toBeUndefined()
  })

  it("requiredExperience='経験不問' のときも experienceRequirements を出さない", () => {
    const schema = generateJobPostingSchema({
      id: "test-id",
      title: "鳶職",
      description: "建設業の求人です。",
      category: "construction",
      employmentType: "full_time",
      salaryMin: 250000,
      salaryMax: 350000,
      salaryType: "monthly",
      prefecture: "東京都",
      city: null,
      address: null,
      publishedAt: null,
      createdAt: new Date("2026-01-01"),
      requiredExperience: "経験不問",
      company: null,
    })
    expect(schema.experienceRequirements).toBeUndefined()
  })

  it("requiredExperience='3年以上' なら正の monthsOfExperience を出力", () => {
    const schema = generateJobPostingSchema({
      id: "test-id",
      title: "施工管理",
      description: "建設業の求人です。",
      category: "management",
      employmentType: "full_time",
      salaryMin: 350000,
      salaryMax: 500000,
      salaryType: "monthly",
      prefecture: "東京都",
      city: null,
      address: null,
      publishedAt: null,
      createdAt: new Date("2026-01-01"),
      requiredExperience: "3年以上",
      company: null,
    })
    const exp = schema.experienceRequirements as {
      "@type": string
      monthsOfExperience: number
    }
    expect(exp["@type"]).toBe("OccupationalExperienceRequirements")
    expect(exp.monthsOfExperience).toBe(36)
  })

  it("maps various employment types correctly", () => {
    const cases = [
      ["full_time", "FULL_TIME"],
      ["part_time", "PART_TIME"],
      ["contract", "CONTRACTOR"],
      ["temporary", "TEMPORARY"],
      ["intern", "INTERN"],
      ["unknown_value", "OTHER"],
    ] as const

    for (const [input, expected] of cases) {
      const schema = generateJobPostingSchema({
        id: "x",
        title: "x",
        description: "建設現場の施工管理業務を行う正社員ポジションです。",
        category: "construction",
        employmentType: input,
        salaryMin: null,
        salaryMax: null,
        salaryType: null,
        prefecture: "東京都",
        city: null,
        address: null,
        publishedAt: null,
        createdAt: new Date("2026-01-01"),
        company: null,
      })
      expect(schema.employmentType).toBe(expected)
    }
  })

  it("uses helloworkId as identifier when available", () => {
    const schema = generateJobPostingSchema({
      id: "internal-id",
      title: "施工管理",
      description: "建設現場の施工管理業務を行う正社員ポジションです。",
      category: "management",
      employmentType: "full_time",
      salaryMin: null,
      salaryMax: null,
      salaryType: null,
      prefecture: "東京都",
      city: null,
      address: null,
      publishedAt: null,
      createdAt: new Date("2026-01-01"),
      helloworkId: "HW-12345",
      company: null,
    })
    const identifier = schema.identifier as { value: string }
    expect(identifier.value).toBe("HW-12345")
  })
})

describe("説明文が無い求人の構造化データ", () => {
  it("雇用形態を内部コードではなく日本語で書く", () => {
    const schema = generateJobPostingSchema({
      id: "x",
      title: "型枠大工",
      description: null,
      category: "construction",
      employmentType: "full_time",
      salaryMin: null,
      salaryMax: null,
      salaryType: null,
      prefecture: "東京都",
      city: null,
      address: null,
      publishedAt: null,
      createdAt: new Date("2026-01-01"),
      company: null,
    })
    expect(schema.description).toContain("雇用形態: フルタイム")
    expect(schema.description).not.toContain("full_time")
  })
})
