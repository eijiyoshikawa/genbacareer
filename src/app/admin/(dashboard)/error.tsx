"use client"

import { useEffect } from "react"
import * as Sentry from "@sentry/nextjs"
import { RefreshCw } from "lucide-react"
import { AdminErrorNotice } from "@/components/admin/admin-error-notice"
import { UNKNOWN_ADMIN_ERROR } from "@/lib/admin-errors"

/**
 * 管理画面のエラー境界。サイドバーは残したまま、本文の所に案内を出す。
 * 本番では Next.js がサーバー側のエラー文を伏せる（digest だけが届く）ので、
 * その場合は「原因の分からないエラー」として案内し、digest を問い合わせ番号として出す。
 */
export default function AdminErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    console.error(error)
    Sentry.captureException(error, {
      tags: { boundary: "admin-error" },
      extra: { digest: error.digest },
    })
  }, [error])

  // digest 付き = サーバー側のエラー。本番では文言が伏せられているので辞書に当てない
  const masked = Boolean(error.digest) && process.env.NODE_ENV === "production"

  return (
    <div className="max-w-2xl">
      <h1 className="text-xl font-bold text-gray-900">画面を表示できませんでした</h1>
      <p className="mt-1 text-sm text-gray-600">
        下の案内を読んで、直し方を試してください。
      </p>
      <AdminErrorNotice
        className="mt-4"
        error={masked ? undefined : error}
        entry={masked ? UNKNOWN_ADMIN_ERROR : undefined}
        digest={error.digest}
      />
      <button
        type="button"
        onClick={reset}
        className="press mt-4 inline-flex items-center gap-1.5 bg-primary-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-primary-700"
      >
        <RefreshCw className="h-4 w-4" aria-hidden />
        もう一度読み込む
      </button>
    </div>
  )
}
