/**
 * 紹介求人の取り込み (/api/cron/let-jobs-import) が止まったときのお知らせ。
 *
 * - 失敗の扱い: 取り込みが例外で止まった / 保存できなかった求人がある (failed > 0) /
 *   人事システムから求人が 1 件も届かない (fetched = 0)。鍵が未設定 (configured=false) のときは何もしない
 * - 1 回だけの失敗ではお知らせしない。3 回続けて失敗したら知らせる
 * - 失敗が続いている間は、お知らせは 24 時間に 1 回まで
 * - お知らせを出したあとに取り込みが成功したら「元に戻りました」を 1 回だけ知らせる
 * - 宛先: メール (LET_JOBS_ALERT_EMAILS、未設定なら ADMIN_EMAIL) と、任意で Slack (LET_JOBS_ALERT_SLACK_WEBHOOK)
 * - 送信は DRY_RUN / KILL_SWITCH に従う (src/lib/external-send.ts)
 * - 状態は crawler_sync_checkpoints の 1 行 (source = "let-jobs") に持つ (新しいテーブルは作らない)
 *     last_synced_at … 最後に取り込みが成功した時刻 (一度も成功していなければ 1970-01-01)
 *     last_cursor    … {"v":1,"fails":続けて失敗した回数,"alerting":お知らせ中か,"alertAt":最後に知らせた時刻,"lastRunAt":最後に動いた時刻}
 *     total_*        … 累計 (取込 = 作成件数、更新、skip = 取り込まなかった件数、err = 失敗した回)
 * お知らせには秘密の値 (鍵・Webhook URL) や応募者の情報を入れない。
 */

import type { PrismaClient } from "@prisma/client"
import { sendEmail } from "@/lib/email"
import { externalSendMode, type ExternalSendMode } from "@/lib/external-send"
import type { LetImportStats } from "./import"

export const LET_JOBS_CHECKPOINT_SOURCE = "let-jobs"
/** 何回続けて失敗したら知らせるか */
export const ALERT_AFTER_CONSECUTIVE_FAILURES = 3
/** 失敗が続いている間に、もう一度知らせるまでの間隔 */
export const ALERT_REPEAT_INTERVAL_MS = 24 * 60 * 60 * 1000

const NEVER = new Date(0)

export type LetAlertState = {
  consecutiveFailures: number
  lastSuccessAt: Date | null
  /** 最後にお知らせ (失敗) を出した時刻 */
  alertSentAt: Date | null
  /** 失敗のお知らせを出したまま、まだ元に戻っていない */
  alerting: boolean
  lastRunAt: Date | null
}

export const INITIAL_ALERT_STATE: LetAlertState = {
  consecutiveFailures: 0,
  lastSuccessAt: null,
  alertSentAt: null,
  alerting: false,
  lastRunAt: null,
}

export type LetImportOutcome = { ok: true } | { ok: false; reason: string }

export type LetImportRun = { stats: LetImportStats } | { error: unknown }

/** 失敗の理由を、そのまま人に見せてよい日本語にする (例外の生のメッセージは出さない) */
export function describeImportError(error: unknown): string {
  const name = error instanceof Error ? error.name : ""
  const message = error instanceof Error ? error.message : String(error ?? "")
  // import.ts が自分で投げる日本語のメッセージ (HTTP の番号だけを含む。鍵などは含まない)
  if (message.startsWith("人事システム")) return message.slice(0, 120)
  if (name === "TimeoutError" || name === "AbortError" || /timeout|timed out|aborted/i.test(message)) {
    return "人事システムの応答が時間内に返ってきませんでした"
  }
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET/i.test(message)) {
    return "人事システムに接続できませんでした"
  }
  return "取り込みの途中でエラーが起きました（詳しくは Vercel のログ [cron/let-jobs-import] を確認してください）"
}

