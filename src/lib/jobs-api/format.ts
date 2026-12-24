/**
 * HwJob 表示向けフォーマッタ。
 *
 * 注意: HANDOVER §9 により求人内容（title/description 等）の改変は禁止。
 * ここで行うのは「数値→桁区切り」「null→ダッシュ」など機械的変換のみ。
 */

const yenFormatter = new Intl.NumberFormat("ja-JP", { style: "currency", currency: "JPY", maximumFractionDigits: 0 })

export function formatYen(value: number | null | undefined): string | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  return yenFormatter.format(value)
}

const SALARY_TYPE_LABELS: Record<string, string> = {
  monthly: "月給",
  hourly: "時給",
  daily: "日給",
  annual: "年収",
}

const EMPLOYMENT_TYPE_LABELS: Record<string, string> = {
  full_time: "フルタイム",
  part_time: "パート",
  contract: "契約",
}

/** 給与形態のコード (monthly など) を画面用の日本語にする。知らない値はそのまま */
export function salaryTypeLabel(type: string | null | undefined): string | null {
  if (!type) return null
  return SALARY_TYPE_LABELS[type] ?? type
}

/** 雇用形態のコード (full_time など) を画面用の日本語にする。知らない値はそのまま */
export function employmentTypeLabel(type: string | null | undefined): string | null {
  if (!type) return null
  return EMPLOYMENT_TYPE_LABELS[type] ?? type
}

/**
 * salary.min/max の表示文字列。display があればそれを優先、無ければ数値から組み立てる。
 * 数値から組み立てるときは給与形態 (月給・時給・日給・年収) を頭に付ける。
 * 付けないと時給 1,200 円や年収 300 万円が単位なしの「¥1,200」「¥3,000,000」と出ていた。
 */
export function formatSalaryRange(salary: {
  display: string | null
  min: number | null
  max: number | null
  type?: string | null
}): string | null {
  if (salary.display) return salary.display
  const min = formatYen(salary.min)
  const max = formatYen(salary.max)
  const range = min && max && min !== max ? `${min} 〜 ${max}` : (min ?? max ?? null)
  if (!range) return null
  const unit = salary.type ? SALARY_TYPE_LABELS[salary.type] : undefined
  return unit ? `${unit} ${range}` : range
}

/**
 * ISO 日付 ("YYYY-MM-DD") を「YYYY年M月D日」に整形。null は null を返す。
 */
export function formatJpDate(iso: string | null | undefined): string | null {
  if (!iso) return null
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  if (!m) return iso
  const [, y, mo, d] = m
  return `${y}年${Number(mo)}月${Number(d)}日`
}

/**
 * lastSyncedAt 表示用：ISO datetime → "YYYY-MM-DD HH:mm"
 */
export function formatLastSynced(isoDatetime: string | null | undefined): string | null {
  if (!isoDatetime) return null
  const date = new Date(isoDatetime)
  if (Number.isNaN(date.getTime())) return null
  // サーバー (UTC) でも日本時間で表示する。getHours() 等だと 9 時間ずれる。
  const jst = new Date(date.getTime() + 9 * 60 * 60 * 1000)
  const y = jst.getUTCFullYear()
  const mo = String(jst.getUTCMonth() + 1).padStart(2, "0")
  const d = String(jst.getUTCDate()).padStart(2, "0")
  const h = String(jst.getUTCHours()).padStart(2, "0")
  const mi = String(jst.getUTCMinutes()).padStart(2, "0")
  return `${y}-${mo}-${d} ${h}:${mi}`
}
