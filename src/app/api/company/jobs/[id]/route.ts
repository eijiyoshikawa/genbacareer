import { type NextRequest } from "next/server"
import { z } from "zod"
import { isSafeHttpsUrl } from "@/lib/safe-url"
import {
  findUnsupportedVideoUrl,
  UNSUPPORTED_VIDEO_URL_MESSAGE,
} from "@/lib/video-embed"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { revalidateAfterJobChange } from "@/lib/revalidate-public"
import { computeDisplayPriority } from "@/lib/job-display-priority"
import { CONSTRUCTION_CATEGORY_VALUES } from "@/lib/categories"
import { isValidUuid } from "@/lib/uuid"
import { requireCompanyAuth, isCompanyAuthError, getPlanExpiredError } from "@/lib/company-auth"
import { resolveHiringFee } from "@/lib/hiring-fee"

const VALID_CATEGORIES: readonly string[] = CONSTRUCTION_CATEGORY_VALUES

const updateJobSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  category: z.string().min(1).max(50).optional(),
  subcategory: z.string().max(50).nullable().optional(),
  employmentType: z.enum(["full_time", "part_time", "contract"]).nullable().optional(),
  // 上限は公開ページ・一覧・フィードの肥大化を防ぐための緩い値 (通常の求人の数倍)
  description: z.string().max(20000).nullable().optional(),
  requirements: z.string().max(10000).nullable().optional(),
  salaryMin: z.number().int().min(0).max(100_000_000).nullable().optional(),
  salaryMax: z.number().int().min(0).max(100_000_000).nullable().optional(),
  salaryType: z.enum(["monthly", "daily", "hourly", "annual"]).nullable().optional(),
  prefecture: z.string().min(1).max(10).optional(),
  city: z.string().max(50).nullable().optional(),
  address: z.string().max(300).nullable().optional(),
  benefits: z.array(z.string().max(200)).max(50).optional(),
  tags: z.array(z.string().max(100)).max(50).optional(),
  videoUrls: z.array(z.string().url().max(500)).max(6).optional(),
  // 求人画像は公開ページにそのまま埋め込む。https の公開 URL だけを受け付ける。
  // 検査は保存済みの値と突き合わせてから行う (下の findNewUnsafeImageUrl)。
  imageUrls: z.array(z.string().max(500)).max(12).optional(),
  status: z.enum(["draft", "active", "closed"]).optional(),
  /**
   * 楽観ロック用 ISO timestamp。GET で取得した updatedAt をそのまま PUT に
   * 渡すと、別タブ / 別ユーザーが同じレコードを編集した場合に競合検出して
   * 409 を返す（強制上書きを防ぐ）。
   */
  expectedUpdatedAt: z.string().datetime().optional(),
})

/** 送られてきた URL のうち、保存済みの一覧に無いもの (= 今回新しく足されたもの) */
function onlyNewUrls(
  submitted: string[] | undefined,
  stored: string[] | null | undefined
): string[] {
  if (!submitted) return []
  const known = new Set(stored ?? [])
  return submitted.filter((url) => !known.has(url))
}

