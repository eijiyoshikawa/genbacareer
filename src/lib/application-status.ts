/**
 * 企業側が応募ステータスを変更するときに許可する遷移。
 * 単体 PUT (/api/company/applications/[id]) と一括更新 (/bulk) で共有する。
 * hired / rejected / withdrawn は終端ステータス。
 */
export const VALID_STATUS_TRANSITIONS: Record<string, readonly string[]> = {
  applied: ["reviewing", "rejected"],
  reviewing: ["interview", "rejected"],
  interview: ["offered", "rejected"],
  offered: ["hired", "rejected"],
}

export function canTransitionStatus(from: string, to: string): boolean {
  return VALID_STATUS_TRANSITIONS[from]?.includes(to) ?? false
}

export type StatusHistoryEntry = {
  from: string
  to: string
  at: string
  by: string
  note?: string
}
