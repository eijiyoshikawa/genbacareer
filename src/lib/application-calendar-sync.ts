/**
 * 14.4 Application <-> Google Calendar 同期。
 *
 * Application.interviewAt / interviewVenue / interviewUrl の更新後に呼び出す。
 *
 * - interviewAt が set → 既存 event があれば update、無ければ create
 * - interviewAt が null → 既存 event を delete
 * - 企業が未連携なら何もしない (no-op)
 *
 * 失敗時はログを出して握りつぶす (面接情報の保存自体は失敗させない)。
 *
 * 二重作成の防止:
 *   面接情報の保存はレスポンス返却後にこの同期を呼ぶため、短い間に 2 回保存すると
 *   2 つの同期が並行して走る。以前はどちらも「予定はまだ無い」と読んで両方が予定を
 *   作り、求職者に招待メールが 2 通届いたうえ、片方の予定は ID が上書きされて以後の
 *   変更・削除が届かなくなっていた。
 *   予定を作る前に、googleCalendarEventId に「作成中」の印を条件付き更新で書き込み、
 *   書き込めた 1 つだけが作成する。作成した側は、作成中に保存された内容を取りこぼさ
 *   ないよう、作成後にもう一度だけ最新の内容に合わせ直す。
 *
 * 選考が終わった応募 (不採用・取り消し) は、面接日時が残っていても予定を消す。
 * 以前は不採用にしても予定と招待が残り、不採用の求職者が面接に来てしまう恐れがあった。
 */

import { prisma } from "@/lib/db"
import { isPlaceholderEmail } from "@/lib/email"
import {
  createCalendarEvent,
  deleteCalendarEvent,
  isCompanyCalendarConnected,
  updateCalendarEvent,
  type CalendarEventInput,
} from "@/lib/google-calendar"
import { parsePrefs } from "@/lib/notification-prefs"

const DEFAULT_DURATION_MIN = 60

/**
 * 面接が行われない (=予定を消す) 応募ステータス。
 * 不採用・辞退のあとも予定が残ると、求職者に有効な招待が届いたままになっていた。
 */
const CLOSED_STATUSES: ReadonlySet<string> = new Set(["rejected", "withdrawn"])

/**
 * 「作成中」の印。`creating:<書き込んだ時刻(ミリ秒)>` の形で googleCalendarEventId に入れる。
 * Google の予定 ID は英小文字と数字だけなので、実際の ID と重なることはない。
 */
const CLAIM_PREFIX = "creating:"
/**
 * 印がこれより古ければ、作成していた処理は途中で止まったとみなして引き継ぐ
 * (Google への作成リクエストは数秒で終わる)。
 */
const CLAIM_STALE_MS = 2 * 60_000

function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000)
}

function isClaim(eventId: string | null): eventId is string {
  return eventId !== null && eventId.startsWith(CLAIM_PREFIX)
}

function isFreshClaim(eventId: string | null, now: number): boolean {
  if (!isClaim(eventId)) return false
  const claimedAt = Number(eventId.slice(CLAIM_PREFIX.length))
  return Number.isFinite(claimedAt) && now - claimedAt <= CLAIM_STALE_MS
}

async function loadApplication(applicationId: string) {
  return prisma.application.findUnique({
    where: { id: applicationId },
    select: {
      id: true,
      companyId: true,
      status: true,
      interviewAt: true,
      interviewVenue: true,
      interviewUrl: true,
      googleCalendarEventId: true,
      user: {
        select: { name: true, email: true, status: true, notificationPrefs: true },
      },
      job: { select: { title: true } },
      company: { select: { name: true } },
    },
  })
}

type LoadedApplication = Awaited<ReturnType<typeof loadApplication>>
type SyncTarget = NonNullable<LoadedApplication> & { companyId: string }

function hasCompany(app: LoadedApplication): app is SyncTarget {
  return app !== null && app.companyId !== null
}

function buildEventInput(app: SyncTarget, start: Date): CalendarEventInput {
  // LINE ログイン・退会済みの仮アドレスは招待しても届かない (企業の Google にバウンスが返る)
  const email = app.user.email && !isPlaceholderEmail(app.user.email) ? app.user.email : null
  const candidateName = app.user.name ?? email ?? "求職者"
  const descLines: string[] = [
    `求職者: ${candidateName}`,
    email ? `Email: ${email}` : "",
    `求人: ${app.job.title}`,
    app.interviewUrl ? `オンライン面接 URL: ${app.interviewUrl}` : "",
    `応募詳細: https://www.genbacareer.jp/company/applications/${app.id}`,
  ].filter(Boolean)

  return {
    summary: `【面接】${candidateName} - ${app.job.title}`,
    description: descLines.join("\n"),
    startIso: start.toISOString(),
    endIso: addMinutes(start, DEFAULT_DURATION_MIN).toISOString(),
    location: app.interviewVenue ?? app.interviewUrl ?? undefined,
    // 招待メールは Google から求職者へ直接届く。退会・凍結済みの人 (メールは
    // deleted+<id>@deleted.local でバウンスする) や、通知設定でメールを OFF に
    // している人は招待しない (企業側カレンダーの予定としては残す)。
    attendees:
      email &&
      app.user.status === "active" &&
      parsePrefs(app.user.notificationPrefs).emailEnabled
        ? [email]
        : undefined,
  }
}

