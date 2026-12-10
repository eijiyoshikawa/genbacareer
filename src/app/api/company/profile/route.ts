/**
 * PATCH /api/company/profile
 *
 * 企業ユーザーが自社のリッチコンテンツ（タグライン / ピッチ / 写真 / SNS）を更新する。
 * 承認待ちでも閲覧と編集は可能（公開反映は status=approved になってから）。
 *
 * 保存と同時に `lastContentUpdatedAt` を now() に更新 → 求人一覧の並び順
 * 評価に直結する。
 */

import { type NextRequest } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/db"
import { getSuspendedCompanyError, isCompanyAuthError, requireCompanyAuth } from "@/lib/company-auth"
import { computeRankScore } from "@/lib/ranking"
import { isSafeHttpsUrl } from "@/lib/safe-url"

export const dynamic = "force-dynamic"

const UNSAFE_URL_MESSAGE = "URL は https:// で始まる公開 URL を指定してください"

const profileSchema = z.object({
  tagline: z.string().max(200).optional().default(""),
  pitchHighlights: z.string().max(4000).optional().default(""),
  idealCandidate: z.string().max(4000).optional().default(""),
  employeeVoice: z.string().max(4000).optional().default(""),
  capital: z.string().max(100).optional().default(""),
  foundedOn: z.string().max(100).optional().default(""),
  // DB 列は VARCHAR(50)。100 まで通すと 51 文字以上で保存時に 500 になっていた
  employeeCount: z.string().max(50).optional().default(""),
  // ロゴ・職場写真は公開ページ / 画像サイトマップ / 構造化データにそのまま出る。
  // 画面からはアップローダーが返す自社ストレージの URL しか送られないが、API を
  // 直接呼べば任意の文字列を保存できたため、日程調整 URL と同じ基準で確かめる
  // (https のみ・localhost やプライベート IP は不可)。
  logoUrl: safeUrlOrEmpty(),
  photos: z
    .array(z.string().max(500).refine(isSafeHttpsUrl, UNSAFE_URL_MESSAGE))
    .max(12)
    .optional()
    .default([]),
  schedulingUrls: z
    .array(
      z.object({
        name: z.string().min(1).max(60),
        // 表示側 (parseSchedulingUrls) と同じ基準で保存時にも確かめる。保存だけ
        // 緩いと「保存できたのに応募者には出ない」状態になる。
        url: z.string().max(500).refine(isSafeHttpsUrl, UNSAFE_URL_MESSAGE),
        primary: z.boolean().optional(),
      })
    )
    .max(10)
    .optional()
    .default([]),
  instagramUrl: urlOrEmpty(),
  tiktokUrl: urlOrEmpty(),
  facebookUrl: urlOrEmpty(),
  xUrl: urlOrEmpty(),
  youtubeUrl: urlOrEmpty(),
})

function urlOrEmpty() {
  return z
    .string()
    .max(500)
    .optional()
    .default("")
    .refine(
      (v) => !v || /^https?:\/\//i.test(v),
      "URL は http(s):// で始めてください"
    )
}

function safeUrlOrEmpty() {
  return z
    .string()
    .max(500)
    .optional()
    .default("")
    .refine((v) => !v || isSafeHttpsUrl(v), UNSAFE_URL_MESSAGE)
}

function emptyToNull(s: string | undefined): string | null {
  if (!s) return null
  const t = s.trim()
  return t.length === 0 ? null : t
}

export async function PATCH(request: NextRequest) {
  const ctx = await requireCompanyAuth()
  if (isCompanyAuthError(ctx)) {
    return Response.json({ error: ctx.error }, { status: ctx.status })
  }
  // 利用停止 (却下) した企業は公開プロフィールを書き換えられないようにする
  const suspended = await getSuspendedCompanyError(ctx.companyId)
  if (suspended) {
    return Response.json({ error: suspended }, { status: 403 })
  }

  let body: z.infer<typeof profileSchema>
  try {
    body = profileSchema.parse(await request.json())
  } catch (err) {
    return Response.json(
      {
        error: "invalid_body",
        issues: err instanceof z.ZodError ? err.issues : [],
      },
      { status: 400 }
    )
  }

  const updated = await prisma.company.update({
    where: { id: ctx.companyId },
    data: {
      tagline: emptyToNull(body.tagline),
      pitchHighlights: emptyToNull(body.pitchHighlights),
      idealCandidate: emptyToNull(body.idealCandidate),
      employeeVoice: emptyToNull(body.employeeVoice),
      capital: emptyToNull(body.capital),
      foundedOn: emptyToNull(body.foundedOn),
      employeeCount: emptyToNull(body.employeeCount),
      logoUrl: emptyToNull(body.logoUrl),
      photos: body.photos ?? [],
      schedulingUrls: (body.schedulingUrls ?? []) as unknown as object,
      instagramUrl: emptyToNull(body.instagramUrl),
      tiktokUrl: emptyToNull(body.tiktokUrl),
      facebookUrl: emptyToNull(body.facebookUrl),
      xUrl: emptyToNull(body.xUrl),
      youtubeUrl: emptyToNull(body.youtubeUrl),
      lastContentUpdatedAt: new Date(),
    },
    select: {
      tagline: true,
      pitchHighlights: true,
      idealCandidate: true,
      employeeVoice: true,
      logoUrl: true,
      photos: true,
      schedulingUrls: true,
      instagramUrl: true,
      tiktokUrl: true,
      facebookUrl: true,
      xUrl: true,
      youtubeUrl: true,
      lastContentUpdatedAt: true,
    },
  })

  // この企業の全求人の rankScore を再計算（求人一覧の並び順反映用）
  // - 企業の SNS / 文字量 / 写真 / 更新フレッシュ度 が変わったので求人ごとに再評価
  const companyJobs = await prisma.job.findMany({
    where: { companyId: ctx.companyId },
    select: {
      id: true,
      description: true,
      requirements: true,
      salaryMin: true,
      salaryMax: true,
      employmentType: true,
      workHours: true,
      holidays: true,
      insurance: true,
      bonus: true,
      commuteAllowance: true,
      companyFeatures: true,
      businessContent: true,
      // 時間軸・人気シグナル。省くと新着加点と閲覧数加点が 0 で再計算され、
      // プロフィールを保存するたびに自社求人の順位が下がってしまう。
      publishedAt: true,
      expiresAt: true,
      viewCount: true,
    },
  })

  // 求人の多い企業で数百件の update を同時に投げると、接続数の少ない pooler で
  // 接続待ちのタイムアウトになり、保存済みなのに 500 を返していた。少しずつ流す
  const CHUNK = 20
  for (let i = 0; i < companyJobs.length; i += CHUNK) {
    await Promise.all(
      companyJobs.slice(i, i + CHUNK).map((job) =>
        prisma.job.update({
          where: { id: job.id },
          data: {
            rankScore: computeRankScore(job, updated),
          },
        })
      )
    )
  }

  return Response.json({
    success: true,
    rerankedJobs: companyJobs.length,
  })
}
