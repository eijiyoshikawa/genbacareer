import { describe, it, expect, vi } from "vitest"
import {
  LET_AGENCY_COMPANY_ID,
  LET_AGENCY_COMPANY_NAME,
  isLetAgencyJob,
  jobSourceLabel,
  letJobAdminUrl,
  letJobIdOf,
} from "@/lib/let-agency"
import {
  cleanLetTitle,
  letJobSchema,
  letJobUuid,
  mapLetCategory,
  mapLetJob,
  type LetJob,
} from "@/lib/let-jobs/map"
import {
  importLetJobs,
  parseLetJobsResponse,
  planLetJobSync,
  type ExistingLetJob,
} from "@/lib/let-jobs/import"

const LET_ID = "11111111-1111-4111-8111-111111111111"

/** 人事システムが返す 1 件 (JSON のまま) */
const raw = (over: Record<string, unknown> = {}) => ({
  id: LET_ID,
  title: "【当社】施工管理(土木)",
  jobCategoryMajor: "施工管理",
  jobCategoryDetail: "土木施工管理",
  prefecture: "大阪府",
  city: "大阪市中央区",
  workplaceChangeScope: "当社の本社および近畿圏の各現場",
  remoteWork: null,
  employmentType: "正社員",
  contractTerm: null,
  trialPeriod: "あり",
  trialPeriodDetail: "3か月(条件変更なし)",
  description: "当社は創業 50 年。公共工事の現場をお任せします。",
  descriptionChangeScope: "会社の定める業務",
  salaryType: "月給",
  salaryMinMan: 30,
  salaryMaxMan: 45,
  annualIncomeMinMan: 450,
  annualIncomeMaxMan: 700,
  workingHours: "8:00〜17:00",
  breakTime: "90分",
  overtime: "月20時間",
  overtimeAllowance: "全額支給",
  holidays: "土日祝(年間休日120日)",
  socialInsurance: "完備",
  benefits: "・資格手当\n■ 社員寮あり\n",
  smokingPolicy: "屋内禁煙",
  requiredCertifications: ["1級土木施工管理技士"],
  experienceRequirement: "経験者優遇",
  headcount: 2,
  workConditionTags: ["土日祝休み", "転勤なし", "土日祝休み"],
  sellingPoints: "定着率 95%。年間休日 120 日。",
  updatedAt: "2026-12-01T03:00:00Z",
  ...over,
})

const parse = (over: Record<string, unknown> = {}): LetJob => letJobSchema.parse(raw(over))

const mapped = (over: Record<string, unknown> = {}) => {
  const r = mapLetJob(parse(over))
  if (!r.ok) throw new Error(`取り込まれない: ${r.reason}`)
  return r.job
}