async function getCompanySession() {
  const session = await auth()
  if (!session?.user) return null

  const role = (session.user as { role?: string }).role
  if (role !== "company_admin" && role !== "company_member") return null

  const companyId = (session.user as { companyId?: string }).companyId
  if (!companyId) return null

  return { companyId }
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await getCompanySession()
  if (!ctx) {
    return Response.json({ error: "企業アカウントでログインしてください" }, { status: 401 })
  }

  const { id } = await params
  if (!isValidUuid(id)) {
    return Response.json({ error: "求人が見つかりません" }, { status: 404 })
  }

  const job = await prisma.job.findUnique({
    where: { id },
    select: {
      id: true,
      companyId: true,
      title: true,
      category: true,
      subcategory: true,
      employmentType: true,
      description: true,
      requirements: true,
      salaryMin: true,
      salaryMax: true,
      salaryType: true,
      prefecture: true,
      city: true,
      address: true,
      benefits: true,
      tags: true,
      videoUrls: true,
      imageUrls: true,
      status: true,
      previewToken: true,
      updatedAt: true,
    },
  })
  if (!job || job.companyId !== ctx.companyId) {
    return Response.json({ error: "求人が見つかりません" }, { status: 404 })
  }

  return Response.json({ job })
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // 求人更新（公開への遷移を含む）は POST（新規投稿）と同様、status=approved の
  // 企業のみ許可する。以前は getCompanySession() のみで承認状態を見ておらず、
  // 却下/承認待ちに転落した企業でも既存求人を編集・再公開できてしまっていた。
  const ctx = await requireCompanyAuth({ requireApproved: true })
  if (isCompanyAuthError(ctx)) {
    return Response.json({ error: ctx.error }, { status: ctx.status })
  }

  const { id } = await params
  if (!isValidUuid(id)) {
    return Response.json({ error: "求人が見つかりません" }, { status: 404 })
  }

  const existing = await prisma.job.findUnique({
    where: { id },
    select: {
      companyId: true,
      status: true,
      publishedAt: true,
      updatedAt: true,
      source: true,
      hiringFeeAmount: true,
      salaryType: true,
      salaryMin: true,
      salaryMax: true,
      employmentType: true,
      workHours: true,
      workHoursNotes: true,
      holidays: true,
      annualHolidays: true,
      insurance: true,
      smokingPolicy: true,
      trialPeriod: true,
      description: true,
      prefecture: true,
      videoUrls: true,
      imageUrls: true,
    },
  })
  if (!existing || existing.companyId !== ctx.companyId) {
    return Response.json({ error: "求人が見つかりません" }, { status: 404 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "リクエストの形式が正しくありません" }, { status: 400 })
  }

  const parsed = updateJobSchema.safeParse(body)
  if (!parsed.success) {
    return Response.json(
      { error: "入力内容に誤りがあります", details: parsed.error.issues },
      { status: 400 }
    )
  }

  const { expectedUpdatedAt, ...data } = parsed.data

  // 動画 URL は対応サービス (埋め込み表示できるもの) だけを受け付ける。
  // どの URL が原因か分かるよう、スキーマの汎用エラーとは別に返す。
  //
  // 編集画面は保存済みの URL を毎回すべて送り返す。検査を厳しくする前に保存された
  // URL (http の画像、短縮 URL の動画など) をそのまま弾くと、タイトルを直すだけの
  // 保存も 400 になり、古い求人が編集できなくなっていた。新しく足された URL だけを
  // 検査する (保存済みの値は公開ページへの出力時にも検査している)。
  const unsupportedVideoUrl = findUnsupportedVideoUrl(
    onlyNewUrls(data.videoUrls, existing.videoUrls)
  )
  if (unsupportedVideoUrl) {
    return Response.json(
      {
        error: `${UNSUPPORTED_VIDEO_URL_MESSAGE}: ${unsupportedVideoUrl.slice(0, 120)}`,
      },
      { status: 400 }
    )
  }

  const unsafeImageUrl = onlyNewUrls(data.imageUrls, existing.imageUrls).find(
    (url) => !isSafeHttpsUrl(url)
  )
  if (unsafeImageUrl) {
    return Response.json(
      {
        error: `画像 URL は https:// で始まる公開 URL を指定してください: ${unsafeImageUrl.slice(0, 120)}`,
      },
      { status: 400 }
    )
  }

  // POST と同じカテゴリ制約 (建設業 9 カテゴリ固定)。PUT だけ素通しだと
  // 無効カテゴリが保存され、公開一覧から黙って消える。
  if (data.category !== undefined && !VALID_CATEGORIES.includes(data.category)) {
    return Response.json(
      { error: `無効なカテゴリです。有効な値: ${VALID_CATEGORIES.join(", ")}` },
      { status: 400 }
    )
  }

  // 公開 (active 化) は承認済み企業のみ。POST / 複製と同条件にし、
  // 審査中・否認済み企業が既存の下書きを PUT で公開できないようにする。
  if (data.status === "active" && existing.status !== "active") {
    const company = await prisma.company.findUnique({
      where: { id: ctx.companyId },
      select: { status: true },
    })
    if (company?.status !== "approved") {
      return Response.json(
        { error: "企業アカウントの審査が完了するまで求人を公開できません" },
        { status: 403 }
      )
    }
    // 運営が掲載終了にした求人は、企業側の操作では再公開させない。
    // (掲載終了の印は監査ログ。admin/jobs/[id]/close と action 名を揃えること)
    // 現在の状態が closed のときだけ確認していたため、closed → draft → active の
    // 2 回の更新で運営の掲載終了を回避できた。公開への遷移すべてで確認する。
    const adminClosed = await prisma.auditLog.findFirst({
      where: { resourceType: "job", resourceId: id, action: "admin_close" },
      select: { id: true },
    })
    if (adminClosed) {
      return Response.json(
        {
          error:
            "この求人は運営により掲載終了となっています。再公開をご希望の場合はお問い合わせください",
          code: "CLOSED_BY_ADMIN",
        },
        { status: 403 }
      )
    }
    const planExpired = await getPlanExpiredError(ctx.companyId)
    if (planExpired) {
      return Response.json({ error: planExpired, code: "PLAN_EXPIRED" }, { status: 403 })
    }
  }

  // 楽観ロック: クライアントが取得した時点から変わっていなければ更新を許可
  if (expectedUpdatedAt) {
    const expected = new Date(expectedUpdatedAt).getTime()
    const actual = existing.updatedAt.getTime()
    if (Math.abs(actual - expected) > 1000) {
      // 1 秒以上ズレていたら別の編集が入った可能性
      return Response.json(
        {
          error: "他の編集が反映されています。最新の内容を読み込み直してから保存してください",
          code: "STALE_UPDATE",
          currentUpdatedAt: existing.updatedAt.toISOString(),
        },
        { status: 409 }
      )
    }
  }

  // Set publishedAt when first publishing
  const publishedAt =
    data.status === "active" && !existing.publishedAt
      ? new Date()
      : undefined

  // 編集後の値で displayPriority を再計算（賃金タイプや明示項目の変更を反映）
  const merged = {
    source: existing.source,
    companyId: existing.companyId,
    salaryType: data.salaryType !== undefined ? data.salaryType : existing.salaryType,
    salaryMin: data.salaryMin !== undefined ? data.salaryMin : existing.salaryMin,
    salaryMax: data.salaryMax !== undefined ? data.salaryMax : existing.salaryMax,
    employmentType:
      data.employmentType !== undefined ? data.employmentType : existing.employmentType,
    workHours: existing.workHours,
    workHoursNotes: existing.workHoursNotes,
    holidays: existing.holidays,
    annualHolidays: existing.annualHolidays,
    insurance: existing.insurance,
    smokingPolicy: existing.smokingPolicy,
    trialPeriod: existing.trialPeriod,
    description: data.description !== undefined ? data.description : existing.description,
    prefecture: data.prefecture !== undefined ? data.prefecture : existing.prefecture,
  }
  if (
    merged.salaryMin != null &&
    merged.salaryMax != null &&
    merged.salaryMax > 0 &&
    merged.salaryMin > merged.salaryMax
  ) {
    return Response.json(
      { error: "給与の下限は上限以下で入力してください" },
      { status: 400 }
    )
  }
  // 選考中の応募がある求人では、成果報酬の基準額が下がる給与変更を受け付けない。
  // 成果報酬は内定 (offered) にした時点の求人の給与から計算するため、内定の直前に
  // 月給 30 万 → 2.4 万 (または給与形態を年収に変更) と書き換えてから内定・採用にし、
  // あとで元に戻せば 126 万円の請求を約 10 万円にできた。内定時に給与が空だった応募は
  // 採用時の値で計算するので、offered も対象に含める。
  // 運営が確定額 (hiringFeeAmount) を設定済みの求人は給与に左右されないため対象外。
  const salaryTouched =
    data.salaryMin !== undefined ||
    data.salaryMax !== undefined ||
    data.salaryType !== undefined
  if (
    salaryTouched &&
    existing.hiringFeeAmount == null &&
    resolveHiringFee(merged) < resolveHiringFee(existing)
  ) {
    const inSelection = await prisma.application.count({
      where: {
        jobId: id,
        status: { in: ["applied", "reviewing", "interview", "offered"] },
      },
    })
    if (inSelection > 0) {
      return Response.json(
        {
          error:
            "選考中の応募があるため、給与の引き下げ・給与形態の変更はできません。選考の完了後に変更するか、info@let-inc.net までお問い合わせください",
          code: "SALARY_LOCKED",
        },
        { status: 409 }
      )
    }
  }

  const displayPriority = computeDisplayPriority(merged)

  const job = await prisma.job.update({
    where: { id },
    data: {
      ...data,
      ...(publishedAt ? { publishedAt } : {}),
      displayPriority,
    },
  })

  // GbizINFO リマインダー: draft → active への初回公開で法人番号未登録なら
  // 観測ログ。UI バナーで既に注意喚起しているため、ここでは記録のみ。
  if (publishedAt) {
    const company = await prisma.company.findUnique({
      where: { id: existing.companyId ?? "" },
      select: { corporateNumber: true, name: true },
    })
    if (company && !company.corporateNumber) {
      console.info(
        `[gbiz-reminder] job published without corporateNumber: companyId=${existing.companyId} name=${company.name} jobId=${id}`
      )
    }
  }

  // 公開中の求人に変更があった、または初回公開された場合のみ public ページを再生成。
  // draft 編集の度に revalidate する必要は無いので、active なケースに限定する。
  // 公開中 → 下書き / 募集終了 に変えたときも対象 (以前は対象外で、トップや企業ページに
  // 404 になる求人へのリンクが ISR の期限まで残っていた)。
  const touchesPublic = existing.status === "active" || data.status === "active"
  if (touchesPublic || publishedAt) {
    revalidateAfterJobChange({ companyId: existing.companyId })
  }

  return Response.json({ job })
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await requireCompanyAuth({ requireApproved: true })
  if (isCompanyAuthError(ctx)) {
    return Response.json({ error: ctx.error }, { status: ctx.status })
  }

  const { id } = await params
  if (!isValidUuid(id)) {
    return Response.json({ error: "求人が見つかりません" }, { status: 404 })
  }

  const existing = await prisma.job.findUnique({
    where: { id },
    select: { companyId: true, status: true },
  })
  if (!existing || existing.companyId !== ctx.companyId) {
    return Response.json({ error: "求人が見つかりません" }, { status: 404 })
  }

  // 応募が付いた求人を物理削除すると Application → BillingEvent まで cascade で
  // 消え、成果報酬の請求記録と応募者の履歴が失われる。応募がある場合は
  // 削除を拒否し、掲載終了 (closed) への変更を案内する。
  // 応募は現在 LINE 経由 (LineLead) で入る。Application だけを数えていたため、
  // LINE 応募が何件あっても削除でき、応募 (jobId が NULL になる) が企業の一覧から
  // 消えて、どの求人への応募だったかも運営側で追えなくなっていた。
  const [applicationCount, lineLeadCount] = await Promise.all([
    prisma.application.count({ where: { jobId: id } }),
    prisma.lineLead.count({ where: { jobId: id } }),
  ])
  if (applicationCount > 0 || lineLeadCount > 0) {
    return Response.json(
      {
        error:
          "応募のある求人は削除できません。掲載を止める場合はステータスを「掲載終了」に変更してください",
        code: "HAS_APPLICATIONS",
      },
      { status: 409 }
    )
  }

  await prisma.job.delete({ where: { id } })

  // 公開中だった求人の削除はトップ / 企業ページの一覧に影響するので再生成。
  if (existing.status === "active") {
    revalidateAfterJobChange({ companyId: existing.companyId })
  }

  return Response.json({ success: true })
}
