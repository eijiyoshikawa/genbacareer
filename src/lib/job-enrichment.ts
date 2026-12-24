/**
 * ハローワーク求人データの読みやすさ向上ヘルパー。
 *
 * HelloWork API の生データ（タイトルが description の機械的切り出し、
 * 待遇情報や勤務時間が長文の中に埋没など）を、求職者が一覧でスキャンしやすい
 * 形に整形する。
 *
 * - 取り込み時に使うもの: cleanTitle, extractTags, fallbackSalary
 * - 表示時に使うもの: extractWorkConditions, formatDescriptionSections
 *
 * @module job-enrichment
 */

// ========================================
// タイトル整形（取り込み時）
// ========================================

/**
 * HelloWork の機械切り出しタイトルを読みやすい形に正規化する。
 *
 * - 先頭の都道府県・郵便番号を除去（UI 側で別途表示する）
 * - 区切り文字（`/`, `／`, `■`, `◆`, `◎`）を整理
 * - 末尾の中途半端な切れ（句点・区切り・スペースで終わるよう調整）
 * - 80 字を超える場合、最後の句読点 / 区切り文字で trim
 */
export function cleanTitle(
  raw: string,
  prefecture: string | null | undefined
): string {
  let t = raw.trim()
  if (!t) return "求人"

  // 先頭の都道府県名 + 区切り を除去
  if (prefecture && t.startsWith(prefecture)) {
    t = t.slice(prefecture.length).replace(/^[\s\/／,，:：]+/, "")
  }

  // 郵便番号始まりを除去
  t = t.replace(/^〒?\d{3}-?\d{4}\s*/, "")

  // 装飾記号を空白に正規化
  t = t.replace(/[■◆◎●▼▲★☆※]/g, " ")
  t = t.replace(/[【】〔〕《》]/g, " ")

  // 連続スペース・全角空白を半角 1 つに
  t = t.replace(/[\s　]+/g, " ").trim()

  // 80 字以内に収まらないなら、最後の句点や区切りで切る
  if (t.length > 80) {
    const truncated = t.slice(0, 80)
    const lastBreak = Math.max(
      truncated.lastIndexOf("。"),
      truncated.lastIndexOf("、"),
      truncated.lastIndexOf("/"),
      truncated.lastIndexOf("／"),
      truncated.lastIndexOf(" ")
    )
    t = lastBreak > 30 ? truncated.slice(0, lastBreak).trim() : truncated.trim()
  }

  return t || "求人"
}

// ========================================
// 待遇タグ抽出（取り込み時）
// ========================================

/** 待遇タグ抽出ルール: 正規表現 → タグ表記の対応表。 */
const TAG_PATTERNS: Array<{ pattern: RegExp; tag: string }> = [
  { pattern: /未経験(?!不可)|経験不問|経験不要/, tag: "未経験OK" },
  { pattern: /学歴不問/, tag: "学歴不問" },
  { pattern: /年齢不問|年齢不問|シニア(歓迎|活躍)/, tag: "年齢不問" },
  { pattern: /資格(取得|支援)|免許.{0,3}支援/, tag: "資格取得支援" },
  { pattern: /寮(完備|あり|有)|社宅|住宅手当/, tag: "寮・社宅あり" },
  { pattern: /マイカー通勤(可|OK)|車通勤(可|OK)/, tag: "マイカー通勤可" },
  { pattern: /駅(徒歩|から)/, tag: "駅近" },
  { pattern: /賞与(あり|有|年[12]回)|ボーナス/, tag: "賞与あり" },
  { pattern: /昇給(あり|有|年1回)/, tag: "昇給あり" },
  { pattern: /退職金(あり|有|制度)/, tag: "退職金あり" },
  { pattern: /週休\s*[2２]\s*日|完全週休2日/, tag: "週休2日" },
  { pattern: /土日(祝)?休/, tag: "土日休み" },
  { pattern: /日払い|週払い|前払い/, tag: "日払い・週払い" },
  { pattern: /交通費(支給|全額)/, tag: "交通費支給" },
  { pattern: /社会保険(完備|あり)|社保完備/, tag: "社保完備" },
  { pattern: /制服(支給|貸与)|作業着支給/, tag: "制服支給" },
  { pattern: /残業.{0,3}(なし|無し|少な)/, tag: "残業少なめ" },
  { pattern: /日勤(のみ|だけ)/, tag: "日勤のみ" },
  { pattern: /長期休暇|GW|年末年始|お盆休み/, tag: "長期休暇あり" },
  { pattern: /女性(活躍|歓迎)/, tag: "女性歓迎" },
  { pattern: /外国人(可|歓迎|活躍)/, tag: "外国人歓迎" },
]

