/**
 * 外部への送信 (メール・Slack など) を止めるための共通スイッチ。
 *
 * 社内ルール: 外部送信を伴う処理は必ず DRY_RUN / KILL_SWITCH を通す。
 *   - KILL_SWITCH=1 (または true) … 何も送らない (ログも「止めた」とだけ残す)
 *   - DRY_RUN=1 (または true)     … 送らずに、送る予定だった内容の要約をログに出す
 * 両方立っているときは KILL_SWITCH を優先する。
 */

export type ExternalSendMode = "send" | "dry_run" | "killed"

function isOn(value: string | undefined): boolean {
  const v = value?.trim().toLowerCase()
  return v === "1" || v === "true" || v === "yes" || v === "on"
}

export function externalSendMode(
  env: Record<string, string | undefined> = process.env
): ExternalSendMode {
  if (isOn(env.KILL_SWITCH)) return "killed"
  if (isOn(env.DRY_RUN)) return "dry_run"
  return "send"
}
