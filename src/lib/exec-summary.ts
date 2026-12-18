/**
 * 経営ダッシュボード (slack_let・finance.let-inc.net) 向けの集計。GET /api/exec-summary から使う。
 * 返す形は全システム共通の「exec-summary 共通仕様」(人事システム・masterAI と同じ)。
 *
 * - 数字は件数だけ。応募者の名前・連絡先、紹介先の企業名は返さない
 * - 応募は 2 種類: サイトからの応募 (applications) と LINE からの応募 (line_leads)。主指標はその合計
 * - 掲載中の求人は建設の 8 職種だけ (CONSTRUCTION_CATEGORY_VALUES)
 * - 月の区切りは日本時間
 */

import { Prisma, type PrismaClient } from "@prisma/client"
import { CONSTRUCTION_CATEGORY_VALUES, getCategoryLabel } from "@/lib/categories"
import { LET_AGENCY_COMPANY_ID } from "@/lib/let-agency"
import { ALERT_AFTER_CONSECUTIVE_FAILURES, formatJst, loadLetImportHealth } from "@/lib/let-jobs/alert"

export type ExecUnit = "yen" | "count" | "hours" | "percent"
export type ExecAlert = { level: "info" | "warn" | "risk"; text: string }

export type ExecSummary = {
  ok: true
  system: string
  label: string
  asOf: string
  fyStart: string
  generatedAt: string
  headline: { key: string; label: string; unit: ExecUnit; fytd: number; month: number; prevMonth: number }
  kpis: { key: string; label: string; unit: ExecUnit; value: number; prev?: number; note?: string }[]
  monthly: { month: string; values: Record<string, number> }[]
  series: { key: string; label: string; unit: ExecUnit }[]
  breakdown: { title: string; unit: ExecUnit; items: { label: string; value: number }[] }[]
  alerts: ExecAlert[]
  letJobsImport: {
    configured: boolean
    lastSuccessAt: string | null
    consecutiveFailures: number
  }
}

/** 月ごとの応募の件数 (サイト / LINE、うち紹介求人への応募) */
export type MonthCounts = { site: number; line: number; letSite: number; letLine: number }

export type ExecSummaryInput = {
  asOf: string
  fyStart: string
  generatedAt: string
  /** "YYYY-MM" → 件数 (当月は月初〜asOf) */
  counts: Map<string, MonthCounts>
  activeJobsByCategory: { category: string; count: number }[]
  letActiveJobs: number
  letImport: { configured: boolean; lastSuccessAt: Date | null; consecutiveFailures: number }
  now?: Date
}

/** 紹介求人の取り込みが、この時間より長く成功していなければ注意を出す */
const IMPORT_STALE_MS = 3 * 60 * 60 * 1000
const DEFAULT_FY_START_MONTH = 10
/** monthly に並べる最大の月数 */
const MAX_MONTHS = 24

export function todayJst(now = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(now)
}

