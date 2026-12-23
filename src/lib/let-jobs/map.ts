/**
 * 人事システム (jinji.let-inc.net) の公開中求人 1 件を、ゲンバキャリアの求人データへ写す純粋関数。
 *
 * - 建設業の 8 職種に当てはまらない求人・都道府県が不明な求人は取り込まない (理由つきで返す)
 * - 企業名・番地は人事システム側で渡していない。ここでも address は常に null にする
 * - 列の文字数上限に収まらない項目は切り詰めず、仕事内容の末尾に見出しつきで載せる
 *
 * DB にも外部通信にも依存しない (src/__tests__/lib/let-jobs.test.ts)。
 */

import { createHash } from "node:crypto"
import { z } from "zod"
import {
  CONSTRUCTION_CATEGORY_VALUES,
  isConstructionCategory,
  type ConstructionCategoryValue,
} from "@/lib/categories"
import { guessCategory } from "@/lib/category-guess"
import { PREFECTURES_LIST } from "@/lib/prefectures"

/** 写し方を変えたら上げる。上げると、次の取り込みで全件を書き直す */
export const LET_JOB_MAP_VERSION = 1

const text = z
  .string()
  .nullish()
  .transform((v) => {
    const s = (v ?? "").trim()
    return s ? s : null
  })
const amount = z
  .number()
  .nullish()
  .transform((v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null))
const list = z
  .array(z.string())
  .nullish()
  .transform((v) => (v ?? []).map((s) => s.trim()).filter(Boolean))

/** 人事システムの GET /api/public-jobs が返す 1 件 (知らない項目は無視する) */
export const letJobSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  jobCategoryMajor: text,
  jobCategoryDetail: text,
  prefecture: text,
  city: text,
  workplaceChangeScope: text,
  remoteWork: text,
  employmentType: text,
  contractTerm: text,
  trialPeriod: text,
  trialPeriodDetail: text,
  description: text,
  descriptionChangeScope: text,
  salaryType: text,
  salaryMinMan: amount,
  salaryMaxMan: amount,
  annualIncomeMinMan: amount,
  annualIncomeMaxMan: amount,
  workingHours: text,
  breakTime: text,
  overtime: text,
  overtimeAllowance: text,
  holidays: text,
  socialInsurance: text,
  benefits: text,
  smokingPolicy: text,
  requiredCertifications: list,
  experienceRequirement: text,
  headcount: z
    .number()
    .nullish()
    .transform((v) => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null)),
  workConditionTags: list,
  sellingPoints: text,
  updatedAt: text,
})

export type LetJob = z.infer<typeof letJobSchema>

export const letJobsResponseSchema = z.object({
  ok: z.literal(true),
  jobs: z.array(z.unknown()),
})

/** ゲンバキャリアの jobs テーブルへ書く内容 (掲載元の企業・表示順・公開状態は取り込み側で付ける) */
export type MappedLetJob = {
  /** ゲンバキャリア側の求人 ID (人事システムの求人 ID から毎回同じ値を作る) */
  id: string
  letJobId: string
  title: string
  category: ConstructionCategoryValue
  subcategory: string | null
  occupationTitle: string | null
  employmentType: "full_time" | "part_time" | "contract" | null
  description: string | null
  requirements: string | null
  salaryType: "monthly" | "annual" | "daily" | "hourly" | null
  salaryMin: number | null
  salaryMax: number | null
  prefecture: string
  city: string | null
  benefits: string[]
  tags: string[]
  workHours: string | null
  workHoursNotes: string | null
  holidays: string | null
  holidaysOther: string | null
  insurance: string | null
  smokingPolicy: string | null
  trialPeriod: string | null
  requiredExperience: string | null
  recruitmentCount: string | null
  /** 内容が変わったかどうかの判定に使う (同じなら DB を書き換えない) */
  contentHash: string
}

export type LetJobSkipReason = "no_title" | "no_prefecture" | "not_construction"