/** googleCalendarEventId が expected のままのときだけ next に書き換える。書けたら true。 */
async function swapEventId(
  applicationId: string,
  expected: string | null,
  next: string | null
): Promise<boolean> {
  const result = await prisma.application.updateMany({
    where: { id: applicationId, googleCalendarEventId: expected },
    data: { googleCalendarEventId: next },
  })
  return result.count === 1
}

/** 面接日時が消されたとき: 予定があれば削除する。 */
async function removeEvent(app: SyncTarget): Promise<void> {
  const eventId = app.googleCalendarEventId
  if (eventId === null) return
  if (isClaim(eventId)) {
    // 「作成中」の間は消す予定がまだ無い。作成した側が作成後に合わせ直して削除する。
    // 古い印 (作成が途中で止まったもの) だけ片付ける。
    if (!isFreshClaim(eventId, Date.now())) await swapEventId(app.id, eventId, null)
    return
  }
  await deleteCalendarEvent(app.companyId, eventId)
  await swapEventId(app.id, eventId, null)
}

/**
 * 予定を新しく作る。「作成中」の印を書けた 1 つの呼び出しだけが作成する。
 * @returns 作成したら true
 */
async function createEventOnce(app: SyncTarget, input: CalendarEventInput): Promise<boolean> {
  const claim = `${CLAIM_PREFIX}${Date.now()}`
  // 読んだときの値のままなら印を書く。並行する別の同期が先に書いていれば何もしない。
  if (!(await swapEventId(app.id, app.googleCalendarEventId, claim))) return false

  let eventId: string
  try {
    eventId = await createCalendarEvent(app.companyId, input)
  } catch (e) {
    // 作成に失敗したら印を外し、次の保存で作り直せるようにする
    await swapEventId(app.id, claim, null).catch(() => false)
    throw e
  }

  if (!(await swapEventId(app.id, claim, eventId))) {
    // 作成に時間がかかりすぎ、印が古いとみなされて別の同期に引き継がれていた。
    // こちらが作った予定は記録できないので、重複しないよう取り消す。
    await deleteCalendarEvent(app.companyId, eventId)
    return false
  }
  return true
}

/**
 * いまの応募内容を 1 回カレンダーに反映する。
 * @returns 予定を新しく作成したら true
 */
async function syncOnce(app: SyncTarget): Promise<boolean> {
  if (!app.interviewAt || CLOSED_STATUSES.has(app.status)) {
    await removeEvent(app)
    return false
  }

  const eventId = app.googleCalendarEventId
  // 別の同期がいま作成中。二重に作らない (作成した側が最新の内容に合わせ直す)。
  if (isFreshClaim(eventId, Date.now())) return false

  const input = buildEventInput(app, app.interviewAt)

  // 予定が見つからなければ作り直す。以前は更新の失敗を握りつぶして古い ID を
  // 持ち続けたため、Google 側で予定を消すか別アカウントで再連携すると、その応募の
  // 面接予定は二度とカレンダーに載らなかった。
  if (eventId !== null && !isClaim(eventId)) {
    const updated = await updateCalendarEvent(app.companyId, eventId, input)
    if (updated) return false
  }
  return createEventOnce(app, input)
}

function interviewChanged(before: SyncTarget, after: SyncTarget): boolean {
  return (
    (before.interviewAt?.getTime() ?? null) !== (after.interviewAt?.getTime() ?? null) ||
    before.interviewVenue !== after.interviewVenue ||
    before.interviewUrl !== after.interviewUrl ||
    before.status !== after.status
  )
}

export async function syncApplicationToCalendar(applicationId: string): Promise<void> {
  const app = await loadApplication(applicationId)
  if (!hasCompany(app)) return

  const { connected } = await isCompanyCalendarConnected(app.companyId)
  if (!connected) return

  try {
    const created = await syncOnce(app)
    if (!created) return

    // 作成している間に別の保存 (日時の変更・取り消し) があった場合、その同期は
    // 「作成中」を見て何もせずに終わっている。最新の内容に 1 回だけ合わせ直す。
    const latest = await loadApplication(applicationId)
    if (hasCompany(latest) && interviewChanged(app, latest)) {
      await syncOnce(latest)
    }
  } catch (e) {
    console.warn(
      `[calendar-sync] application=${app.id}: ${e instanceof Error ? e.message : e}`
    )
  }
}