export function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split("-").map(Number)
  const d = new Date(Date.UTC(y, m - 1 + n, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`
}

export function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

/** asOf を含む会計年度の最初の月 (期首月は FISCAL_YEAR_START_MONTH、既定 10) */
export function fiscalYearStart(asOf: string, startMonth = DEFAULT_FY_START_MONTH): string {
  const y = Number(asOf.slice(0, 4))
  const m = Number(asOf.slice(5, 7))
  const year = m >= startMonth ? y : y - 1
  return `${year}-${String(startMonth).padStart(2, "0")}`
}

/** "YYYY-MM-DD" が暦の上で実在する日か (2026-13-01 や 2026-02-31 を弾く) */
function isRealDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

/** クエリ (asOf / fyStart) を読む。おかしな値は既定に戻す */
/** 期首月の設定値を読む。1〜12 の整数でなければ既定 (10 月) に戻す ("13" や "4.5" で "2026-13" のような月を作らない) */
export function fiscalStartMonthFrom(value: string | undefined): number {
  const n = Number(value)
  return Number.isInteger(n) && n >= 1 && n <= 12 ? n : DEFAULT_FY_START_MONTH
}

export function resolvePeriod(
  params: URLSearchParams,
  now = new Date(),
  startMonth = fiscalStartMonthFrom(process.env.FISCAL_YEAR_START_MONTH)
): { asOf: string; fyStart: string } {
  const asOfParam = params.get("asOf")
  const asOf = asOfParam && isRealDate(asOfParam) ? asOfParam : todayJst(now)
  const curMonth = asOf.slice(0, 7)
  const fyParam = params.get("fyStart")
  // monthly は最大 MAX_MONTHS か月分しか作らない。それより古い fyStart を受け入れると
  // 月の並びが途中で切れて当月が入らず、期累計 (fytd) も当月の分が抜ける
  const fyStart =
    fyParam &&
    /^\d{4}-(0[1-9]|1[0-2])$/.test(fyParam) &&
    fyParam <= curMonth &&
    fyParam >= addMonths(curMonth, -(MAX_MONTHS - 1))
      ? fyParam
      : fiscalYearStart(asOf, fiscalStartMonthFrom(String(startMonth)))
  return { asOf, fyStart }
}

export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = []
  for (let m = from; m <= to && out.length < MAX_MONTHS; m = addMonths(m, 1)) out.push(m)
  return out
}

const ZERO: MonthCounts = { site: 0, line: 0, letSite: 0, letLine: 0 }

function monthValues(c: MonthCounts): Record<string, number> {
  return {
    applications: c.site + c.line,
    siteApplications: c.site,
    lineLeads: c.line,
    letApplications: c.letSite + c.letLine,
  }
}

function buildAlerts(input: ExecSummaryInput): ExecAlert[] {
  const { letImport } = input
  const now = input.now ?? new Date()
  if (!letImport.configured) {
    return [{ level: "info", text: "紹介求人の取り込みが未設定です（JINJI_PUBLIC_JOBS_KEY）" }]
  }
  if (letImport.consecutiveFailures >= ALERT_AFTER_CONSECUTIVE_FAILURES) {
    return [{ level: "risk", text: `紹介求人の取り込みが ${letImport.consecutiveFailures} 回続けて失敗しています` }]
  }
  if (letImport.lastSuccessAt && now.getTime() - letImport.lastSuccessAt.getTime() > IMPORT_STALE_MS) {
    return [{ level: "warn", text: `紹介求人の取り込みが ${formatJst(letImport.lastSuccessAt)} から成功していません` }]
  }
  return []
}

/** 集計した件数から、共通仕様の形に組み立てる (純粋関数) */
export function buildExecSummary(input: ExecSummaryInput): ExecSummary {
  const curMonth = input.asOf.slice(0, 7)
  const prevMonth = addMonths(curMonth, -1)
  const valuesOf = (m: string) => monthValues(input.counts.get(m) ?? ZERO)
  const monthly = monthsBetween(input.fyStart, curMonth).map((month) => ({ month, values: valuesOf(month) }))
  const cur = valuesOf(curMonth)
  const prev = valuesOf(prevMonth)
  const fytd = monthly.reduce((s, r) => s + r.values.applications, 0)
  const activeJobs = input.activeJobsByCategory.reduce((s, r) => s + r.count, 0)
  const lastOk = input.letImport.lastSuccessAt

  return {
    ok: true,
    system: "genbacareer",
    label: "ゲンバキャリア",
    asOf: input.asOf,
    fyStart: input.fyStart,
    generatedAt: input.generatedAt,
    headline: {
      key: "applications",
      label: "応募数（サイト＋LINE）",
      unit: "count",
      fytd,
      month: cur.applications,
      prevMonth: prev.applications,
    },
    kpis: [
      { key: "applications_month", label: "応募数(当月・サイト＋LINE)", unit: "count", value: cur.applications, prev: prev.applications },
      { key: "line_leads_month", label: "LINEからの応募(当月)", unit: "count", value: cur.lineLeads, prev: prev.lineLeads },
      { key: "site_applications_month", label: "サイトからの応募(当月)", unit: "count", value: cur.siteApplications, prev: prev.siteApplications },
      { key: "let_applications_month", label: "紹介求人への応募(当月)", unit: "count", value: cur.letApplications, prev: prev.letApplications },
      { key: "active_jobs", label: "掲載中の求人(建設)", unit: "count", value: activeJobs },
      {
        key: "let_active_jobs",
        label: "うち紹介求人",
        unit: "count",
        value: input.letActiveJobs,
        note: lastOk ? `最後の取り込み成功: ${formatJst(lastOk)}` : "取り込みの成功記録なし",
      },
      { key: "applications_fytd", label: "応募数(期累計・サイト＋LINE)", unit: "count", value: fytd },
    ],
    monthly,
    series: [
      { key: "applications", label: "応募数（サイト＋LINE）", unit: "count" },
      { key: "letApplications", label: "紹介求人への応募", unit: "count" },
      { key: "lineLeads", label: "LINEからの応募", unit: "count" },
      { key: "siteApplications", label: "サイトからの応募", unit: "count" },
    ],
    breakdown: [
      {
        title: "掲載中の求人(職種別)",
        unit: "count",
        items: [...input.activeJobsByCategory]
          .sort((a, b) => b.count - a.count)
          .map((r) => ({ label: getCategoryLabel(r.category), value: r.count })),
      },
    ],
    alerts: buildAlerts(input),
    letJobsImport: {
      configured: input.letImport.configured,
      lastSuccessAt: lastOk ? lastOk.toISOString() : null,
      consecutiveFailures: input.letImport.consecutiveFailures,
    },
  }
}

// ---------------- DB から集める ----------------

type CountRow = { month: string; total: number; let_total: number }

/** 月ごとの件数 (日本時間で区切る)。table は固定の 2 つだけ (外から渡さない) */
async function countByMonth(
  prisma: PrismaClient,
  table: "applications" | "line_leads",
  from: string,
  toExclusive: string
): Promise<CountRow[]> {
  const t = Prisma.raw(`"${table}"`)
  // line_leads には「友だち追加だけ」「配信停止」「LINE ログイン連携」で作られる
  // status='follower' の行も入る。これらは応募ではないので数えない。
  const onlyApplications =
    table === "line_leads" ? Prisma.sql`AND x."status" <> 'follower'` : Prisma.empty
  return prisma.$queryRaw<CountRow[]>(Prisma.sql`
    SELECT to_char(x."created_at" AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM') AS month,
           count(*)::int AS total,
           count(*) FILTER (WHERE j."company_id" = ${LET_AGENCY_COMPANY_ID}::uuid)::int AS let_total
      FROM ${t} x
      LEFT JOIN "jobs" j ON j."id" = x."job_id"
     WHERE x."created_at" >= (${from}::timestamp AT TIME ZONE 'Asia/Tokyo')
       AND x."created_at" < (${toExclusive}::timestamp AT TIME ZONE 'Asia/Tokyo')
       ${onlyApplications}
     GROUP BY 1
  `)
}

function mergeCounts(site: CountRow[], line: CountRow[]): Map<string, MonthCounts> {
  const out = new Map<string, MonthCounts>()
  const get = (m: string) => out.get(m) ?? { ...ZERO }
  for (const r of site) out.set(r.month, { ...get(r.month), site: Number(r.total), letSite: Number(r.let_total) })
  for (const r of line) out.set(r.month, { ...get(r.month), line: Number(r.total), letLine: Number(r.let_total) })
  return out
}

export async function loadExecSummary(
  prisma: PrismaClient,
  period: { asOf: string; fyStart: string },
  opts: { now?: Date; env?: Record<string, string | undefined> } = {}
): Promise<ExecSummary> {
  const env = opts.env ?? process.env
  const now = opts.now ?? new Date()
  const curMonth = period.asOf.slice(0, 7)
  const prevMonth = addMonths(curMonth, -1)
  const from = `${prevMonth < period.fyStart ? prevMonth : period.fyStart}-01`
  const toExclusive = nextDay(period.asOf)
  const activeWhere = { status: "active", category: { in: [...CONSTRUCTION_CATEGORY_VALUES] } }

  const [site, line, byCategory, letActiveJobs, health] = await Promise.all([
    countByMonth(prisma, "applications", from, toExclusive),
    countByMonth(prisma, "line_leads", from, toExclusive),
    prisma.job.groupBy({ by: ["category"], where: activeWhere, _count: true }),
    prisma.job.count({ where: { ...activeWhere, companyId: LET_AGENCY_COMPANY_ID } }),
    loadLetImportHealth(prisma).catch(() => null),
  ])

  return buildExecSummary({
    ...period,
    generatedAt: now.toISOString(),
    counts: mergeCounts(site, line),
    activeJobsByCategory: byCategory.map((g) => ({ category: g.category, count: Number(g._count ?? 0) })),
    letActiveJobs,
    letImport: {
      configured: !!env.JINJI_PUBLIC_JOBS_KEY,
      lastSuccessAt: health?.lastSuccessAt ?? null,
      consecutiveFailures: health?.consecutiveFailures ?? 0,
    },
    now,
  })
}
