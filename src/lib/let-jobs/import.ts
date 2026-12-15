/**
 * 人事システム (jinji.let-inc.net) で「公開中」の求人を、紹介求人として取り込む。
 *
 * - 取得: GET {JINJI_PUBLIC_JOBS_URL} にヘッダー x-public-jobs-key = JINJI_PUBLIC_JOBS_KEY を付ける
 *   (人事システム側の PUBLIC_JOBS_KEY と同じ値。未設定なら何もしない)
 * - 保存: 「紹介求人の掲載元」企業 (src/lib/let-agency.ts) の直接掲載求人として作成・更新し、表示順は最上位 (0)
 * - 人事システムで公開をやめた求人 (一覧から消えた求人) は、ここで掲載終了 (closed) にする
 * - 取得に失敗したとき・返ってきた形がおかしいときは、何も変えずにエラーで終わる (掲載中の求人を誤って閉じない)
 *
 * 掲載を止めたいときは、人事システム側で求人のステータスを「公開中」以外にする
 * (ゲンバキャリアの管理画面で閉じても、次の取り込みで再び公開される)。
 */

import type { PrismaClient } from "@prisma/client"
import { computeDisplayPriority } from "@/lib/job-display-priority"
import { computeRankScore } from "@/lib/ranking"
import { planTier } from "@/lib/plans"
import {
  LET_AGENCY_COMPANY_ID,
  LET_AGENCY_COMPANY_NAME,
  LET_AGENCY_COMPANY_PROFILE,
} from "@/lib/let-agency"
import {
  LET_ALLOWED_CATEGORIES,
  letJobSchema,
  letJobsResponseSchema,
  letJobUuid,
  mapLetJob,
  type LetJobSkipReason,
  type MappedLetJob,
} from "./map"

export const DEFAULT_JINJI_PUBLIC_JOBS_URL = "https://jinji.let-inc.net/api/public-jobs"
const FETCH_TIMEOUT_MS = 20_000

/** 取り込み済みの求人 (掲載元の企業に属する求人) の、同期の判定に使う項目 */
export type ExistingLetJob = {
  id: string
  status: string
  displayPriority: number
  contentHash: string | null
}

export type LetJobSyncPlan = {
  create: MappedLetJob[]
  update: MappedLetJob[]
  unchanged: string[]
  /** 人事システムの一覧から消えたので掲載を終える求人の ID */
  close: string[]
}

/**
 * 取得した求人と、取り込み済みの求人を見比べて、作成・更新・掲載終了を決める (純粋関数)
 * keepOpen: 一覧には載っているが形が読めなかった求人の ID。人事システムではまだ公開中なので閉じない
 */
export function planLetJobSync(
  existing: ExistingLetJob[],
  incoming: MappedLetJob[],
  keepOpen: ReadonlySet<string> = new Set()
): LetJobSyncPlan {
  const byId = new Map(existing.map((e) => [e.id, e]))
  const plan: LetJobSyncPlan = { create: [], update: [], unchanged: [], close: [] }
  const seen = new Set<string>()
  for (const job of incoming) {
    if (seen.has(job.id)) continue
    seen.add(job.id)
    const cur = byId.get(job.id)
    if (!cur) plan.create.push(job)
    else if (cur.status === "active" && cur.displayPriority === 0 && cur.contentHash === job.contentHash) {
      plan.unchanged.push(job.id)
    } else plan.update.push(job)
  }
  for (const e of existing) {
    if (!seen.has(e.id) && !keepOpen.has(e.id) && e.status === "active") plan.close.push(e.id)
  }
  return plan
}

export type ParsedLetJobs = {
  jobs: MappedLetJob[]
  fetched: number
  /** 形が読めなかった件数 */
  invalid: number
  /** 形が読めなかった求人のうち、ID だけは読めたもの (ゲンバキャリア側の ID)。掲載終了にしない */
  invalidIds: string[]
  skipped: Record<LetJobSkipReason, number>
}

/** 人事システムの応答 (JSON) を検証して写す。応答全体の形がおかしければ例外にする */
export function parseLetJobsResponse(body: unknown): ParsedLetJobs {
  const envelope = letJobsResponseSchema.safeParse(body)
  if (!envelope.success) throw new Error("人事システムの応答の形が想定と違います")
  const out: ParsedLetJobs = {
    jobs: [],
    fetched: envelope.data.jobs.length,
    invalid: 0,
    invalidIds: [],
    skipped: { no_title: 0, no_prefecture: 0, not_construction: 0 },
  }
  for (const raw of envelope.data.jobs) {
    const parsed = letJobSchema.safeParse(raw)
    if (!parsed.success) {
      out.invalid++
      // 1 項目の型違いなどで読めなくても、人事システムでは公開中。ID が読めれば閉じずに残す
      const id = raw && typeof raw === "object" ? (raw as { id?: unknown }).id : undefined
      if (typeof id === "string" && id.trim()) out.invalidIds.push(letJobUuid(id.trim()))
      continue
    }
    const mapped = mapLetJob(parsed.data)
    if (!mapped.ok) out.skipped[mapped.reason]++
    else if (LET_ALLOWED_CATEGORIES.includes(mapped.job.category)) out.jobs.push(mapped.job)
    else out.skipped.not_construction++
  }
  return out
}

