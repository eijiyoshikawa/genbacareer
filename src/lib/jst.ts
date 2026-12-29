/**
 * 日本時間 (JST) での日時の文字列化。
 *
 * サーバー (Vercel) は UTC で動くため、toISOString() をそのまま CSV などに出すと
 * 9 時間早い時刻・前日の日付になる。人が読む出力ではここを通す。
 */

/** "2026-12-30 14:05" 形式 */
export function jstDateTime(d: Date): string {
  return d.toLocaleString("sv-SE", {
    timeZone: "Asia/Tokyo",
    dateStyle: "short",
    timeStyle: "short",
  })
}

/** "2026-12-30" 形式 */
export function jstDate(d: Date): string {
  return d.toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" })
}

/** <input type="datetime-local"> 用の "2026-12-30T14:05" (日本時間) */
export function toJstInputValue(d: Date): string {
  return jstDateTime(d).replace(" ", "T")
}

/** datetime-local の値を日本時間として解釈し、ISO 文字列 (UTC) にする */
export function fromJstInputValue(v: string): string {
  return new Date(`${v}${v.length === 16 ? ":00" : ""}+09:00`).toISOString()
}
