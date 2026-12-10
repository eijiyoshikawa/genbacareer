import { type NextRequest } from "next/server"
import { z } from "zod"
import { isSafeHttpsUrl } from "@/lib/safe-url"
import {
  findUnsupportedVideoUrl,
  UNSUPPORTED_VIDEO_URL_MESSAGE,
} from "@/lib/video-embed"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { CONSTRUCTION_CATEGORY_VALUES } from "@/lib/categories"
import { requireCompanyAuth, isCompanyAuthError, getPlanExpiredError } from "@/lib/company-auth"
import { revalidateAfterJobChange } from "@/lib/revalidate-public"
import { computeDisplayPriority } from "@/lib/job-display-priority"

// 建設業カテゴリのみ受け付ける。「その他 (other)」は公開一覧・サイトマップに出ないのに
// /jobs/{id} では公開されてしまうため、API でも弾く (投稿フォームの選択肢にも無い)。
const VALID_CATEGORIES: readonly string[] = CONSTRUCTION_CATEGORY_VALUES

const jobSchema = z.object({
  title: z.string().min(1).max(200),
  category: z.string().min(1).max(50),
  subcategory: z.string().max(50).nullable().optional(),
  employmentType: z.enum(["full_time", "part_time", "contract"]).nullable().optional(),
  // 上限は公開ページ・一覧・フィードの肥大化を防ぐための緩い値 (通常の求人の数倍)
  description: z.string().max(20000).nullable().optional(),
  requirements: z.string().max(10000).nullable().optional(),
  salaryMin: z.number().int().min(0).max(100_000_000).nullable().optional(),
  salaryMax: z.number().int().min(0).max(100_000_000).nullable().optional(),
  salaryType: z.enum(["monthly", "daily", "hourly", "annual"]).nullable().optional(),
  prefecture: z.string().min(1).max(10),
  city: z.string().max(50).nullable().optional(),
  address: z.string().max(300).nullable().optional(),
  benefits: z.array(z.string().max(200)).max(50).optional(),
  tags: z.array(z.string().max(100)).max(50).optional(),
  videoUrls: z.array(z.string().url().max(500)).max(6).optional(),
  // 求人画像は公開ページにそのまま埋め込む。https の公開 URL だけを受け付ける
  imageUrls: z
    .array(
      z
        .string()
        .max(500)
        .refine(isSafeHttpsUrl, "画像 URL は https:// で始まる公開 URL を指定してください")
    )
    .max(12)
    .optional(),
  status: z.enum(["draft", "active", "closed"]).optional(),
})

async function getCompanySession() {
  const session = await auth()
  if (!session?.user) return null

  const role = (session.user as { role?: string }).role
  if (role !== "company_admin" && role !== "company_member") return null

  const companyId = (session.user as { companyId?: string }).companyId
  if (!companyId) return null

  return { session, companyId, role }
}

export async function GET(request: NextRequest) {
  const ctx = await getCompanySession()
  if (!ctx) {
    return Response.json({ error: "企業アカウントでログインしてください" }, { status: 401 })
  }

  const { searchParams } = request.nextUrl
  const page = Math.min(10_000, Math.max(1, Math.trunc(Number(searchParams.get("page"))) || 1))
  const perPage = 20
  const status = searchParams.get("status")

  const where = {
    companyId: ctx.companyId,
    ...(status && status !== "all" ? { status } : {}),
  }

  const [jobs, total] = await Promise.all([
    prisma.job.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * perPage,
      take: perPage,
    }),
    prisma.job.count({ where }),
  ])

  return Response.json({ jobs, total, page, perPage })
}

