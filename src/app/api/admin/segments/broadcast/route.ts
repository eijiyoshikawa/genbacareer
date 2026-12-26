/**
 * POST /api/admin/segments/broadcast
 *
 * セグメント条件 + 求人 jobIds を渡し、該当 lead 全員に LINE Push する。
 * - lineUserId が bind 済みの lead のみ送信対象
 * - LINE Messaging API のレート制限を考慮し、直列 100 件ずつ並列処理
 * - 結果を broadcast_logs に保存
 *
 * Body:
 *   {
 *     segment: { utmSource?, status?, jobCategory?, jobPrefecture?, viewedCategory?, viewedPrefecture?, lineBound?, createdSinceDays? },
 *     jobIds: string[1..5],
 *     freeText?: string
 *   }
 */

import { type NextRequest } from "next/server"
import { z } from "zod"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { toActorUuid } from "@/lib/actor-id"
import { isMessagingConfigured, pushMessage, type LineMessage } from "@/lib/line-messaging"
import { buildJobRecommendationFlex } from "@/lib/line-flex-builders"
import { resolveSegment, type Segment } from "@/lib/segment"
import { LEAD_STATUSES } from "@/lib/line-lead-status"
import { CONSTRUCTION_CATEGORY_VALUES } from "@/lib/categories"

export const dynamic = "force-dynamic"
// 最大 5000 人へ 10 件ずつ送るため、60 秒では途中で打ち切られうる
export const maxDuration = 300


const segmentSchema = z
  .object({
    utmSource: z.string().max(100).optional(),
    status: z.enum(LEAD_STATUSES).optional(),
    jobCategory: z.string().max(40).optional(),
    jobPrefecture: z.string().max(40).optional(),
    viewedCategory: z.string().max(40).optional(),
    viewedPrefecture: z.string().max(40).optional(),
    lineBound: z.boolean().optional(),
    createdSinceDays: z.number().int().positive().max(365).optional(),
  })
  .strict()

const bodySchema = z.object({
  segment: segmentSchema,
  jobIds: z.array(z.string().uuid()).min(1).max(5),
  freeText: z.string().max(500).optional(),
})

async function requireAdmin() {
  const session = await auth().catch(() => null)
  if (!session?.user) return null
  const role = (session.user as { role?: string }).role
  if (role !== "admin") return null
  return session
}

export async function POST(request: NextRequest) {
  const session = await requireAdmin()
  if (!session) return Response.json({ error: "unauthorized" }, { status: 401 })

  if (!isMessagingConfigured()) {
    return Response.json(
      { error: "line_not_configured" },
      { status: 503 }
    )
  }

  let body: z.infer<typeof bodySchema>
  try {
    const json = await request.json().catch(() => ({}))
    body = bodySchema.parse(json)
  } catch (err) {
    return Response.json(
      { error: "invalid_body", issues: err instanceof z.ZodError ? err.issues : [] },
      { status: 400 }
    )
  }

  // セグメント絞り込み（lineBound=true で必須化）
  const segment: Segment = { ...body.segment, lineBound: true }
  let leads: Awaited<ReturnType<typeof resolveSegment>>
  try {
    leads = await resolveSegment(segment)
  } catch (e) {
    console.error(`[broadcast] segment failed: ${e instanceof Error ? e.message : e}`)
    return Response.json(
      {
        error: "segment_unavailable",
        message: "配信先を確認できなかったため、配信を中止しました。時間をおいてもう一度お試しください。",
      },
      { status: 503 }
    )
  }
  // 対象 lead 取得
  const jobs = await prisma.job
    .findMany({
      where: {
        id: { in: body.jobIds },
        status: "active",
        category: { in: [...CONSTRUCTION_CATEGORY_VALUES] },
      },
      select: {
        id: true,
        title: true,
        prefecture: true,
        city: true,
        salaryMin: true,
        salaryMax: true,
        salaryType: true,
        category: true,
        tags: true,
      },
    })
    .catch(() => [])
  if (jobs.length === 0) {
    return Response.json({ error: "no_active_jobs" }, { status: 404 })
  }

  // 並列度を 10 件に絞って push（LINE API は短期 burst に弱い）
  const CONCURRENCY = 10
  let success = 0
  let failure = 0
  let skipped = 0

  // LineLead は応募ごとに 1 行。同じ人が複数の求人に応募していると同じ配信が
  // 人数分ではなく応募件数分届いていたため、lineUserId で 1 人 1 通にまとめる。
  const seenLineUsers = new Set<string>()
  const targets = leads.filter((lead) => {
    if (!lead.lineUserId) return true // 下の skipped 集計に回す
    if (seenLineUsers.has(lead.lineUserId)) return false
    seenLineUsers.add(lead.lineUserId)
    return true
  })

  for (let i = 0; i < targets.length; i += CONCURRENCY) {
    const batch = targets.slice(i, i + CONCURRENCY)
    await Promise.all(
      batch.map(async (lead) => {
        if (!lead.lineUserId) {
          skipped++
          return
        }
        const messages = buildMessages(lead.name, jobs, body.freeText)
        try {
          await pushMessage(lead.lineUserId, messages)
          success++
        } catch (e) {
          failure++
          console.warn(
            `[broadcast] push failed lead=${lead.id} err=${
              e instanceof Error ? e.message : e
            }`
          )
        }
      })
    )
  }

  // ログ保存
  const userId = toActorUuid((session.user as { id?: string } | undefined)?.id)
  await prisma.broadcastLog
    .create({
      data: {
        segment: JSON.parse(JSON.stringify(body.segment)),
        jobIds: body.jobIds,
        freeText: body.freeText ?? null,
        targetCount: targets.length,
        successCount: success,
        failureCount: failure,
        skippedCount: skipped,
        triggeredBy: userId,
      },
    })
    .catch((e) =>
      console.warn(`[broadcast] log insert failed: ${e instanceof Error ? e.message : e}`)
    )

  return Response.json({
    success: true,
    targetCount: targets.length,
    successCount: success,
    failureCount: failure,
    skippedCount: skipped,
  })
}

interface JobForBroadcast {
  id: string
  title: string
  prefecture: string
  city: string | null
  salaryMin: number | null
  salaryMax: number | null
  salaryType: string | null
  category: string
  tags: string[]
}

function buildMessages(
  name: string,
  jobs: JobForBroadcast[],
  freeText?: string
): LineMessage[] {
  const intro: string[] = [`${name} さんへ`]
  if (freeText) intro.push("", freeText)
  intro.push("", "条件に合いそうな求人をお送りします👷‍♂️")
  return [
    { type: "text", text: intro.join("\n") },
    buildJobRecommendationFlex({ jobs, altTextPrefix: "新着求人" }),
  ]
}
