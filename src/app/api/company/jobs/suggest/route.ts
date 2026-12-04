/**
 * POST /api/company/jobs/suggest
 *
 * 求人投稿ウィザード用 AI 補助。
 * type=title         → タイトル候補 3 案
 * type=description  → 仕事内容ドラフト
 *
 * 認可: 承認済企業ユーザーのみ。
 */

import { type NextRequest } from "next/server"
import { z } from "zod"
import { requireCompanyAuth, isCompanyAuthError } from "@/lib/company-auth"
import {
  generateTitleSuggestions,
  generateDescriptionDraft,
  isAiSuggestConfigured,
} from "@/lib/ai-job-suggest"
import { rateLimitResponse } from "@/lib/rate-limit"
import { checkAiSuggestLimit } from "@/lib/usage-limits"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"
export const maxDuration = 30

const baseSchema = z.object({
  category: z.string().min(1).max(50),
  prefecture: z.string().min(1).max(20),
  city: z.string().max(100).nullable().optional(),
  employmentType: z.string().max(20).nullable().optional(),
  salaryMin: z.number().int().min(0).nullable().optional(),
  salaryMax: z.number().int().min(0).nullable().optional(),
  // AI に渡す文章の長さ (= 1 回あたりの料金) に上限を付ける。
  // 画面では自由入力をカンマで区切って送る。「、」で区切った長い 1 項目も
  // 通るよう、1 項目の上限は広めにしている。
  benefits: z.array(z.string().max(500)).max(50).optional(),
  tags: z.array(z.string().max(500)).max(50).optional(),
})

const titleSchema = baseSchema.extend({ type: z.literal("title") })

const descSchema = baseSchema.extend({
  type: z.literal("description"),
  title: z.string().min(1).max(200),
})

const bodySchema = z.discriminatedUnion("type", [titleSchema, descSchema])

export async function POST(request: NextRequest) {
  const ctx = await requireCompanyAuth({ requireApproved: true })
  if (isCompanyAuthError(ctx)) {
    return Response.json({ error: ctx.error }, { status: ctx.status })
  }

  if (!isAiSuggestConfigured()) {
    return Response.json(
      { error: "AI 提案は現在ご利用いただけません（API キー未設定）" },
      { status: 503 }
    )
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: "リクエストの形式が正しくありません" }, { status: 400 })
  }

  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) {
    return Response.json(
      { error: "入力内容に誤りがあります", details: parsed.error.issues },
      { status: 400 }
    )
  }

  const data = parsed.data

  // AI API は 1 回ごとに料金がかかる。入力の確認が済んだものだけを数える。
  const rl = checkAiSuggestLimit(ctx.companyId)
  if (!rl.allowed) {
    return rateLimitResponse(
      rl,
      "AI 提案の利用回数が上限に達しました。しばらく時間を置いてから再度お試しください。"
    )
  }

  if (data.type === "title") {
    const titles = await generateTitleSuggestions(data)
    if (!titles) {
      return Response.json({ error: "提案を生成できませんでした" }, { status: 502 })
    }
    return Response.json({ titles })
  }

  const description = await generateDescriptionDraft(data)
  if (!description) {
    return Response.json({ error: "提案を生成できませんでした" }, { status: 502 })
  }
  return Response.json({ description })
}