export async function POST(request: NextRequest) {
  // 求人投稿は status=approved の企業のみ許可
  const ctx = await requireCompanyAuth({ requireApproved: true })
  if (isCompanyAuthError(ctx)) {
    return Response.json({ error: ctx.error }, { status: ctx.status })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "リクエストの形式が正しくありません" }, { status: 400 })
  }

  const parsed = jobSchema.safeParse(body)
  if (!parsed.success) {
    return Response.json(
      { error: "入力内容に誤りがあります", details: parsed.error.issues },
      { status: 400 }
    )
  }

  const data = parsed.data

  // 動画 URL は対応サービス (埋め込み表示できるもの) だけを受け付ける。
  // どの URL が原因か分かるよう、スキーマの汎用エラーとは別に返す。
  const unsupportedVideoUrl = findUnsupportedVideoUrl(data.videoUrls ?? [])
  if (unsupportedVideoUrl) {
    return Response.json(
      {
        error: `${UNSUPPORTED_VIDEO_URL_MESSAGE}: ${unsupportedVideoUrl.slice(0, 120)}`,
      },
      { status: 400 }
    )
  }

  if (!(VALID_CATEGORIES as readonly string[]).includes(data.category)) {
    return Response.json(
      { error: `無効なカテゴリです。有効な値: ${VALID_CATEGORIES.join(", ")}` },
      { status: 400 }
    )
  }

  if (
    data.salaryMin != null &&
    data.salaryMax != null &&
    data.salaryMax > 0 &&
    data.salaryMin > data.salaryMax
  ) {
    return Response.json(
      { error: "給与の下限は上限以下で入力してください" },
      { status: 400 }
    )
  }

  if (data.status === "active") {
    const planExpired = await getPlanExpiredError(ctx.companyId)
    if (planExpired) {
      return Response.json({ error: planExpired, code: "PLAN_EXPIRED" }, { status: 403 })
    }
  }

  const job = await prisma.job.create({
    data: {
      companyId: ctx.companyId,
      source: "direct",
      title: data.title,
      category: data.category,
      subcategory: data.subcategory ?? null,
      employmentType: data.employmentType ?? null,
      description: data.description ?? null,
      requirements: data.requirements ?? null,
      salaryMin: data.salaryMin ?? null,
      salaryMax: data.salaryMax ?? null,
      salaryType: data.salaryType ?? null,
      prefecture: data.prefecture,
      city: data.city ?? null,
      address: data.address ?? null,
      benefits: data.benefits ?? [],
      tags: data.tags ?? [],
      videoUrls: data.videoUrls ?? [],
      imageUrls: data.imageUrls ?? [],
      status: data.status ?? "draft",
      publishedAt: data.status === "active" ? new Date() : null,
      displayPriority: computeDisplayPriority({
        source: "direct",
        companyId: ctx.companyId,
        salaryType: data.salaryType ?? null,
        salaryMin: data.salaryMin ?? null,
        salaryMax: data.salaryMax ?? null,
        employmentType: data.employmentType ?? null,
        workHours: null,
        workHoursNotes: null,
        holidays: null,
        annualHolidays: null,
        insurance: null,
        smokingPolicy: null,
        trialPeriod: null,
        description: data.description ?? null,
        prefecture: data.prefecture,
      }), // source='direct' のため Tier 1 (紹介求人の掲載元なら Tier 0)。優先度ロジックの変更に追従できるよう関数経由でセット
    },
  })

  // GbizINFO リマインダー: 法人番号未登録の企業が active 求人を公開した場合、
  // 観測用ログを出す（将来的にメール通知 / Slack 通知につなげる足場）。
  // UI 側のバナーで既に注意喚起済みなので、ここでは強制せずログのみ。
  if (data.status === "active") {
    const company = await prisma.company.findUnique({
      where: { id: ctx.companyId },
      select: { corporateNumber: true, name: true },
    })
    if (company && !company.corporateNumber) {
      console.info(
        `[gbiz-reminder] job published without corporateNumber: companyId=${ctx.companyId} name=${company.name} jobId=${job.id}`
      )
    }
    revalidateAfterJobChange({ companyId: ctx.companyId })
  }

  return Response.json({ job }, { status: 201 })
}
