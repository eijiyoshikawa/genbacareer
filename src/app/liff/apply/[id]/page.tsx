import { notFound } from "next/navigation"
import { prisma, withDbRetry } from "@/lib/db"
import { LiffApplyForm } from "./liff-apply-form"
import { CONSTRUCTION_CATEGORY_VALUES } from "@/lib/categories"
import { isValidUuid } from "@/lib/uuid"
import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "LINE で応募",
  robots: { index: false, follow: false },
}

type Props = {
  params: Promise<{ id: string }>
}

export default async function LiffApplyPage({ params }: Props) {
  const { id } = await params
  if (!isValidUuid(id)) notFound()
  const liffId = process.env.NEXT_PUBLIC_LIFF_ID ?? ""

  // DB の一時的な失敗を「存在しない」(404) と区別する。以前は失敗も 404 画面 (noindex 付き) を返しており、
  // 検索エンジンに実在するページを消えたと伝えていた。失敗時はエラー画面に任せる。
  const job = await withDbRetry(() =>
    prisma.job
    .findUnique({
      where: { id },
      select: {
        id: true,
        title: true,
        category: true,
        prefecture: true,
        city: true,
        status: true,
        expiresAt: true,
        salaryMin: true,
        salaryMax: true,
        salaryType: true,
        company: { select: { name: true } },
      },
    })
  )

  if (!job || job.status !== "active") notFound()
  // 掲載期限切れ (cron が閉じる前) の求人には応募させない
  if (job.expiresAt && job.expiresAt <= new Date()) notFound()
  if (!CONSTRUCTION_CATEGORY_VALUES.includes(job.category as never)) notFound()

  return (
    <div className="min-h-screen bg-warm-50">
      <div className="mx-auto max-w-md p-4">
        <header className="bg-[#06C755] text-white p-4 mb-4">
          <p className="text-xs tracking-wider font-bold opacity-80">LINE 応募</p>
          <h1 className="mt-0.5 text-lg font-extrabold leading-tight">{job.title}</h1>
          <p className="mt-1 text-xs opacity-90">
            {job.company?.name ?? "（企業非公開）"} / {job.prefecture}
            {job.city ? ` ${job.city}` : ""}
          </p>
        </header>

        <LiffApplyForm
          liffId={liffId}
          jobId={job.id}
          jobTitle={job.title}
        />
      </div>
    </div>
  )
}