/** タグを 5 つのグループに分類するためのテーブル。 */
const TAG_GROUP_MAP: Record<string, TagGroup> = {
  // 経験・年齢
  "未経験OK": "experience",
  "学歴不問": "experience",
  "年齢不問": "experience",
  "女性歓迎": "experience",
  "外国人歓迎": "experience",
  // 賃金
  "賞与あり": "wage",
  "昇給あり": "wage",
  "退職金あり": "wage",
  "日払い・週払い": "wage",
  "交通費支給": "wage",
  // 福利厚生・働き方
  "寮・社宅あり": "benefits",
  "資格取得支援": "benefits",
  "社保完備": "benefits",
  "制服支給": "benefits",
  // 時間・休日・通勤
  "週休2日": "time",
  "土日休み": "time",
  "残業少なめ": "time",
  "日勤のみ": "time",
  "長期休暇あり": "time",
  "マイカー通勤可": "time",
  "駅近": "time",
}

export type TagGroup = "wage" | "benefits" | "experience" | "time"

/**
 * タグ配列を 4 グループに分類する（求人詳細の「この求人の特徴」表示用）。
 * 未定義のタグは "benefits" にフォールバックする。
 */
export function groupTags(tags: string[]): Record<TagGroup, string[]> {
  const out: Record<TagGroup, string[]> = {
    wage: [],
    benefits: [],
    experience: [],
    time: [],
  }
  for (const tag of tags) {
    const group = TAG_GROUP_MAP[tag] ?? "benefits"
    if (!out[group].includes(tag)) out[group].push(tag)
  }
  return out
}

export const TAG_GROUP_LABELS: Record<TagGroup, string> = {
  wage: "賃金",
  benefits: "福利厚生・働き方",
  experience: "経験・年齢",
  time: "時間・休日・通勤",
}

/**
 * 求人テキスト（title + description + requirements）から待遇タグを抽出する。
 * 重複は自動排除、最大 12 件まで。
 */
export function extractTags(...texts: Array<string | null | undefined>): string[] {
  const haystack = texts.filter(Boolean).join("\n")
  if (!haystack) return []

  const found: string[] = []
  for (const { pattern, tag } of TAG_PATTERNS) {
    if (pattern.test(haystack) && !found.includes(tag)) {
      found.push(tag)
      if (found.length >= 12) break
    }
  }
  return found
}

// ========================================
// 給与フォールバック抽出（取り込み時）
// ========================================

// レンジのつなぎ（「250,000円〜300,000円」「9:00から18:00」）。
// 「から」は 2 文字なので文字クラス [...] には入れられない。以前は [〜~から-] と
// 書いていたため「か」「ら」の 1 文字ずつにしか反応せず、「から」で繋がれた給与・
// 勤務時間の上限が丸ごと落ちていた（逆に「円か300,000円」のような別の文には反応していた）。
// 全角チルダ「～」(U+FF5E) と全角ハイフン「－」も、波ダッシュ「〜」(U+301C) と
// 見た目が同じつなぎとして求人原稿で使われるため、同じ扱いにする。
const RANGE_SEP = "(?:〜|～|~|から|-|－)"

