import Link from "next/link"
import { AlertTriangle, BookOpen } from "lucide-react"
import {
  explainError,
  manualHref,
  safeRawMessage,
  UNKNOWN_ADMIN_ERROR,
  type AdminErrorEntry,
} from "@/lib/admin-errors"

type Props = {
  /** 生のエラー（Error・文字列）。辞書に当てて案内を選ぶ */
  error?: unknown
  /** 辞書の項目を直接指定するとき（error より優先） */
  entry?: AdminErrorEntry
  /** 本番のエラー境界で Next.js が付ける番号（問い合わせ番号として出す） */
  digest?: string
  /** 一覧の行の中など、狭い所に出すとき */
  compact?: boolean
  className?: string
}

/**
 * 管理画面のエラー案内。「何が起きたか」「直し方」「マニュアルの該当箇所」と、
 * 問い合わせ用の元のエラー文（秘密を伏せて短く切ったもの）を出す。
 * 公開側（求職者・企業向け）の画面では使わない。
 */
export function AdminErrorNotice({ error, entry, digest, compact, className = "" }: Props) {
  const info = entry ?? (error === undefined ? UNKNOWN_ADMIN_ERROR : explainError(error))
  const raw = error === undefined ? "" : safeRawMessage(error)
  const pad = compact ? "p-3" : "p-4"

  return (
    <div
      role="alert"
      className={`border border-red-200 bg-red-50 ${pad} text-sm text-gray-800 ${className}`}
    >
      <p className="flex items-start gap-2 font-bold text-red-700">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <span className="min-w-0 break-words">{info.title}</span>
      </p>
      <dl className="mt-2 space-y-1.5 leading-relaxed">
        <div>
          <dt className="inline font-bold text-gray-700">何が起きたか：</dt>
          <dd className="inline break-words">{info.cause}</dd>
        </div>
        <div>
          <dt className="inline font-bold text-gray-700">直し方：</dt>
          <dd className="inline break-words">{info.fix}</dd>
        </div>
      </dl>
      <p className="mt-2">
        <Link
          href={manualHref(info)}
          className="inline-flex items-center gap-1 font-bold text-primary-700 underline underline-offset-2 hover:text-primary-800"
        >
          <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden />
          マニュアルの該当箇所 ›
        </Link>
      </p>
      {(raw || digest) && (
        <div className="mt-2 space-y-0.5 border-t border-red-100 pt-2 text-xs text-gray-500">
          {raw && <p className="break-all">元のエラー文：{raw}</p>}
          {digest && <p className="break-all">問い合わせ番号：{digest}</p>}
        </div>
      )}
    </div>
  )
}