export type LetJobMapResult =
  | { ok: true; job: MappedLetJob }
  | { ok: false; letJobId: string; reason: LetJobSkipReason }

const NAMESPACE = "genbacareer:let-job:"

/** 人事システムの求人 ID → ゲンバキャリアの求人 ID (UUID の形。何度取り込んでも同じ値になる) */
export function letJobUuid(letJobId: string): string {
  const h = createHash("sha1").update(NAMESPACE + letJobId.toLowerCase()).digest("hex")
  const variant = ((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, "0")
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(18, 20)}-${h.slice(20, 32)}`
}

// ------------------------------------------------------------------ 職種

const MAJOR_TO_CATEGORY: Record<string, ConstructionCategoryValue> = {
  施工管理: "management",
  建設コンサルタント: "management",
  設計: "survey",
  測量: "survey",
  CADオペレーター: "survey",
  積算: "survey",
  重機オペレーター: "driver",
}

const DETAIL_TO_CATEGORY: Record<string, ConstructionCategoryValue> = {
  とび: "construction",
  型枠大工: "construction",
  鉄筋工: "construction",
  大工: "construction",
  溶接工: "construction",
  左官: "interior",
  塗装: "interior",
  防水: "interior",
  配管工: "electrical",
  電気工: "electrical",
  解体工: "demolition",
  土工: "civil",
  "技術士(建設部門)": "survey",
}

// ------------------------------------------------------------------ 美容・理容の求人を除く (2026-12-09 代表依頼)

/** 美容・理容の仕事そのものを表す言葉。どこに書かれていても建設の求人ではない */
const BEAUTY_ROLE =
  /美容師|理容師|理美容師|(?<!インテリア)スタイリスト|ネイリスト|エステティシャン|アイリスト|ヘアメイク|美容部員|カット・カラー|カットやカラー|カラーリスト/
/** 美容・理容の店や業種。「美容室の内装工事」のような建設の仕事でも出てくるので、工事の言葉が無いときだけ除く */
const BEAUTY_PLACE =
  /美容室|美容院|ヘアサロン|美容サロン|理容室|理容店|理髪|床屋|ネイルサロン|エステサロン|まつげ|まつ毛|美容業|理美容/
/** 工事・現場の仕事であることを表す言葉 */
const CONSTRUCTION_WORK = /工事|施工|内装|大工|職人|現場|設計|設備|改装|改修|リフォーム|解体|塗装|電気工|配管/

/**
 * 美容室・理容室などの求人か。人事システムには建設以外の求人も入るため、職種の登録にかかわらず取り込まない
 * (職種の登録の誤りに備えて、タイトル・職種・仕事内容の言葉で見る)。
 * 「美容室の内装工事」のような、美容室が工事の現場・お客様になっているだけの建設の求人は除かない。
 */
export function isBeautyJob(job: { jobCategoryDetail: string | null; title: string; description: string | null }): boolean {
  const head = [job.title, job.jobCategoryDetail].filter(Boolean).join(" ")
  const all = [head, job.description].filter(Boolean).join(" ")
  if (BEAUTY_ROLE.test(all)) return true
  if (BEAUTY_PLACE.test(head)) return !CONSTRUCTION_WORK.test(head)
  return false
}

// ------------------------------------------------------------------ 警備の求人を除く

/** 警備の仕事を表す言葉。「警備会社の社屋の新築工事」のような建設の求人を巻き込まないよう、職の形で見る */
const SECURITY_ROLE =
  /警備(?:員|士|スタッフ|職|業務|の仕事|のお仕事)|(?:施設|雑踏|交通|巡回|常駐|機械|誘導|列車見張)警備|交通誘導|ガードマン/
/** 警備の設備をつくる仕事 (機械警備の配線工事など) は建設の求人 */
const SECURITY_EQUIPMENT_WORK = /工事|施工管理|電気工|配線|設計/

/**
 * 警備の求人か。交通誘導警備は工事現場に立つ仕事でも警備業で、建設業ではない
 * (ハローワーク求人の取り込み import-batch.ts と同じ扱い)。
 * 建設の求人の仕事内容にも「交通誘導」は普通に出てくるため、タイトルと職種だけで見る。
 */
export function isSecurityJob(job: { jobCategoryDetail: string | null; title: string }): boolean {
  const head = [job.title, job.jobCategoryDetail].filter(Boolean).join(" ")
  if (!SECURITY_ROLE.test(head)) return false
  // 「工事現場の警備員」は警備の仕事。場所を表す「工事現場」は工事の仕事と数えない
  return !SECURITY_EQUIPMENT_WORK.test(head.replace(/(?:工事|施工)現場/g, ""))
}

/**
 * 人事システムの職種 (大分類・詳細) を、ゲンバキャリアの建設 8 職種のどれかにする。
 * 営業・事務・その他は、求人のタイトルと仕事内容から推定し、建設の職種に当たらなければ null (取り込まない)。
 * 美容・理容の求人と警備の求人は、職種の登録にかかわらず null (取り込まない)。
 */
export function mapLetCategory(job: {
  jobCategoryMajor: string | null
  jobCategoryDetail: string | null
  title: string
  description: string | null
}): ConstructionCategoryValue | null {
  if (isBeautyJob(job) || isSecurityJob(job)) return null
  const byDetail = job.jobCategoryDetail ? DETAIL_TO_CATEGORY[job.jobCategoryDetail] : undefined
  if (byDetail) return byDetail
  const byMajor = job.jobCategoryMajor ? MAJOR_TO_CATEGORY[job.jobCategoryMajor] : undefined
  if (byMajor) return byMajor

  const guess = guessCategory({
    title: [job.title, job.jobCategoryDetail].filter(Boolean).join(" "),
    description: job.description,
  })
  if (guess.confidence > 0 && isConstructionCategory(guess.category)) return guess.category
  // 職人の求人は、詳細が未登録でも建設の求人として扱う
  if (job.jobCategoryMajor === "技能工・職人") return "construction"
  return null
}

// ------------------------------------------------------------------ 雇用形態・給与

const EMPLOYMENT: Record<string, MappedLetJob["employmentType"]> = {
  正社員: "full_time",
  契約社員: "contract",
  派遣: "contract",
  "パート・アルバイト": "part_time",
}

const SALARY_TYPE: Record<string, NonNullable<MappedLetJob["salaryType"]>> = {
  月給: "monthly",
  年俸: "annual",
  日給: "daily",
  時給: "hourly",
}

/** 給与形態ごとの、ありえる金額の範囲 (円)。外れた値は載せない (入力の単位まちがいを表示しないため) */
const SALARY_RANGE: Record<NonNullable<MappedLetJob["salaryType"]>, [number, number]> = {
  monthly: [50_000, 5_000_000],
  annual: [1_000_000, 100_000_000],
  daily: [3_000, 300_000],
  hourly: [500, 50_000],
}

/** 万円 → 円。人事システムは万円で持つが、円のまま入力された値はそのまま円として扱う */
function toYen(man: number | null, type: NonNullable<MappedLetJob["salaryType"]>): number | null {
  if (man === null) return null
  const [min, max] = SALARY_RANGE[type]
  const yen = Math.round(man * 10_000)
  if (yen >= min && yen <= max) return yen
  const asIs = Math.round(man)
  if (asIs >= min && asIs <= max) return asIs
  return null
}

function mapSalary(job: LetJob): Pick<MappedLetJob, "salaryType" | "salaryMin" | "salaryMax"> {
  const type = job.salaryType ? SALARY_TYPE[job.salaryType] : undefined
  if (type) {
    let min = toYen(job.salaryMinMan, type)
    let max = toYen(job.salaryMaxMan, type)
    if (min !== null && max !== null && min > max) [min, max] = [max, min]
    if (min !== null || max !== null) return { salaryType: type, salaryMin: min, salaryMax: max }
  }
  // 給与の登録が無く、想定年収だけある求人は年収で載せる
  let min = toYen(job.annualIncomeMinMan, "annual")
  let max = toYen(job.annualIncomeMaxMan, "annual")
  if (min !== null && max !== null && min > max) [min, max] = [max, min]
  if (min !== null || max !== null) return { salaryType: "annual", salaryMin: min, salaryMax: max }
  return { salaryType: type ?? null, salaryMin: null, salaryMax: null }
}

function manRange(min: number | null, max: number | null): string | null {
  const f = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)}万円`
  if (min !== null && max !== null) return min === max ? f(min) : `${f(min)}〜${f(max)}`
  if (min !== null) return `${f(min)}〜`
  if (max !== null) return `〜${f(max)}`
  return null
}