describe("紹介求人: 人事システムの求人を写す", () => {
  it("基本の項目 (職種・雇用形態・給与は円・勤務地) を写す", () => {
    const j = mapped()
    expect(j.title).toBe("施工管理(土木)")
    expect(j.category).toBe("management")
    expect(j.subcategory).toBe("土木施工管理")
    expect(j.employmentType).toBe("full_time")
    expect([j.salaryType, j.salaryMin, j.salaryMax]).toEqual(["monthly", 300_000, 450_000])
    expect([j.prefecture, j.city]).toEqual(["大阪府", "大阪市中央区"])
    expect(j.workHours).toBe("8:00〜17:00")
    expect(j.workHoursNotes).toBe("休憩 90分 ／ 残業 月20時間 ／ 残業手当 全額支給")
    expect(j.holidays).toBe("土日祝(年間休日120日)")
    expect(j.insurance).toBe("完備")
    expect(j.smokingPolicy).toBe("屋内禁煙")
    expect(j.trialPeriod).toBe("あり（3か月(条件変更なし)）")
    expect(j.requiredExperience).toBe("経験者優遇\n必要な資格: 1級土木施工管理技士")
    expect(j.requirements).toBeNull()
    expect(j.recruitmentCount).toBe("2名")
    expect(j.benefits).toEqual(["資格手当", "社員寮あり"])
    expect(j.tags).toEqual(["土日祝休み", "転勤なし"])
  })

  it("仕事内容は「ポイント → 仕事内容 → 想定年収・変更の範囲」の順にまとめる", () => {
    const d = mapped().description ?? ""
    expect(d.startsWith("【この求人のポイント】\n定着率 95%。")).toBe(true)
    expect(d).toContain("【仕事内容】\n当社は創業 50 年。")
    expect(d).toContain("【想定年収】\n450万円〜700万円")
    expect(d).toContain("【業務内容の変更の範囲】\n会社の定める業務")
    expect(d).toContain("【就業場所の変更の範囲】\n当社の本社および近畿圏の各現場")
    // ポイントが無ければ、見出しを付けずに仕事内容から始める
    expect(mapped({ sellingPoints: null }).description?.startsWith("当社は創業 50 年。")).toBe(true)
  })

  it("求人 ID は人事システムの ID から毎回同じ値になり、UUID の形をしている", () => {
    expect(letJobUuid(LET_ID)).toBe(letJobUuid(LET_ID.toUpperCase()))
    expect(letJobUuid(LET_ID)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(letJobUuid(LET_ID)).not.toBe(letJobUuid("22222222-2222-4222-8222-222222222222"))
    expect(mapped().id).toBe(letJobUuid(LET_ID))
    expect(mapped().letJobId).toBe(LET_ID)
  })

  it("職種: 職人は詳細で振り分け、営業・事務は内容から推定。建設に当たらなければ取り込まない", () => {
    const c = (major: string | null, detail: string | null, title = "求人", description: string | null = null) =>
      mapLetCategory({ jobCategoryMajor: major, jobCategoryDetail: detail, title, description })
    expect(c("技能工・職人", "とび")).toBe("construction")
    expect(c("技能工・職人", "塗装")).toBe("interior")
    expect(c("技能工・職人", "電気工")).toBe("electrical")
    expect(c("技能工・職人", "解体工")).toBe("demolition")
    expect(c("技能工・職人", "土工")).toBe("civil")
    expect(c("技能工・職人", null)).toBe("construction")
    expect(c("重機オペレーター", "クレーン")).toBe("driver")
    expect(c("設計", "意匠設計")).toBe("survey")
    expect(c("CADオペレーター", "建築CAD")).toBe("survey")
    expect(c("建設コンサルタント", "発注者支援")).toBe("management")
    expect(c("営業", "建設営業", "リフォームの提案営業", "戸建ての改修工事を提案します")).toBe("construction")
    expect(c("事務・管理部門", "一般事務", "一般事務", "電話対応とデータ入力")).toBeNull()
    expect(c(null, null, "スタッフ募集")).toBeNull()

    const skipped = mapLetJob(parse({ jobCategoryMajor: "事務・管理部門", jobCategoryDetail: "一般事務", title: "一般事務", description: "電話対応", sellingPoints: null }))
    expect(skipped).toEqual({ ok: false, letJobId: LET_ID, reason: "not_construction" })
  })

  it("美容室・理容室の求人は、職種の登録や仕事内容の言葉にかかわらず取り込まない（2026-12-09 代表依頼）", () => {
    const c = (major: string | null, detail: string | null, title: string, description: string | null = null) =>
      mapLetCategory({ jobCategoryMajor: major, jobCategoryDetail: detail, title, description })
    // タイトル・職種に美容・理容の言葉がある
    expect(c("その他", "その他", "美容師（スタイリスト）")).toBeNull()
    expect(c("その他", "その他", "ヘアサロンのアシスタント", "カット・カラーの補助、店内の清掃と内装の手入れ")).toBeNull()
    expect(c("技能工・職人", null, "理容師", "理容室での調髪")).toBeNull()
    expect(c("営業", null, "美容室の店長候補", "店舗の内装リニューアルにも関わります")).toBeNull()
    // 職種の登録が建設でも、仕事が美容・理容なら載せない（登録の誤りに備える）
    expect(c("技能工・職人", "塗装", "ネイリスト", "ジェルネイルの施術")).toBeNull()
    expect(c("施工管理", null, "スタッフ募集", "美容室でお客様のカット・カラーを担当する美容師の募集です")).toBeNull()
    // 美容室の「工事」は建設の求人なので載せる
    expect(c("施工管理", "建築施工管理", "店舗内装の施工管理", "美容室・飲食店の内装工事の現場管理")).toBe("management")
    expect(c("技能工・職人", "大工", "内装大工（美容室・店舗）")).toBe("construction")
    expect(c("その他", "その他", "美容室の内装工事スタッフ", "美容室や店舗の内装工事を担当します")).toBe("interior")
    expect(c("設計", "意匠設計", "インテリアスタイリスト（内装設計）")).toBe("survey")

    const skipped = mapLetJob(parse({ jobCategoryMajor: "その他", jobCategoryDetail: "その他", title: "美容師", description: "美容室での施術", sellingPoints: null }))
    expect(skipped).toEqual({ ok: false, letJobId: LET_ID, reason: "not_construction" })
  })

  it("警備の求人（交通誘導を含む）は取り込まない。仕事内容に交通誘導がある建設の求人は載せる", () => {
    const c = (major: string | null, detail: string | null, title: string, description: string | null = null) =>
      mapLetCategory({ jobCategoryMajor: major, jobCategoryDetail: detail, title, description })
    // 本番で「土木」として最上位に載っていた求人
    expect(c("技能工・職人", "その他", "【未経験OK/奈良県】警備スタッフ（交通誘導）", "道路工事の現場での車両・歩行者の誘導")).toBeNull()
    expect(c("技能工・職人", "土工", "交通誘導警備員")).toBeNull()
    expect(c("その他", "その他", "工事現場の警備員")).toBeNull()
    // 建設の求人
    expect(c("技能工・職人", "土工", "土木作業員", "掘削、舗装、交通誘導など")).toBe("civil")
    expect(c("施工管理", "建築施工管理", "施工管理（警備会社の社屋新築）")).toBe("management")
    expect(c("技能工・職人", "電気工", "機械警備の配線工事スタッフ")).toBe("electrical")
  })

  it("都道府県が空・47 都道府県以外の求人は取り込まない", () => {
    expect(mapLetJob(parse({ prefecture: null }))).toMatchObject({ ok: false, reason: "no_prefecture" })
    expect(mapLetJob(parse({ prefecture: "関西" }))).toMatchObject({ ok: false, reason: "no_prefecture" })
    expect(mapLetJob(parse({ title: "  " }))).toMatchObject({ ok: false, reason: "no_title" })
  })

  it("給与: 万円を円にする。年俸・日給・時給も写し、ありえない金額は載せない", () => {
    expect(mapped({ salaryType: "年俸", salaryMinMan: 500, salaryMaxMan: 800 })).toMatchObject({ salaryType: "annual", salaryMin: 5_000_000, salaryMax: 8_000_000 })
    expect(mapped({ salaryType: "日給", salaryMinMan: 1.5, salaryMaxMan: 2 })).toMatchObject({ salaryType: "daily", salaryMin: 15_000, salaryMax: 20_000 })
    expect(mapped({ salaryType: "時給", salaryMinMan: 0.15, salaryMaxMan: null })).toMatchObject({ salaryType: "hourly", salaryMin: 1_500, salaryMax: null })
    // 円のまま入力された月給はそのまま円として扱う
    expect(mapped({ salaryMinMan: 250_000, salaryMaxMan: 400_000 })).toMatchObject({ salaryType: "monthly", salaryMin: 250_000, salaryMax: 400_000 })
    // 上限と下限が逆なら入れ替える
    expect(mapped({ salaryMinMan: 45, salaryMaxMan: 30 })).toMatchObject({ salaryMin: 300_000, salaryMax: 450_000 })
    // 給与が無く想定年収だけある求人は年収で載せる (仕事内容に想定年収を重ねて書かない)
    const incomeOnly = mapped({ salaryType: null, salaryMinMan: null, salaryMaxMan: null })
    expect(incomeOnly).toMatchObject({ salaryType: "annual", salaryMin: 4_500_000, salaryMax: 7_000_000 })
    expect(incomeOnly.description).not.toContain("想定年収")
    // どちらも無ければ金額なし (画面では「応相談」)
    expect(mapped({ salaryMinMan: null, salaryMaxMan: null, annualIncomeMinMan: null, annualIncomeMaxMan: null })).toMatchObject({ salaryType: "monthly", salaryMin: null, salaryMax: null })
    // 桁がおかしい金額は載せない
    expect(mapped({ salaryMinMan: 0.001, salaryMaxMan: null, annualIncomeMinMan: null, annualIncomeMaxMan: null })).toMatchObject({ salaryMin: null, salaryMax: null })
  })

  it("列の文字数に収まらない項目は切り詰めず、仕事内容・待遇の一覧へ回す", () => {
    const long = (n: number) => "あ".repeat(n)
    const j = mapped({
      workingHours: long(101),
      overtime: long(260),
      holidays: long(201),
      socialInsurance: long(51),
      smokingPolicy: long(21),
      trialPeriodDetail: long(120),
      requiredCertifications: Array.from({ length: 60 }, (_, i) => `資格その${i}の長い名前`),
    })
    expect(j.workHours).toBeNull()
    expect(j.workHoursNotes).toBeNull()
    expect(j.holidays).toBeNull()
    expect(j.holidaysOther).toBeNull()
    expect(j.insurance).toBeNull()
    expect(j.smokingPolicy).toBeNull()
    expect(j.trialPeriod).toBe("あり")
    expect(j.requiredExperience).toBeNull()
    expect(j.requirements).toContain("資格その59の長い名前")
    for (const label of ["勤務時間", "休憩時間", "残業", "残業手当", "休日・休暇", "試用期間"]) expect(j.description).toContain(`【${label}】`)
    expect(j.benefits[0]).toBe(`社会保険: ${long(51)}`)
    expect(j.benefits.at(-1)).toBe(`受動喫煙対策: ${long(21)}`)
    // 51〜200 文字の休日は「その他の休日」の列へ
    expect(mapped({ holidays: long(120) })).toMatchObject({ holidays: null, holidaysOther: long(120) })
  })

  it("雇用形態・タグ・契約期間などの補足", () => {
    expect(mapped({ employmentType: "契約社員", contractTerm: "1年(更新あり)" }).description).toContain("【契約期間】\n1年(更新あり)")
    const haken = mapped({ employmentType: "派遣" })
    expect(haken.employmentType).toBe("contract")
    expect(haken.description).toContain("【雇用形態の補足】\n派遣での就業です")
    expect(mapped({ employmentType: "パート・アルバイト" }).employmentType).toBe("part_time")
    expect(mapped({ employmentType: "業務委託" }).employmentType).toBeNull()
    expect(mapped({ experienceRequirement: "未経験可" }).tags).toContain("未経験OK")
    expect(mapped({ experienceRequirement: "未経験可", workConditionTags: ["未経験歓迎"] }).tags).toEqual(["未経験歓迎"])
  })

  it("タイトルの先頭に残った「当社」の飾りを取り除く", () => {
    expect(cleanLetTitle("【当社】 施工管理")).toBe("施工管理")
    expect(cleanLetTitle("当社／電気工事士")).toBe("電気工事士")
    expect(cleanLetTitle("当社")).toBe("当社")
    expect(cleanLetTitle("土木の当社施工管理")).toBe("土木の当社施工管理")
    expect(cleanLetTitle("あ".repeat(300))).toHaveLength(200)
  })

  it("内容が同じなら同じ判定用の値になり、変われば変わる", () => {
    expect(mapped().contentHash).toBe(mapped({ updatedAt: "2026-12-03T00:00:00Z" }).contentHash)
    expect(mapped().contentHash).not.toBe(mapped({ salaryMaxMan: 50 }).contentHash)
  })
})

describe("紹介求人: 取り込みの判定", () => {
  const existing = (id: string, over: Partial<ExistingLetJob> = {}): ExistingLetJob => ({
    id,
    status: "active",
    displayPriority: 0,
    contentHash: "x",
    ...over,
  })

  it("新しい求人は作成、内容が変わった求人は更新、一覧から消えた求人は掲載終了", () => {
    const a = mapped()
    const b = mapped({ id: "22222222-2222-4222-8222-222222222222" })
    const c = mapped({ id: "33333333-3333-4333-8333-333333333333" })
    const plan = planLetJobSync(
      [
        existing(a.id, { contentHash: a.contentHash }),
        existing(b.id, { contentHash: "old" }),
        existing("gone-active"),
        existing("gone-closed", { status: "closed" }),
      ],
      [a, b, c, c]
    )
    expect(plan.unchanged).toEqual([a.id])
    expect(plan.update.map((j) => j.id)).toEqual([b.id])
    expect(plan.create.map((j) => j.id)).toEqual([c.id])
    expect(plan.close).toEqual(["gone-active"])
  })

  it("掲載終了になっていた求人・表示順がずれた求人は、内容が同じでも書き直す", () => {
    const a = mapped()
    expect(planLetJobSync([existing(a.id, { contentHash: a.contentHash, status: "closed" })], [a]).update).toHaveLength(1)
    expect(planLetJobSync([existing(a.id, { contentHash: a.contentHash, displayPriority: 1 })], [a]).update).toHaveLength(1)
  })

  it("応答を読む: 形のおかしい 1 件は数えて飛ばし、応答全体がおかしければエラーにする", () => {
    const r = parseLetJobsResponse({
      ok: true,
      jobs: [raw(), { id: "not-a-uuid", title: "x" }, raw({ id: "22222222-2222-4222-8222-222222222222", prefecture: null }), raw({ id: "33333333-3333-4333-8333-333333333333", jobCategoryMajor: "その他", jobCategoryDetail: "その他", title: "受付", description: "来客対応", sellingPoints: null })],
    })
    expect(r.fetched).toBe(4)
    expect(r.jobs).toHaveLength(1)
    expect(r.invalid).toBe(1)
    expect(r.skipped).toEqual({ no_title: 0, no_prefecture: 1, not_construction: 1 })
    expect(() => parseLetJobsResponse({ ok: false, error: "unauthorized" })).toThrow()
    expect(() => parseLetJobsResponse({ ok: true })).toThrow()
    expect(() => parseLetJobsResponse(null)).toThrow()
  })
})

describe("紹介求人: 取り込みの実行", () => {
  type Row = { id: string; status: string; displayPriority: number; publishedAt: Date | null; rawData: unknown }

  function fakePrisma(rows: Row[] = [], opts: { agencyStatus?: string } = {}) {
    const calls = { companyUpsert: [] as unknown[], create: [] as Array<{ data: Record<string, unknown> }>, update: [] as Array<{ where: { id: string }; data: Record<string, unknown> }>, updateMany: [] as unknown[] }
    const prisma = {
      company: {
        findUnique: vi.fn(async () => opts.agencyStatus ? { status: opts.agencyStatus } : null),
        update: vi.fn(async () => ({})),
        upsert: vi.fn(async (a: unknown) => { calls.companyUpsert.push(a); return { status: "approved" } }),
      },
      job: {
        findMany: vi.fn(async () => rows),
        create: vi.fn(async (a: { data: Record<string, unknown> }) => void calls.create.push(a)),
        update: vi.fn(async (a: { where: { id: string }; data: Record<string, unknown> }) => void calls.update.push(a)),
        updateMany: vi.fn(async (a: { where: { id: { in: string[] } } }) => {
          calls.updateMany.push(a)
          return { count: a.where.id.in.length }
        }),
      },
    }
    return { prisma: prisma as never, calls }
  }

  const respond = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }))
  const env = { JINJI_PUBLIC_JOBS_KEY: "k".repeat(40) }
  const now = new Date("2026-12-04T03:00:00Z")

  it("鍵が未設定なら、取得も書き込みもしない", async () => {
    const { prisma, calls } = fakePrisma()
    const fetchImpl = respond({ ok: true, jobs: [] })
    expect(await importLetJobs(prisma, { fetchImpl, env: {} })).toEqual({ configured: false })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(calls.companyUpsert).toHaveLength(0)
  })

  it("新しい求人を、掲載元の企業の最上位の求人として作る (番地・企業名は入れない)", async () => {
    const { prisma, calls } = fakePrisma()
    const fetchImpl = respond({ ok: true, jobs: [raw()] })
    const stats = await importLetJobs(prisma, { fetchImpl, env, now })
    expect(stats).toMatchObject({ configured: true, fetched: 1, created: 1, updated: 0, closed: 0, failed: 0 })

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe("https://jinji.let-inc.net/api/public-jobs")
    expect((init.headers as Record<string, string>)["x-public-jobs-key"]).toBe(env.JINJI_PUBLIC_JOBS_KEY)

    const company = calls.companyUpsert[0] as { where: { id: string }; create: Record<string, unknown>; update: Record<string, unknown> }
    expect(company.where.id).toBe(LET_AGENCY_COMPANY_ID)
    expect(company.create).toMatchObject({ name: LET_AGENCY_COMPANY_NAME, source: "direct", status: "approved", planType: "campaign_free", planTier: 1 })
    expect(Object.keys(company.update).sort()).toEqual(["name", "source", "status"])

    const data = calls.create[0].data
    expect(data).toMatchObject({
      id: letJobUuid(LET_ID),
      companyId: LET_AGENCY_COMPANY_ID,
      source: "direct",
      status: "active",
      displayPriority: 0,
      address: null,
      expiresAt: null,
      publishedAt: now,
      category: "management",
    })
    expect(data.rawData).toMatchObject({ letJobId: LET_ID })
    expect(typeof data.rankScore).toBe("number")
  })

  it("内容が同じ求人は書き換えず、変わった求人は初回の公開日を保って更新し、消えた求人は掲載を終える", async () => {
    const same = mapped()
    const changedId = "22222222-2222-4222-8222-222222222222"
    const firstPublished = new Date("2026-11-01T00:00:00Z")
    const { prisma, calls } = fakePrisma([
      { id: same.id, status: "active", displayPriority: 0, publishedAt: firstPublished, rawData: { letJobId: LET_ID, contentHash: same.contentHash } },
      { id: letJobUuid(changedId), status: "active", displayPriority: 0, publishedAt: firstPublished, rawData: { letJobId: changedId, contentHash: "old" } },
      { id: "gone", status: "active", displayPriority: 0, publishedAt: firstPublished, rawData: null },
    ])
    const stats = await importLetJobs(prisma, { fetchImpl: respond({ ok: true, jobs: [raw(), raw({ id: changedId })] }), env, now })
    expect(stats).toMatchObject({ created: 0, updated: 1, unchanged: 1, closed: 1, failed: 0 })
    expect(calls.create).toHaveLength(0)
    expect(calls.update[0].where.id).toBe(letJobUuid(changedId))
    expect(calls.update[0].data.publishedAt).toEqual(firstPublished)
    expect(calls.updateMany[0]).toMatchObject({ where: { id: { in: ["gone"] }, companyId: LET_AGENCY_COMPANY_ID, status: "active" }, data: { status: "closed" } })
  })

  it("読めない行があるとき・一覧が空のときは、一覧に無い求人を閉じない (読めなかっただけの求人を一斉に終了させない)", async () => {
    const live = { id: "live", status: "active", displayPriority: 0, publishedAt: now, rawData: null }
    for (const jobs of [[raw(), { id: 123 }], []]) {
      const { prisma, calls } = fakePrisma([live])
      const stats = await importLetJobs(prisma, { fetchImpl: respond({ ok: true, jobs }), env, now })
      expect(stats).toMatchObject({ configured: true, closed: 0 })
      expect(calls.updateMany).toHaveLength(0)
    }
  })

  it("届いた行がすべて掲載対象外のときは、一覧に無い求人を閉じない (表記変更で全件が一斉に終了しない)", async () => {
    const live = { id: "live", status: "active", displayPriority: 0, publishedAt: now, rawData: null }
    const { prisma, calls } = fakePrisma([live])
    const stats = await importLetJobs(prisma, {
      fetchImpl: respond({ ok: true, jobs: [raw({ prefecture: null })] }),
      env,
      now,
    })
    expect(stats).toMatchObject({ configured: true, closed: 0 })
    expect(calls.updateMany).toHaveLength(0)
  })

  it("管理者が掲載元の企業を却下しているあいだは、承認に戻さず、作成・更新・掲載終了もしない", async () => {
    const live = { id: "live", status: "closed", displayPriority: 0, publishedAt: now, rawData: null }
    const { prisma, calls } = fakePrisma([live], { agencyStatus: "rejected" })
    const stats = await importLetJobs(prisma, { fetchImpl: respond({ ok: true, jobs: [raw()] }), env, now })
    expect(stats).toMatchObject({ configured: true, created: 0, updated: 0, closed: 0 })
    expect(calls.companyUpsert).toHaveLength(0)
    expect(calls.create).toHaveLength(0)
    expect(calls.update).toHaveLength(0)
    expect(calls.updateMany).toHaveLength(0)
  })

  it("取得に失敗したとき・応答の形がおかしいときは、何も書き換えずにエラーにする (掲載中の求人を閉じない)", async () => {
    for (const fetchImpl of [respond({ ok: false, error: "unauthorized" }, 401), respond({ ok: false }, 200), respond("<html>", 200)]) {
      const { prisma, calls } = fakePrisma([{ id: "live", status: "active", displayPriority: 0, publishedAt: now, rawData: null }])
      await expect(importLetJobs(prisma, { fetchImpl, env, now })).rejects.toThrow()
      expect(calls.companyUpsert).toHaveLength(0)
      expect(calls.updateMany).toHaveLength(0)
    }
  })

  it("人事システムが空の一覧を返したときは、掲載中の紹介求人を閉じない", async () => {
    const { prisma, calls } = fakePrisma([{ id: "live", status: "active", displayPriority: 0, publishedAt: now, rawData: null }])
    const stats = await importLetJobs(prisma, { fetchImpl: respond({ ok: true, jobs: [] }), env, now })
    expect(stats).toMatchObject({ fetched: 0, closed: 0 })
    expect(calls.updateMany).toHaveLength(0)
  })

  it("形の読めない 1 件は、ID が読めれば閉じずに残す (人事システムではまだ公開中)", async () => {
    const brokenId = "22222222-2222-4222-8222-222222222222"
    const { prisma, calls } = fakePrisma([
      { id: letJobUuid(brokenId), status: "active", displayPriority: 0, publishedAt: now, rawData: null },
      { id: "gone", status: "active", displayPriority: 0, publishedAt: now, rawData: null },
    ])
    const stats = await importLetJobs(prisma, {
      fetchImpl: respond({ ok: true, jobs: [raw(), { ...raw({ id: brokenId }), title: null, headcount: "abc" }] }),
      env,
      now,
    })
    expect(stats).toMatchObject({ invalid: 1, closed: 1 })
    expect(calls.updateMany[0]).toMatchObject({ where: { id: { in: ["gone"] } } })
  })

  it("1 件の書き込みに失敗しても残りは続け、失敗した件数を返す", async () => {
    const { prisma, calls } = fakePrisma()
    ;(prisma as unknown as { job: { create: ReturnType<typeof vi.fn> } }).job.create
      .mockRejectedValueOnce(new Error("boom"))
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {})
    const stats = await importLetJobs(prisma, { fetchImpl: respond({ ok: true, jobs: [raw(), raw({ id: "22222222-2222-4222-8222-222222222222" })] }), env, now })
    expect(stats).toMatchObject({ created: 1, failed: 1 })
    expect(calls.create).toHaveLength(1)
    errorLog.mockRestore()
  })
})