export type LetImportStats =
  | { configured: false }
  | {
      configured: true
      fetched: number
      invalid: number
      skipped: Record<LetJobSkipReason, number>
      created: number
      updated: number
      unchanged: number
      closed: number
      failed: number
    }

type FetchLike = (url: string, init: RequestInit) => Promise<Response>

async function fetchLetJobs(url: string, key: string, fetchImpl: FetchLike): Promise<unknown> {
  const res = await fetchImpl(url, {
    headers: { "x-public-jobs-key": key, accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`人事システムから求人を取得できませんでした (HTTP ${res.status})`)
  return res.json()
}

function hashOf(rawData: unknown): string | null {
  if (rawData && typeof rawData === "object" && !Array.isArray(rawData)) {
    const h = (rawData as Record<string, unknown>).contentHash
    if (typeof h === "string") return h
  }
  return null
}

/**
 * 掲載元の企業を用意する。無ければ作り、あれば名前・掲載元だけをそろえる (ロゴや紹介文の手直しは残す)。
 * 承認待ち (pending) のときだけ承認済みにする。管理者が却下 (rejected) した掲載元は承認に戻さない
 * (以前は毎時 approved に戻し、却下で閉じた紹介求人も次の取り込みで再公開していた)。
 * 戻り値はそろえたあとの承認状態。
 */
async function ensureAgencyCompany(prisma: PrismaClient, now: Date): Promise<string> {
  const existing = await prisma.company.findUnique({
    where: { id: LET_AGENCY_COMPANY_ID },
    select: { status: true },
  })
  if (existing && existing.status !== "pending" && existing.status !== "approved") {
    await prisma.company.update({
      where: { id: LET_AGENCY_COMPANY_ID },
      data: { name: LET_AGENCY_COMPANY_NAME, source: "direct" },
    })
    return existing.status
  }
  const company = await prisma.company.upsert({
    where: { id: LET_AGENCY_COMPANY_ID },
    create: {
      id: LET_AGENCY_COMPANY_ID,
      source: "direct",
      status: "approved",
      approvedAt: now,
      // 無料枠: 成果報酬の請求・外部の求人サイトへの配信の対象にしない
      planType: "campaign_free",
      planTier: planTier({ planType: "campaign_free", source: "direct" }),
      planActivatedAt: now,
      planNotes: "人事システム (jinji.let-inc.net) の公開中求人を自動で取り込む掲載元。手動で求人を追加しない",
      ...LET_AGENCY_COMPANY_PROFILE,
    },
    update: { name: LET_AGENCY_COMPANY_NAME, source: "direct", status: "approved" },
    select: { status: true },
  })
  return company.status
}

function jobData(job: MappedLetJob, now: Date, publishedAt: Date) {
  const fields = {
    title: job.title,
    category: job.category,
    subcategory: job.subcategory,
    occupationTitle: job.occupationTitle,
    employmentType: job.employmentType,
    description: job.description,
    requirements: job.requirements,
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    salaryType: job.salaryType,
    prefecture: job.prefecture,
    city: job.city,
    // 紹介先の企業が分かる番地は載せない
    address: null,
    benefits: job.benefits,
    tags: job.tags,
    workHours: job.workHours,
    workHoursNotes: job.workHoursNotes,
    holidays: job.holidays,
    holidaysOther: job.holidaysOther,
    insurance: job.insurance,
    smokingPolicy: job.smokingPolicy,
    trialPeriod: job.trialPeriod,
    requiredExperience: job.requiredExperience,
    recruitmentCount: job.recruitmentCount,
  }
  return {
    ...fields,
    companyId: LET_AGENCY_COMPANY_ID,
    source: "direct",
    status: "active",
    publishedAt,
    // 掲載の終了は人事システムのステータスで決める (期限では閉じない)
    expiresAt: null,
    displayPriority: computeDisplayPriority({
      source: "direct",
      companyId: LET_AGENCY_COMPANY_ID,
      salaryType: job.salaryType,
      salaryMin: job.salaryMin,
      salaryMax: job.salaryMax,
      employmentType: job.employmentType,
      workHours: job.workHours,
      workHoursNotes: job.workHoursNotes,
      holidays: job.holidays,
      annualHolidays: null,
      insurance: job.insurance,
      smokingPolicy: job.smokingPolicy,
      trialPeriod: job.trialPeriod,
      description: job.description,
      prefecture: job.prefecture,
    }),
    rankScore: computeRankScore({ ...fields, publishedAt }, null, now),
    rawData: { letJobId: job.letJobId, contentHash: job.contentHash },
  }
}

/**
 * 取り込みを 1 回実行する。
 * 1 件の書き込みに失敗しても残りは続け、失敗した件数を返す (次回の取り込みでやり直される)。
 */
export async function importLetJobs(
  prisma: PrismaClient,
  opts: { fetchImpl?: FetchLike; now?: Date; env?: Record<string, string | undefined> } = {}
): Promise<LetImportStats> {
  const env = opts.env ?? process.env
  const key = env.JINJI_PUBLIC_JOBS_KEY
  if (!key) return { configured: false }
  const url = env.JINJI_PUBLIC_JOBS_URL || DEFAULT_JINJI_PUBLIC_JOBS_URL
  const now = opts.now ?? new Date()

  const parsed = parseLetJobsResponse(await fetchLetJobs(url, key, opts.fetchImpl ?? fetch))

  const agencyStatus = await ensureAgencyCompany(prisma, now)
  if (agencyStatus !== "approved") {
    // 管理者が掲載元を却下している間は、作成・更新・掲載終了のどれもしない
    console.warn(`[let-jobs] skip import: agency company status=${agencyStatus}`)
    return {
      configured: true,
      fetched: parsed.fetched,
      invalid: parsed.invalid,
      skipped: parsed.skipped,
      created: 0,
      updated: 0,
      unchanged: 0,
      closed: 0,
      failed: 0,
    }
  }
  const rows = await prisma.job.findMany({
    where: { companyId: LET_AGENCY_COMPANY_ID },
    select: { id: true, status: true, displayPriority: true, publishedAt: true, rawData: true },
  })
  const publishedAtById = new Map(rows.map((r) => [r.id, r.publishedAt]))
  const plan = planLetJobSync(
    rows.map((r) => ({ id: r.id, status: r.status, displayPriority: r.displayPriority, contentHash: hashOf(r.rawData) })),
    parsed.jobs,
    new Set(parsed.invalidIds)
  )

  // 管理者が手動で掲載終了にした紹介求人を再公開しない。jobData() は status を
  // active に固定するため、/api/admin/jobs/[id]/close で閉じた求人が毎時の
  // 取り込みで active に戻っていた (HW 取り込みの Step 1.6 と同じく監査ログの
  // admin_close を印にする)。
  const inactiveIds = rows.filter((r) => r.status !== "active").map((r) => r.id)
  const adminClosed = new Set(
    inactiveIds.length > 0
      ? (
          await prisma.auditLog.findMany({
            where: { resourceType: "job", action: "admin_close", resourceId: { in: inactiveIds } },
            select: { resourceId: true },
          })
        )
          .map((l) => l.resourceId)
          .filter((v): v is string => !!v)
      : []
  )
  if (adminClosed.size > 0) {
    plan.update = plan.update.filter((job) => {
      if (!adminClosed.has(job.id)) return true
      plan.unchanged.push(job.id)
      return false
    })
  }

  let created = 0
  let updated = 0
  let failed = 0
  for (const job of plan.create) {
    try {
      await prisma.job.create({ data: { id: job.id, ...jobData(job, now, now) } })
      created++
    } catch (e) {
      failed++
      console.error(`[let-jobs] create ${job.id} failed: ${e instanceof Error ? e.message : e}`)
    }
  }
  for (const job of plan.update) {
    try {
      // 初回の公開日は変えない (取り込みのたびに「新着」扱いにしない)
      await prisma.job.update({
        where: { id: job.id },
        data: jobData(job, now, publishedAtById.get(job.id) ?? now),
      })
      updated++
    } catch (e) {
      failed++
      console.error(`[let-jobs] update ${job.id} failed: ${e instanceof Error ? e.message : e}`)
    }
  }
  let closed = 0
  // 「一覧に無い = 掲載終了」と判断できるのは、一覧を全件読めたときだけ。
  // 形が読めない行があった (人事システム側の項目の型変更など) ときや、一覧が空
  // (メンテナンス中の空応答など) のときに閉じると、読めなかっただけの求人まで
  // 一斉に掲載終了になる。そのときは今回は閉じずに次回の取り込みに任せる。
  // 届いた行が 1 件も掲載対象にならなかった (都道府県や職種の表記が人事システム側で
  // 変わった等) ときも、全件を一斉に閉じてしまうので閉じない。
  // 形が読めなくても ID が読めた行は planLetJobSync 側で閉じない (invalidIds)。
  // ID すら読めない行があったときだけ、どれが残っているか分からないので閉じない。
  const unidentified = parsed.invalid - parsed.invalidIds.length
  const listIncomplete = unidentified > 0 || parsed.fetched === 0 || parsed.jobs.length === 0
  if (plan.close.length > 0 && listIncomplete) {
    console.warn(
      `[let-jobs] skip closing ${plan.close.length} job(s): list incomplete (fetched=${parsed.fetched}, invalid=${parsed.invalid}, mapped=${parsed.jobs.length})`
    )
  } else if (plan.close.length > 0) {
    const r = await prisma.job.updateMany({
      where: { id: { in: plan.close }, companyId: LET_AGENCY_COMPANY_ID, status: "active" },
      data: { status: "closed" },
    })
    closed = r.count
  }

  return {
    configured: true,
    fetched: parsed.fetched,
    invalid: parsed.invalid,
    skipped: parsed.skipped,
    created,
    updated,
    unchanged: plan.unchanged.length,
    closed,
    failed,
  }
}