/** 1 回の取り込みの結果を、成功 / 失敗 (理由つき) に分ける。鍵が未設定なら null (判定しない) */
export function classifyLetImport(run: LetImportRun): LetImportOutcome | null {
  if ("error" in run) return { ok: false, reason: describeImportError(run.error) }
  const { stats } = run
  if (!stats.configured) return null
  if (stats.failed > 0) {
    return { ok: false, reason: `求人 ${stats.failed} 件をゲンバキャリアに保存できませんでした` }
  }
  if (stats.fetched === 0) {
    return { ok: false, reason: "人事システムから公開中の求人が 1 件も届きませんでした" }
  }
  // 読めない行があると掲載終了の反映を止めている (import.ts の listIncomplete)。
  // そのまま成功扱いにすると、人事システムで終了した求人が掲載され続けても誰も気づかない
  if (stats.invalid > 0) {
    return {
      ok: false,
      reason: `人事システムの求人 ${stats.invalid} 件を読み取れませんでした（読めない求人は掲載終了にせず残しています）`,
    }
  }
  const skippedTotal = Object.values(stats.skipped).reduce((s, n) => s + n, 0)
  if (skippedTotal >= stats.fetched) {
    return {
      ok: false,
      reason: `人事システムの求人 ${stats.fetched} 件がすべて掲載対象外になりました（項目の表記が変わった可能性があります）`,
    }
  }
  return { ok: true }
}

export type LetAlertAction = "none" | "alert" | "recovered"

/** 前回までの状態と今回の結果から、次の状態と、知らせるかどうかを決める (純粋関数) */
export function decideLetAlert(
  prev: LetAlertState,
  outcome: LetImportOutcome,
  now: Date
): { next: LetAlertState; action: LetAlertAction } {
  if (outcome.ok) {
    const next: LetAlertState = {
      consecutiveFailures: 0,
      lastSuccessAt: now,
      alertSentAt: null,
      alerting: false,
      lastRunAt: now,
    }
    return { next, action: prev.alerting ? "recovered" : "none" }
  }
  const fails = prev.consecutiveFailures + 1
  const throttled =
    prev.alerting &&
    prev.alertSentAt !== null &&
    now.getTime() - prev.alertSentAt.getTime() < ALERT_REPEAT_INTERVAL_MS
  const shouldAlert = fails >= ALERT_AFTER_CONSECUTIVE_FAILURES && !throttled
  const next: LetAlertState = {
    consecutiveFailures: fails,
    lastSuccessAt: prev.lastSuccessAt,
    alertSentAt: shouldAlert ? now : prev.alertSentAt,
    alerting: prev.alerting || shouldAlert,
    lastRunAt: now,
  }
  return { next, action: shouldAlert ? "alert" : "none" }
}

// ---------------- 保存 (crawler_sync_checkpoints の 1 行) ----------------

type CheckpointRow = { lastSyncedAt: Date; lastCursor: string | null }

function parseDate(v: unknown): Date | null {
  if (typeof v !== "string") return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d
}

export function parseAlertState(row: CheckpointRow | null): LetAlertState {
  if (!row) return { ...INITIAL_ALERT_STATE }
  let meta: Record<string, unknown> = {}
  try {
    const parsed = row.lastCursor ? JSON.parse(row.lastCursor) : {}
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) meta = parsed
  } catch {
    meta = {}
  }
  const fails = Number(meta.fails)
  return {
    consecutiveFailures: Number.isFinite(fails) && fails > 0 ? Math.floor(fails) : 0,
    lastSuccessAt: row.lastSyncedAt.getTime() > 0 ? row.lastSyncedAt : null,
    alertSentAt: parseDate(meta.alertAt),
    alerting: meta.alerting === true,
    lastRunAt: parseDate(meta.lastRunAt),
  }
}

export function serializeAlertState(state: LetAlertState): CheckpointRow {
  const meta = {
    v: 1,
    fails: state.consecutiveFailures,
    alerting: state.alerting,
    alertAt: state.alertSentAt?.toISOString() ?? null,
    lastRunAt: state.lastRunAt?.toISOString() ?? null,
  }
  return { lastSyncedAt: state.lastSuccessAt ?? NEVER, lastCursor: JSON.stringify(meta) }
}

type CheckpointDb = Pick<PrismaClient, "crawlerSyncCheckpoint">

