import { formatManYen } from "@/lib/salary-format"

/**
 * 求人フィードの給与表示。
 *
 * 以前は日給を区別しておらず、日給 15,000 円の求人が「15,000 円/月」と出ていた。
 * 上限だけが登録された求人も「応相談」になっていた。
 */
export function formatFeedSalary(job: {
  salaryMin: number | null
  salaryMax: number | null
  salaryType: string | null
}): string {
  const { salaryMin: min, salaryMax: max, salaryType: type } = job
  if (!min && !max) return "応相談"
  const unit =
    type === "hourly"
      ? "円/時"
      : type === "daily"
        ? "円/日"
        : type === "annual"
          ? "万円/年"
          : "円/月"
  const fmt = (n: number) =>
    type === "annual" ? formatManYen(n) : n.toLocaleString("ja-JP")
  if (min && max && max > min) return `${fmt(min)}〜${fmt(max)} ${unit}`
  if (min) return max === min ? `${fmt(min)} ${unit}` : `${fmt(min)} ${unit}〜`
  return `〜${fmt(max!)} ${unit}`
}
