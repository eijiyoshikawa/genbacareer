/**
 * 求人プレビュー URL: `/jobs/preview/<token>`
 *
 * 下書き状態の求人を社内チェック用に共有するためのエントリーポイント。
 * トークンを Job.previewToken と照合し、一致すれば /jobs/<id> へリダイレクト。
 * （/jobs/<id> 自身は status を問わずレンダリングする既存挙動を維持）
 *
 * トークン不一致や未設定の場合は 404。
 */

import { redirect, notFound } from "next/navigation"
import { prisma, withDbRetry } from "@/lib/db"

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

  // DB の一時的な失敗を「存在しない」(404) と区別する。以前は失敗も 404 画面 (noindex 付き) を返しており、
  // 検索エンジンに実在するページを消えたと伝えていた。失敗時はエラー画面に任せる。
  const job = await withDbRetry(() =>
    prisma.job
    .findUnique({
      where: { previewToken: token },
      select: { id: true, previewToken: true },
    })
  )

  if (!job) {
    notFound()
  }

  // 既存の求人詳細ページに転送（status を問わず描画される現行仕様を活用）
  redirect(`/jobs/${job.id}?preview=${encodeURIComponent(token)}`)
}
