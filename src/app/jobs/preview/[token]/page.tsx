/**
 * 求人プレビュー URL: `/jobs/preview/<token>`
 *
 * 下書き状態の求人を社内チェック用に共有するためのエントリーポイント。
 * トークンを Job.previewToken と照合し、一致すれば /jobs/<id> へリダイレクト。
 * （/jobs/<id> は ?preview=<token> が previewToken と一致した場合のみ下書きを描画）
 *
 * トークン不一致や未設定の場合は 404。
 */

import { redirect, notFound } from "next/navigation"
import { prisma } from "@/lib/db"

export const dynamic = "force-dynamic"

export default async function JobPreviewPage({
  params,
}: {
  params: Promise<{ token: string }>
}) {
  const { token } = await params
  if (!token || token.length < 16 || token.length > 64) {
    notFound()
  }

  const job = await prisma.job
    .findUnique({
      where: { previewToken: token },
      select: { id: true },
    })
    .catch(() => null)

  if (!job) {
    notFound()
  }

  // 求人詳細ページに転送。token を引き継ぎ、詳細ページ側で previewToken と照合する。
  redirect(`/jobs/${job.id}?preview=${encodeURIComponent(token)}`)
}