// 金額 1 つ分。「250,000円」「25万円」「1.2万円」「20万5千円」「20万5,000円」「9千円」を読む。
// 以前は数字の直後の「万」「千」を読まず、「月給25万円」を 25 円、「日給1.2万円」を 1 円としていた。
// グループ: 1=数値 / 2=万 / 3=万の後ろの端数 / 4=端数の千 / 5=千 / 6=円
// 端数は「万」の直後に続き、後ろが「千」か「円」のときだけ読む（「25万 3ヶ月は試用期間」の 3 を
// 端数にしない）。以前は「円」のときだけ読んでいたため、円を省いた「日給1万2千～1万5千円」で
// 「2千」が読めずにマッチがそこで切れ、下限 1 万・上限なしとして取り込まれていた。
const AMOUNT =
  "([\\d,，]+(?:\\.\\d+)?)\\s*(?:(万)(?:([\\d,，]+)(?:(千)|(?=\\s*円)))?|(千))?\\s*(円)?"
const AMOUNT_GROUPS = 6

function wageRangePattern(label: "月給" | "時給" | "日給"): RegExp {
  return new RegExp(
    `${label}[\\s　]*${AMOUNT}(?:\\s*${RANGE_SEP}\\s*${AMOUNT})?`,
    "g"
  )
}

type WageType = "monthly" | "hourly" | "daily"

// これより小さい額は読み違い（単位の取りこぼし、「月給3回払い」など）とみなして採用しない。
// 求人に「月給25円」のような金額を載せないための下限で、実在する賃金より十分に低くしてある。
const MIN_PLAUSIBLE_WAGE: Record<WageType, number> = {
  monthly: 10000,
  hourly: 100,
  daily: 1000,
}

const MONTHLY_PATTERN = wageRangePattern("月給")
const HOURLY_PATTERN = wageRangePattern("時給")
const DAILY_PATTERN = wageRangePattern("日給")
const ANNUAL_RANGE_PATTERN = new RegExp(
  `年収[\\s　]*([\\d,，]+)(?:\\s*万円?)?\\s*${RANGE_SEP}\\s*([\\d,，]+)\\s*万円?`
)
const WORKING_HOURS_PATTERN = new RegExp(
  `(\\d{1,2}[:：]\\d{2})\\s*${RANGE_SEP}\\s*(\\d{1,2}[:：]\\d{2})`
)

/**
 * salary{Min,Max} が null の場合に description / requirements から
 * 金額表記を抽出して埋める。
 *
 * 抽出パターン:
 * - 月給・時給・日給: 円（`250,000円`）、万・千（`25万円` / `1.2万円` / `20万5千円` / `9千円`）
 * - 年収: `年収\s*\d{2,4}万円`
 * - レンジ: `〜` / `～` / `~` / `から` / `-` で繋がれた 2 値
 */
export function fallbackSalary(
  text: string | null | undefined,
  current: { min: number | null; max: number | null; type: string | null }
): { min: number | null; max: number | null; type: string | null } {
  if (current.min !== null) return current // 既に値があれば触らない
  if (!text) return current

  // 月給優先で探す（最も一般的）
  const monthly = matchSalary(text, MONTHLY_PATTERN, "monthly")
  if (monthly) return monthly

  const hourly = matchSalary(text, HOURLY_PATTERN, "hourly")
  if (hourly) return hourly

  const daily = matchSalary(text, DAILY_PATTERN, "daily")
  if (daily) return daily

  // 年収（万円単位）— レンジを先に試して、無ければ単一値
  const annualRange = text.match(ANNUAL_RANGE_PATTERN)
  if (annualRange) {
    return {
      min: parseInt(annualRange[1].replace(/[,，]/g, ""), 10) * 10000,
      max: parseInt(annualRange[2].replace(/[,，]/g, ""), 10) * 10000,
      type: "annual",
    }
  }
  const annualSingle = text.match(/年収[\s　]*([\d,，]+)\s*万円?/)
  if (annualSingle) {
    return {
      min: parseInt(annualSingle[1].replace(/[,，]/g, ""), 10) * 10000,
      max: null,
      type: "annual",
    }
  }

  return current
}