// ------------------------------------------------------------------ 文章

const PREFECTURES: ReadonlySet<string> = new Set(PREFECTURES_LIST.map((p) => p.label))

/** 企業名を伏せたあとに残る「【当社】」などの飾りをタイトルの先頭から取り除く */
export function cleanLetTitle(raw: string): string {
  const t = raw.replace(/[\s　]+/g, " ").trim()
  const stripped = t.replace(/^[【\[（(<＜]?\s*当社\s*[】\]）)>＞]?[\s:：／/|｜\-－・]*/, "").trim()
  return (stripped || t).slice(0, 200)
}

const fits = (v: string | null, max: number): v is string => v !== null && v.length <= max

function splitLines(v: string | null): string[] {
  if (!v) return []
  return v
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s　]*[・■◆●○◎\-－*＊]+[\s　]*/, "").trim())
    .filter(Boolean)
}

/** 人事システムの 1 件を写す。取り込まない求人は理由を返す */
export function mapLetJob(job: LetJob): LetJobMapResult {
  const title = cleanLetTitle(job.title)
  if (!title) return { ok: false, letJobId: job.id, reason: "no_title" }
  if (!job.prefecture || !PREFECTURES.has(job.prefecture)) {
    return { ok: false, letJobId: job.id, reason: "no_prefecture" }
  }
  const category = mapLetCategory({ ...job, title })
  if (!category) return { ok: false, letJobId: job.id, reason: "not_construction" }

  const salary = mapSalary(job)
  /** 仕事内容の末尾に、見出しつきで載せる項目 */
  const extras: Array<[string, string]> = []
  const benefits = splitLines(job.benefits)

  const income = manRange(job.annualIncomeMinMan, job.annualIncomeMaxMan)
  if (income && salary.salaryType !== "annual") extras.push(["想定年収", income])
  if (job.employmentType === "派遣") extras.push(["雇用形態の補足", "派遣での就業です"])
  if (job.contractTerm) extras.push(["契約期間", job.contractTerm])
  if (job.remoteWork) extras.push(["リモートワーク", job.remoteWork])
  if (job.descriptionChangeScope) extras.push(["業務内容の変更の範囲", job.descriptionChangeScope])
  if (job.workplaceChangeScope) extras.push(["就業場所の変更の範囲", job.workplaceChangeScope])

  // 勤務時間
  let workHours: string | null = null
  if (fits(job.workingHours, 100)) workHours = job.workingHours
  else if (job.workingHours) extras.push(["勤務時間", job.workingHours])
  const noteParts: Array<[string, string | null]> = [
    ["休憩", job.breakTime],
    ["残業", job.overtime],
    ["残業手当", job.overtimeAllowance],
  ]
  const notes = noteParts
    .filter((p): p is [string, string] => p[1] !== null)
    .map(([label, v]) => `${label} ${v}`)
    .join(" ／ ")
  let workHoursNotes: string | null = null
  if (notes && notes.length <= 255 && !notes.includes("\n")) workHoursNotes = notes
  else for (const [label, v] of noteParts) if (v) extras.push([label === "休憩" ? "休憩時間" : label, v])

  // 休日
  let holidays: string | null = null
  let holidaysOther: string | null = null
  if (fits(job.holidays, 50)) holidays = job.holidays
  else if (fits(job.holidays, 200)) holidaysOther = job.holidays
  else if (job.holidays) extras.push(["休日・休暇", job.holidays])

  // 社会保険・受動喫煙対策 (長いものは待遇の一覧へ)
  let insurance: string | null = null
  if (fits(job.socialInsurance, 50)) insurance = job.socialInsurance
  else if (job.socialInsurance) benefits.unshift(`社会保険: ${job.socialInsurance}`)
  let smokingPolicy: string | null = null
  if (fits(job.smokingPolicy, 20)) smokingPolicy = job.smokingPolicy
  else if (job.smokingPolicy) benefits.push(`受動喫煙対策: ${job.smokingPolicy}`)

  // 試用期間
  let trialPeriod: string | null = null
  const trialFull =
    job.trialPeriod && job.trialPeriodDetail
      ? `${job.trialPeriod}（${job.trialPeriodDetail}）`
      : (job.trialPeriod ?? job.trialPeriodDetail)
  if (fits(trialFull, 100)) trialPeriod = trialFull
  else if (trialFull) {
    if (fits(job.trialPeriod, 100)) trialPeriod = job.trialPeriod
    extras.push(["試用期間", trialFull])
  }

  // 応募条件
  const requirementLines = [
    job.experienceRequirement,
    job.requiredCertifications.length > 0 ? `必要な資格: ${job.requiredCertifications.join("、")}` : null,
  ].filter((v): v is string => !!v)
  const requirementText = requirementLines.join("\n") || null
  const requiredExperience = fits(requirementText, 500) ? requirementText : null
  const requirements = requiredExperience ? null : requirementText

  // タグ
  const tags = Array.from(new Set(job.workConditionTags.filter((t) => t.length <= 30)))
  if (job.experienceRequirement === "未経験可" && !tags.some((t) => t.includes("未経験"))) tags.push("未経験OK")

  const body = [
    job.sellingPoints ? `【この求人のポイント】\n${job.sellingPoints}` : null,
    job.description ? (job.sellingPoints ? `【仕事内容】\n${job.description}` : job.description) : null,
    ...extras.map(([label, v]) => `【${label}】\n${v}`),
  ].filter((v): v is string => !!v)

  const mapped: Omit<MappedLetJob, "contentHash"> = {
    id: letJobUuid(job.id),
    letJobId: job.id,
    title,
    category,
    subcategory: fits(job.jobCategoryDetail, 50) ? job.jobCategoryDetail : null,
    occupationTitle: [job.jobCategoryDetail, job.jobCategoryMajor].find((v) => fits(v ?? null, 100)) ?? null,
    employmentType: job.employmentType ? (EMPLOYMENT[job.employmentType] ?? null) : null,
    description: body.length > 0 ? body.join("\n\n") : null,
    requirements,
    ...salary,
    prefecture: job.prefecture,
    city: job.city ? job.city.slice(0, 50) : null,
    benefits: benefits.slice(0, 30),
    tags: tags.slice(0, 14),
    workHours,
    workHoursNotes,
    holidays,
    holidaysOther,
    insurance,
    smokingPolicy,
    trialPeriod,
    requiredExperience,
    recruitmentCount: job.headcount ? `${job.headcount}名`.slice(0, 10) : null,
  }
  const contentHash = createHash("sha1")
    .update(JSON.stringify([LET_JOB_MAP_VERSION, mapped]))
    .digest("hex")
  return { ok: true, job: { ...mapped, contentHash } }
}

/** 取り込み対象の職種 (保険のため、書き込む直前にもう一度確かめる) */
export const LET_ALLOWED_CATEGORIES: readonly string[] = CONSTRUCTION_CATEGORY_VALUES
