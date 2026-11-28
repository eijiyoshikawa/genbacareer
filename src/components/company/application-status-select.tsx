"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { VALID_STATUS_TRANSITIONS } from "@/lib/application-status"

const STATUS_OPTIONS = [
  { value: "applied", label: "応募済み" },
  { value: "reviewing", label: "選考中" },
  { value: "interview", label: "面接" },
  { value: "offered", label: "内定" },
  { value: "hired", label: "採用" },
  { value: "rejected", label: "不採用" },
]

const STATUS_LABELS: Record<string, string> = {
  ...Object.fromEntries(STATUS_OPTIONS.map((o) => [o.value, o.label])),
  withdrawn: "応募取り消し",
}

// 取り消せない変更 (応募者へのメール送信・成果報酬の請求対象化) は確認を挟む
const CONFIRM_MESSAGES: Record<string, string> = {
  hired:
    "採用を確定します。応募者に通知され、あとから変更できません。よろしいですか？",
  rejected:
    "不採用にします。応募者に通知され、あとから変更できません。よろしいですか？",
}

export function ApplicationStatusSelect({
  applicationId,
  currentStatus,
}: {
  applicationId: string
  currentStatus: string
}) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)

  async function handleChange(e: React.ChangeEvent<HTMLSelectElement>) {
    const newStatus = e.target.value
    if (newStatus === currentStatus) return
    const confirmMessage = CONFIRM_MESSAGES[newStatus]
    if (confirmMessage && !window.confirm(confirmMessage)) return

    setLoading(true)
    try {
      const res = await fetch(`/api/company/applications/${applicationId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      })

      if (!res.ok) {
        const data = await res.json()
        alert(data.error ?? "ステータスの更新に失敗しました")
        return
      }

      router.refresh()
    } catch {
      alert("通信エラーが発生しました")
    } finally {
      setLoading(false)
    }
  }

  // 選べるのは「いまの状態」と、そこから進める状態だけ。
  // 終端 (採用 / 不採用 / 応募者による取り消し) は変更できないので表示のみ。
  const nextStatuses = VALID_STATUS_TRANSITIONS[currentStatus] ?? []
  if (nextStatuses.length === 0) {
    return (
      <span className="inline-block border bg-gray-50 px-2 py-1 text-xs font-medium text-gray-600">
        {STATUS_LABELS[currentStatus] ?? currentStatus}
      </span>
    )
  }
  const options = STATUS_OPTIONS.filter(
    (opt) => opt.value === currentStatus || nextStatuses.includes(opt.value)
  )

  return (
    <select
      value={currentStatus}
      onChange={handleChange}
      disabled={loading}
      className="border px-2 py-1 text-xs font-medium shadow-sm disabled:opacity-50"
    >
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  )
}
