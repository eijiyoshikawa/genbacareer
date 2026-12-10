/**
 * 求職者向け通知の作成 / 既読化ヘルパー。
 *
 * Notification は inbox 表示専用なので、DB 接続不能や userId が無い場合は
 * 黙って失敗する（フローを止めないため）。
 */

import { prisma } from "@/lib/db"
import { pushUserNotification } from "@/lib/line-push-notifier"
import { parsePrefs, isInQuietHours } from "@/lib/notification-prefs"

export type NotificationType =
  | "application_status"
  | "system"
  | "promo"

const STATUS_NOTIFICATION_TITLE: Record<string, string> = {
  reviewing: "選考が開始されました",
  interview: "面接日程のご案内",
  offered: "内定のお知らせ",
  hired: "採用決定のお知らせ",
  rejected: "選考結果のお知らせ",
}

const STATUS_NOTIFICATION_BODY: Record<string, string> = {
  reviewing: "ご応募内容を確認し、書類選考を開始しました。",
  interview: "書類選考を通過いたしました。面接日程を担当者と調整してください。",
  offered: "選考通過おめでとうございます。内定のご案内をお送りしました。",
  hired: "正式採用となりました。今後の手続きについて、担当者よりご連絡いたします。",
  rejected:
    "ご応募ありがとうございました。今回はご縁が叶わない結果となりました。他の求人もご確認ください。",
}

/**
 * 単一の通知を作成し、紐付いた LINE 友だちにも push する。
 *
 * - inbox 行の作成失敗は警告ログのみで握り潰す（フローを止めない）
 * - LINE Push は最良努力 (best effort)、友だちが見つからなければスキップ
 */
export async function createNotification(input: {
  userId: string
  type: NotificationType
  title: string
  body?: string | null
  items?: string[]
  linkUrl?: string | null
  linkLabel?: string
  refId?: string | null
}): Promise<boolean> {
  // 戻り値: 受信箱に記録できた、または LINE で届けられたなら true。
  // false のとき呼び出し側 (新着アラート cron など) は「通知済み」の記録を進めない
  // (進めると、一時的な DB 障害で作成に失敗した新着が二度と通知されない)。
  // inbox 行は通知設定に関わらず常に作成 (ユーザーが履歴を後から見られるように)
  let createdId: string | null = null
  let pushed = false
  try {
    const row = await prisma.notification.create({
      data: {
        userId: input.userId,
        type: input.type,
        // 列の上限 (title 200 / linkUrl 500) を超えると create が失敗し、通知が
        // 受信箱にもダイジェストにも残らない。タイトルは切り詰め、長すぎるリンクは外す。
        title: input.title.slice(0, 200),
        body: input.body ?? null,
        linkUrl: input.linkUrl && input.linkUrl.length <= 500 ? input.linkUrl : null,
        refId: input.refId ?? null,
      },
      select: { id: true },
    })
    createdId = row.id
  } catch (e) {
    console.warn(`[notifications] create failed: ${e instanceof Error ? e.message : e}`)
  }

  // 3.4 ユーザーの通知設定を取得
  const user = await prisma.user
    .findUnique({
      where: { id: input.userId },
      select: { notificationPrefs: true },
    })
    .catch(() => null)
  const prefs = parsePrefs(user?.notificationPrefs)

  // 静音時間帯ならプッシュ系をスキップ (inbox には残る)
  if (isInQuietHours(prefs)) return createdId !== null

  // 即時配信は今ここで LINE Push。daily/weekly は line-digest cron がまとめて送る。
  // linePushedAt は「送信成功」の記録として使う（digest 側の再送判定にも使うため、
  // 実際には届いていないのに送信済み扱いにして黙って通知を失わないよう、
  // 成功したときだけマークする）。
  if (prefs.frequency === "immediate" && prefs.lineEnabled) {
    // await する: void のままだと呼び出し元 (cron / API) がレスポンスを返した時点で
    // 関数が凍結され、最後の数件の LINE 通知が送られないことがある。即時配信の
    // 通知は digest の再送対象にもならないため、落ちると届かないままになる。
    await pushUserNotification({
      userId: input.userId,
      title: input.title,
      body: input.body,
      items: input.items,
      linkUrl: input.linkUrl,
      linkLabel: input.linkLabel,
      kind: input.type,
    })
      .then((result) => {
        if (result === "sent") pushed = true
        if (result === "sent" && createdId) {
          return prisma.notification
            .update({
              where: { id: createdId },
              data: { linePushedAt: new Date() },
            })
            .catch(() => {})
        }
      })
      .catch((e) => {
        console.warn(
          `[notifications] line push failed: ${e instanceof Error ? e.message : e}`
        )
      })
  }
  return createdId !== null || pushed
}

/**
 * 応募ステータス遷移時に、求職者へ通知を 1 件作成する。
 * 未対応ステータス（applied 等）の場合は何もしない。
 */
export async function notifyApplicationStatusChange(input: {
  userId: string
  applicationId: string
  newStatus: string
  jobTitle: string
}): Promise<void> {
  const title = STATUS_NOTIFICATION_TITLE[input.newStatus]
  if (!title) return
  const body = STATUS_NOTIFICATION_BODY[input.newStatus] ?? null
  await createNotification({
    userId: input.userId,
    type: "application_status",
    title: `${title}: ${input.jobTitle}`,
    body,
    linkUrl: `/mypage/applications`,
    refId: input.applicationId,
  })
}