/** 取り込みの健康状態 (経営ダッシュボードの集計からも使う)。行が無ければ null */
export async function loadLetImportHealth(prisma: CheckpointDb): Promise<LetAlertState | null> {
  const row = await prisma.crawlerSyncCheckpoint.findUnique({
    where: { source: LET_JOBS_CHECKPOINT_SOURCE },
    select: { lastSyncedAt: true, lastCursor: true },
  })
  return row ? parseAlertState(row) : null
}

function runCounters(run: LetImportRun, outcome: LetImportOutcome) {
  const stats = "stats" in run && run.stats.configured ? run.stats : null
  const skipped = stats
    ? stats.invalid + Object.values(stats.skipped).reduce((a, b) => a + b, 0)
    : 0
  return {
    totalImported: stats?.created ?? 0,
    totalUpdated: stats?.updated ?? 0,
    totalSkipped: skipped,
    totalErrors: outcome.ok ? 0 : 1,
  }
}

async function saveAlertState(
  prisma: CheckpointDb,
  state: LetAlertState,
  counters: ReturnType<typeof runCounters>
): Promise<void> {
  const row = serializeAlertState(state)
  await prisma.crawlerSyncCheckpoint.upsert({
    where: { source: LET_JOBS_CHECKPOINT_SOURCE },
    create: { source: LET_JOBS_CHECKPOINT_SOURCE, ...row, ...counters },
    update: {
      ...row,
      totalImported: { increment: counters.totalImported },
      totalUpdated: { increment: counters.totalUpdated },
      totalSkipped: { increment: counters.totalSkipped },
      totalErrors: { increment: counters.totalErrors },
    },
  })
}

// ---------------- 文面 ----------------

export function formatJst(date: Date): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("ja-JP", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
      .formatToParts(date)
      .map((x) => [x.type, x.value])
  )
  return `${p.year}年${p.month}月${p.day}日 ${p.hour}:${p.minute}`
}

export type LetAlertMessage = { subject: string; text: string }

export function buildFailureMessage(state: LetAlertState, reason: string): LetAlertMessage {
  const last = state.lastSuccessAt ? formatJst(state.lastSuccessAt) : "まだありません"
  return {
    subject: "【要確認】ゲンバキャリアの紹介求人の取り込みが止まっています",
    text: [
      `ゲンバキャリアの紹介求人の取り込みが${state.consecutiveFailures}回続けて失敗しています（理由: ${reason}）。人事システム側の公開設定や鍵を確認してください。`,
      "",
      `最後に取り込みが成功した時刻: ${last}`,
      "取り込みは 1 時間に 1 回（毎時 20 分）動いています。直ったら「元に戻りました」とお知らせします。",
      "失敗が続いている間は、このお知らせを 24 時間に 1 回お送りします。",
    ].join("\n"),
  }
}

export function buildRecoveryMessage(now: Date, stats: LetImportStats | null): LetAlertMessage {
  const fetched = stats?.configured ? `（人事システムから ${stats.fetched} 件の求人を受け取りました）` : ""
  return {
    subject: "ゲンバキャリアの紹介求人の取り込みが元に戻りました",
    text: [
      `ゲンバキャリアの紹介求人の取り込みが元に戻りました。${formatJst(now)} に取り込みが成功しています${fetched}。`,
      "対応は必要ありません。",
    ].join("\n"),
  }
}

// ---------------- 送信 ----------------

type Env = Record<string, string | undefined>

export function alertRecipients(env: Env): string[] {
  const raw = env.LET_JOBS_ALERT_EMAILS?.trim() || env.ADMIN_EMAIL?.trim() || ""
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^\S+@\S+\.\S+$/.test(s))
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

export type AlertDeps = {
  sendEmailImpl?: typeof sendEmail
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>
}

export type AlertDelivery = { mode: ExternalSendMode; emails: number; slack: boolean }