const UNIT_YEN = { 万: 10000, 千: 1000 } as const

interface ParsedAmount {
  /** 円に直した額 */
  yen: number
  /** 単位を掛ける前の数値（「25〜35万円」の 25 を、上限の単位で読み直すため） */
  raw: number
  unit: keyof typeof UNIT_YEN | null
  /** 「万」「千」「円」のどれも付いていない */
  bare: boolean
}

const toNumber = (digits: string) => Number.parseFloat(digits.replace(/[,，]/g, ""))

/** AMOUNT 1 つ分のグループを金額にする。offset は 1 つ目のグループの位置 */
function parseAmount(m: RegExpMatchArray, offset: number): ParsedAmount | null {
  const [num, man, rest, restSen, sen, yenMark] = m.slice(offset, offset + AMOUNT_GROUPS)
  if (num === undefined) return null
  const raw = toNumber(num)
  if (Number.isNaN(raw)) return null
  const unit = man ? "万" : sen ? "千" : null
  if (!unit) return { yen: Math.floor(raw), raw, unit, bare: !yenMark }
  // 「20万5千円」「20万5,000円」の端数。1 万以上の「端数」は金額の続きではないので捨てる
  const fraction = rest ? toNumber(rest) * (restSen ? 1000 : 1) : 0
  const yen = Math.round(raw * UNIT_YEN[unit]) + (fraction < 10000 ? fraction : 0)
  return { yen, raw, unit, bare: false }
}

/**
 * 下限の額。「25〜35万円」のように下限に単位が無ければ、上限と同じ単位で読む。
 * 読み直した額が上限を超えるとき（「200,000〜25万円」）は、書かれた数字のまま使う。
 */
function lowerBound(lower: ParsedAmount, upper: ParsedAmount | null): number {
  if (!upper?.unit || !lower.bare) return lower.yen
  const scaled = Math.round(lower.raw * UNIT_YEN[upper.unit])
  return scaled <= upper.yen ? scaled : lower.yen
}

// 単位も「円」も無い数字の直後にこれらが続くなら、金額ではなく年・日付・人数など。
const NON_WAGE_SUFFIX = /^[\s　]*(?:年|月|日|歳|才|名|人|時|分|回|ヶ|ヵ|ケ|カ月|か月|件|%|％)/

/**
 * レンジの「上限」として読んだ数字が、実は別の文の数字かどうか。
 * 「時給1,200円 - 2024年4月入社」「時給1,200円から 2024年…」の 2024 を上限にしない。
 */
function isNonWageNumber(upper: ParsedAmount, m: RegExpMatchArray, text: string): boolean {
  if (!upper.bare) return false
  const end = (m.index ?? 0) + m[0].length
  return NON_WAGE_SUFFIX.test(text.slice(end))
}

function matchSalary(
  text: string,
  pattern: RegExp,
  type: WageType
): { min: number; max: number | null; type: string } | null {
  // 最初に出てくる「月給2回払い」などで諦めず、金額として読める最初の表記を使う
  for (const m of text.matchAll(pattern)) {
    const lower = parseAmount(m, 1)
    const upper = parseAmount(m, 1 + AMOUNT_GROUPS)
    if (!lower) continue
    const min = lowerBound(lower, upper)
    if (min < MIN_PLAUSIBLE_WAGE[type]) continue
    // 下限より小さい「上限」は金額ではない（「月給200,000円から 3ヶ月は試用期間」の 3 など）。
    // つなぎに「から」を認めたぶん後続の数字を拾いやすくなるため、ここで落とす。
    const max =
      upper && upper.yen >= min && !isNonWageNumber(upper, m, text) ? upper.yen : null
    return { min, max, type }
  }
  return null
}

// ========================================
// 勤務条件抽出（表示時）
// ========================================

export interface WorkConditions {
  /** 勤務時間 (例: "9:00〜18:00") */
  workingHours: string | null
  /** 休日 (例: "土日祝休み") */
  holidays: string | null
  /** 通勤・アクセス (例: "○○駅 徒歩 5 分 / マイカー通勤可") */
  accessNote: string | null
  /** 加入保険 (例: "社会保険完備") */
  insurance: string | null
}