describe("紹介求人: 表示のラベルと通知用のリンク", () => {
  it("掲載元の企業 ID、または企業名で紹介求人と判定する", () => {
    expect(isLetAgencyJob({ companyId: LET_AGENCY_COMPANY_ID })).toBe(true)
    expect(isLetAgencyJob({ companyId: "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b", company: { name: LET_AGENCY_COMPANY_NAME } })).toBe(false)
    expect(isLetAgencyJob({ company: { name: LET_AGENCY_COMPANY_NAME } })).toBe(true)
    expect(isLetAgencyJob({ company: { name: "山田建設" } })).toBe(false)
    expect(isLetAgencyJob({ company: null })).toBe(false)
  })

  it("出どころのラベル: 紹介求人 / 認定企業 / 公共求人", () => {
    expect(jobSourceLabel({ source: "direct", company: { name: LET_AGENCY_COMPANY_NAME } })).toBe("紹介求人")
    expect(jobSourceLabel({ source: "direct", company: { name: "山田建設" } })).toBe("認定企業")
    expect(jobSourceLabel({ source: "hellowork", company: null })).toBe("公共求人")
  })

  it("紹介求人のときだけ、人事システムの求人 ID とページの URL が分かる", () => {
    expect(letJobIdOf({ companyId: LET_AGENCY_COMPANY_ID, rawData: { letJobId: LET_ID } })).toBe(LET_ID)
    expect(letJobIdOf({ companyId: "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b", rawData: { letJobId: LET_ID } })).toBeNull()
    expect(letJobIdOf({ companyId: LET_AGENCY_COMPANY_ID, rawData: { letJobId: "javascript:alert(1)" } })).toBeNull()
    expect(letJobIdOf({ companyId: LET_AGENCY_COMPANY_ID, rawData: null })).toBeNull()
    expect(letJobAdminUrl(LET_ID)).toBe(`https://jinji.let-inc.net/jobs/${LET_ID}`)
  })
})