/** お知らせを送る。DRY_RUN ならログだけ、KILL_SWITCH なら何もしない。送信の失敗は例外にしない */
export async function deliverLetAlert(
  message: LetAlertMessage,
  env: Env = process.env,
  deps: AlertDeps = {}
): Promise<AlertDelivery> {
  const mode = externalSendMode(env)
  const recipients = alertRecipients(env)
  const webhook = env.LET_JOBS_ALERT_SLACK_WEBHOOK?.trim() || ""
  if (mode === "killed") {
    console.warn(`[let-jobs-alert] KILL_SWITCH のため送信しません: ${message.subject}`)
    return { mode, emails: 0, slack: false }
  }
  if (mode === "dry_run") {
    console.info(
      `[let-jobs-alert] DRY_RUN: 送信せずに記録だけします (メール ${recipients.length} 件・Slack ${webhook ? "あり" : "なし"}): ${message.subject}\n${message.text}`
    )
    return { mode, emails: 0, slack: false }
  }
  if (recipients.length === 0 && !webhook) {
    console.warn("[let-jobs-alert] 宛先がありません (LET_JOBS_ALERT_EMAILS / ADMIN_EMAIL / LET_JOBS_ALERT_SLACK_WEBHOOK)")
  }
  const [emails, slack] = await Promise.all([
    sendAlertEmails(message, recipients, deps.sendEmailImpl ?? sendEmail),
    webhook ? postAlertSlack(message, webhook, deps.fetchImpl ?? fetch) : Promise.resolve(false),
  ])
  return { mode, emails, slack }
}

async function sendAlertEmails(
  message: LetAlertMessage,
  recipients: string[],
  send: typeof sendEmail
): Promise<number> {
  const html = `<div style="font-family:-apple-system, sans-serif; max-width:600px; margin:0 auto; white-space:pre-wrap">${escapeHtml(message.text)}</div><p style="color:#888;font-size:12px">ゲンバキャリア 自動通知</p>`
  let sent = 0
  for (const to of recipients) {
    try {
      const r = await send({ to, subject: message.subject, html, text: message.text })
      if (r?.success) sent++
    } catch (e) {
      console.warn(`[let-jobs-alert.email] failed: ${e instanceof Error ? e.message : e}`)
    }
  }
  return sent
}

async function postAlertSlack(
  message: LetAlertMessage,
  webhook: string,
  fetchImpl: NonNullable<AlertDeps["fetchImpl"]>
): Promise<boolean> {
  try {
    const res = await fetchImpl(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: `*${message.subject}*\n${message.text}` }),
    })
    if (!res.ok) console.warn(`[let-jobs-alert.slack] HTTP ${res.status}`)
    return res.ok
  } catch (e) {
    console.warn(`[let-jobs-alert.slack] failed: ${e instanceof Error ? e.message : e}`)
    return false
  }
}

// ---------------- cron から呼ぶ入口 ----------------

export type TrackResult = { tracked: false } | { tracked: true; action: LetAlertAction; state: LetAlertState }

/**
 * 1 回の取り込みの結果を記録し、必要ならお知らせを送る。cron の応答を変えないよう、呼び出し側で例外を握りつぶすこと。
 */
export async function trackLetImportRun(
  prisma: CheckpointDb,
  run: LetImportRun,
  opts: { now?: Date; env?: Env } & AlertDeps = {}
): Promise<TrackResult> {
  const outcome = classifyLetImport(run)
  if (!outcome) return { tracked: false }
  const now = opts.now ?? new Date()
  const prev = (await loadLetImportHealth(prisma)) ?? { ...INITIAL_ALERT_STATE }
  const { next, action } = decideLetAlert(prev, outcome, now)
  await saveAlertState(prisma, next, runCounters(run, outcome))
  if (action === "alert" && !outcome.ok) {
    await deliverLetAlert(buildFailureMessage(next, outcome.reason), opts.env, opts)
  } else if (action === "recovered") {
    await deliverLetAlert(buildRecoveryMessage(now, "stats" in run ? run.stats : null), opts.env, opts)
  }
  if (!outcome.ok) {
    console.warn(`[let-jobs-alert] 取り込み失敗 ${next.consecutiveFailures} 回連続: ${outcome.reason}`)
  }
  return { tracked: true, action, state: next }
}