/**
 * description / requirements から勤務条件を抽出する（表示時に呼ぶ）。
 * 取り込みデータを変更しないので、抽出ロジックの調整が後付けで可能。
 */
export function extractWorkConditions(
  ...texts: Array<string | null | undefined>
): WorkConditions {
  const haystack = texts.filter(Boolean).join("\n")
  if (!haystack) {
    return { workingHours: null, holidays: null, accessNote: null, insurance: null }
  }

  // 勤務時間: HH:MM〜HH:MM
  const hoursMatch = haystack.match(WORKING_HOURS_PATTERN)
  const workingHours = hoursMatch
    ? `${hoursMatch[1].replace("：", ":")}〜${hoursMatch[2].replace("：", ":")}`
    : null

  // 休日
  let holidays: string | null = null
  if (/完全週休2日/.test(haystack)) holidays = "完全週休2日"
  else if (/週休\s*[2２]\s*日/.test(haystack)) holidays = "週休2日"
  else if (/土日祝休/.test(haystack)) holidays = "土日祝休み"
  else if (/土日休/.test(haystack)) holidays = "土日休み"
  else if (/シフト制/.test(haystack)) holidays = "シフト制"
  else if (/日祝休/.test(haystack)) holidays = "日祝休み"

  // 通勤
  const access: string[] = []
  const station = haystack.match(/(\S{2,10})駅\s*(?:から|より)?\s*徒歩\s*(\d{1,2})\s*分/)
  if (station) access.push(`${station[1]}駅 徒歩${station[2]}分`)
  if (/マイカー通勤(可|OK)|車通勤(可|OK)/.test(haystack)) access.push("マイカー通勤可")
  if (/自転車通勤(可|OK)/.test(haystack)) access.push("自転車通勤可")
  const accessNote = access.length > 0 ? access.join(" / ") : null

  // 保険
  let insurance: string | null = null
  if (/社会保険完備|社保完備/.test(haystack)) insurance = "社会保険完備"
  else if (/雇用[\s・]保険|労災[\s・]保険|健康保険|厚生年金/.test(haystack)) {
    const items: string[] = []
    if (/雇用保険/.test(haystack)) items.push("雇用")
    if (/労災保険/.test(haystack)) items.push("労災")
    if (/健康保険/.test(haystack)) items.push("健康")
    if (/厚生年金/.test(haystack)) items.push("厚生年金")
    insurance = items.length > 0 ? items.join("・") : null
  }

  return { workingHours, holidays, accessNote, insurance }
}

// ========================================
// description セクション分割（表示時）
// ========================================

export interface DescriptionSection {
  heading: string | null
  body: string
}

/**
 * description を 【見出し】 や ■見出し で分割し、見出し付きセクションの配列にする。
 * 見出しが無いプレーンテキストは `[{ heading: null, body }]` として返す。
 */
export function formatDescriptionSections(
  description: string | null | undefined
): DescriptionSection[] {
  if (!description) return []
  const text = description.trim()
  if (!text) return []

  // 【...】 / 〔...〕 / ■...見出し系: 見出しの直前で split
  const sectionRegex = /(?=【[^】]{1,30}】|■[^\n]{1,30}|◆[^\n]{1,30})/g
  const parts = text.split(sectionRegex).filter((s) => s.trim())

  if (parts.length === 0) {
    return [{ heading: null, body: text }]
  }

  return parts.map((part) => {
    const headingMatch = part.match(/^(?:【([^】]{1,30})】|■\s*([^\n]{1,30})|◆\s*([^\n]{1,30}))/)
    if (headingMatch) {
      const heading = (headingMatch[1] || headingMatch[2] || headingMatch[3]).trim()
      const body = part.slice(headingMatch[0].length).trim()
      return { heading, body }
    }
    return { heading: null, body: part.trim() }
  })
}
