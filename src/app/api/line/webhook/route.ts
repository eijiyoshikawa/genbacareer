/**
 * POST /api/line/webhook
 *
 * LINE Messaging API の Webhook 受信エンドポイント。
 *
 * - X-Line-Signature を検証（HMAC-SHA256 + base64）
 * - イベント種別ごとの処理:
 *   - follow: 友だち追加 → グリーティング + プロフィール保存 + 「ご応募時に入力した電話番号を送ってください」案内
 *   - message(text):
 *     - オプトアウト/イン キーワード判定
 *     - 電話番号 / メールが含まれていれば近日中の lead と自動 bind
 *     - FAQ パターン応答
 *   - unfollow: lineUserId をクリア（取り消し対応）
 *
 * 環境変数:
 *   LINE_CHANNEL_ACCESS_TOKEN
 *   LINE_CHANNEL_SECRET
 */

import { type NextRequest } from "next/server"
import {
  verifyWebhookSignature,
  replyMessage,
  getUserProfile,
  isMessagingConfigured,
  type FlexMessage,
} from "@/lib/line-messaging"
import { prisma } from "@/lib/db"
import { generateAiReply, isAiReplyConfigured } from "@/lib/ai-reply"
import { checkLineAiReplyLimit, checkLineAutoBindLimit } from "@/lib/usage-limits"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

interface LineEvent {
  type: string
  replyToken?: string
  source?: { userId?: string }
  timestamp?: number
  message?: { type?: string; text?: string }
}

const GREETING_TEXT = [
  "ご登録ありがとうございます🎉",
  "",
  "ゲンバキャリア公式 LINE です。",
  "気になる求人があればお気軽にメッセージください。担当者が 1 営業日以内にご返信します。",
  "",
  "▼ お申し込み済みの方へ",
  "応募フォームでご入力いただいた電話番号 or メールアドレスをこのトークに送ってください。",
  "応募内容と紐付けて、より早く担当者から折り返しできます。",
  "",
  "▼ よくあるご質問",
  "・「求人」と送ると最新の求人をご案内",
  "・「料金」と送ると料金体系をご案内",
  "・「会社」と送ると運営会社情報をご案内",
].join("\n")

const SITE_URL = process.env.NEXT_PUBLIC_BASE_URL ?? "https://www.genbacareer.jp"

// 友だち追加直後に送る「適職診断」誘導カード（あいさつに続けて送信）。
// ボタンタップで診断ページへ遷移（流入元は source=line_follow で計測）。
const SHINDAN_FLEX: FlexMessage = {
  type: "flex",
  altText: "まずは無料の建設業 適職診断（約1分）はいかがですか？",
  contents: {
    type: "bubble",
    body: {
      type: "box",
      layout: "vertical",
      contents: [
        {
          type: "text",
          text: "🧭 建設業 適職診断",
          weight: "bold",
          size: "lg",
          color: "#14181b",
        },
        {
          type: "text",
          text: "かんたん8問・約1分。あなたに向いている職種がわかり、そのまま求人も探せます。",
          wrap: true,
          size: "sm",
          color: "#57534e",
          margin: "md",
        },
      ],
    },
    footer: {
      type: "box",
      layout: "vertical",
      contents: [
        {
          type: "button",
          style: "primary",
          color: "#f37524",
          action: {
            type: "uri",
            label: "適職診断をはじめる（無料）",
            uri: `${SITE_URL}/shindan?source=line_follow`,
          },
        },
      ],
    },
  },
}

// 直近 14 日以内の lead と自動 bind する
const AUTO_BIND_WINDOW_DAYS = 14

function isOptOutRequest(input: string): boolean {
  const normalized = input.replace(/\s+/g, "").toLowerCase()
  if (normalized.length > 30) return false
  return /^(配信停止|停止|ストップ|stop|unsubscribe|解除|配信解除)$/.test(normalized)
}
function isOptInRequest(input: string): boolean {
  const normalized = input.replace(/\s+/g, "").toLowerCase()
  if (normalized.length > 30) return false
  return /^(配信再開|再開|start|subscribe)$/.test(normalized)
}

// メッセージから電話番号らしき文字列を抽出（日本の番号、+81 形式も対応）
const PHONE_REGEX = /(?:\+?81[-\s]?|0)\d{1,4}[-\s]?\d{1,4}[-\s]?\d{3,4}/g
// メッセージから email を抽出
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g
// 1 通あたりに照合する件数の上限
const MAX_PHONE_CANDIDATES_PER_MESSAGE = 2
const MAX_EMAIL_CANDIDATES_PER_MESSAGE = 1

/**
 * 電話番号を国内表記の数字だけに寄せる (+81 90-1234-5678 → 09012345678)。
 * 自動紐付けで「番号全体が一致するか」を比べるのに使う。
 */
function toNationalPhone(raw: string): string {
  const digits = raw.normalize("NFKC").replace(/\D/g, "")
  // "+81 (0)90-..." のように国番号の後に 0 を残した書き方
  if (digits.startsWith("810") && digits.length >= 12) return digits.slice(2)
  if (digits.startsWith("81") && (digits.length === 11 || digits.length === 12)) {
    return `0${digits.slice(2)}`
  }
  return digits
}

/**
 * 入力テキストから電話番号 or メールを抽出し、直近 N 日以内の未 bind lead と
 * マッチさせて lineUserId を結合する。
 *
 * 戻り値: bind した lead の name（あれば挨拶に使う）or null
 */
async function tryAutoBind(
  userId: string,
  displayName: string | null,
  text: string
): Promise<{ leadName: string; jobTitle: string | null } | null> {
  // 全角数字・全角英字・「ー」「－」区切りは応募フォーム (normalizeLeadPhone) と同じく
  // 半角に寄せてから抽出する。以前は ０９０－１２３４－５６７８ や 090ー1234ー5678
  // を送っても一致せず、紐付けされなかった。
  const normalized = text
    .normalize("NFKC")
    .replace(/[\u2010-\u2015\u2212\u30FC\uFF70]/g, "-")
  // 電話番号正規化: 数字とハイフン以外を除去
  // 1 通に番号・アドレスを大量に並べると、1 回分の試行で何百件も照合できてしまい
  // 回数制限の意味が無くなる。本人が送るのは通常 1 件なので、先頭の数件だけ使う。
  const phoneCandidates = (normalized.match(PHONE_REGEX) ?? [])
    .slice(0, MAX_PHONE_CANDIDATES_PER_MESSAGE)
    .map((p) => p.replace(/[\s+]/g, ""))
  const emailCandidates = (normalized.match(EMAIL_REGEX) ?? []).slice(
    0,
    MAX_EMAIL_CANDIDATES_PER_MESSAGE
  )
  if (phoneCandidates.length === 0 && emailCandidates.length === 0) return null

  // 照合の試行回数を絞る。「紐付けました」の返信の有無から、その番号・アドレスで
  // 応募した人がいるかを探れてしまうため、番号を変えながらの連投を止める。
  if (!checkLineAutoBindLimit(userId).allowed) return null

  const since = new Date(Date.now() - AUTO_BIND_WINDOW_DAYS * 24 * 60 * 60 * 1000)

  // Prisma で電話番号は正規化保存ではないので、保存フォーマット揺れに対応するため
  // 最後 8 桁が一致するもので拾う（市外局番無し / 0 始まり / +81 など揺れ吸収）
  const phoneLast8s = phoneCandidates
    .map((p) => p.replace(/\D/g, ""))
    .filter((p) => p.length >= 8)
    .map((p) => p.slice(-8))

  const candidates = await prisma.lineLead
    .findMany({
      where: {
        lineUserId: null,
        createdAt: { gte: since },
        OR: [
          ...(phoneLast8s.length > 0
            ? // 応募フォームは "090-1234-5678" 形式でも保存されるため、
              // 数字のみの末尾 8 桁に加えてハイフン入りの末尾も照合する。
              phoneLast8s.flatMap((tail) => [
                { phone: { endsWith: tail } },
                { phone: { endsWith: `${tail.slice(0, 4)}-${tail.slice(4)}` } },
              ])
            : []),
          ...(emailCandidates.length > 0
            ? // 保存時の大文字小文字 (スマホの自動大文字化など) の揺れを吸収する
              emailCandidates.map((e) => ({
                email: { equals: e, mode: "insensitive" as const },
              }))
            : []),
        ],
      },
      orderBy: { createdAt: "desc" },
      // 末尾 8 桁の一致は別人 (090-1234-5678 と 080-1234-5678 など) も拾うため、
      // 少し多めに取ってから下で番号全体が一致するものだけに絞る。
      take: 20,
      select: {
        id: true,
        name: true,
        phone: true,
        email: true,
        job: { select: { title: true } },
      },
    })
    .catch(() => [])

  const fullPhones = new Set(
    phoneCandidates.map(toNationalPhone).filter((p) => p.length >= 10)
  )
  const emailsLower = new Set(emailCandidates.map((e) => e.toLowerCase()))
  const lead = candidates.find(
    (c) =>
      fullPhones.has(toNationalPhone(c.phone)) ||
      emailsLower.has(c.email.toLowerCase())
  )
  if (!lead) return null

  // この LINE アカウントが配信停止を希望済みか。停止の記録はフォロワー用の行にしか
  // 無いことがあり、下でその行を消すと記録ごと失われて、紐付けた応募の行
  // (配信停止なし) を通じて次の一斉配信が届いてしまっていた。紐付け先へ引き継ぐ。
  // 確認できないときは紐付けない (停止の記録を消すより、次の機会に回す)。
  let priorOptOut: { optedOutAt: Date | null; optedOutSource: string | null } | null
  try {
    priorOptOut = await prisma.lineLead.findFirst({
      where: { lineUserId: userId, optedOut: true },
      select: { optedOutAt: true, optedOutSource: true },
    })
  } catch {
    return null
  }

  try {
    await prisma.lineLead.update({
      where: { id: lead.id },
      data: {
        lineUserId: userId,
        lineDisplayName: displayName,
        status: "line_added",
        ...(priorOptOut
          ? {
              optedOut: true,
              optedOutAt: priorOptOut.optedOutAt ?? new Date(),
              optedOutSource: priorOptOut.optedOutSource ?? "webhook",
            }
          : {}),
      },
    })
  } catch {
    return null
  }
  // 同一 userId のフォロワー専用レコードがあれば削除（応募 lead に bind できたので
  // フォロワー record と二重になり、ブロードキャストで重複送信されるのを防ぐ）。
  await prisma.lineLead
    .deleteMany({
      where: { lineUserId: userId, status: "follower", id: { not: lead.id } },
    })
    .catch(() => {})
  return { leadName: lead.name, jobTitle: lead.job?.title ?? null }
}

/**
 * 友だち追加(follow)時に lineUserId を確実に捕捉する。
 *
 * 1. 既にこの lineUserId を持つ lead があれば displayName 更新のみ（冪等・重複作成回避）。
 * 2. 直近 14 日の未 bind lead と「氏名の完全一致かつ候補がちょうど 1 件」のときだけ緩く bind。
 *    ※ 確実な経路は message 内の電話/メールによる tryAutoBind。氏名一致は同名による誤 bind を
 *      避けるため候補 1 件に限定する保守的なヒューリスティック。
 * 3. いずれにも該当しなければ「フォロワー」レコードを作成して配信対象化する。
 *    ブロードキャスト(/api/admin/segments/broadcast)は lineUserId + name のみで送れるため、
 *    電話/メール未提供でも配信できる。
 */
async function captureFollowerOnFollow(
  userId: string,
  displayName: string | null
): Promise<void> {
  // 1. 既存 bind 済みなら displayName を更新するだけ
  const existing = await prisma.lineLead
    .findFirst({ where: { lineUserId: userId }, select: { id: true } })
    .catch(() => null)
  if (existing) {
    await prisma.lineLead
      .update({
        where: { id: existing.id },
        data: { lineDisplayName: displayName ?? undefined },
      })
      .catch(() => {})
    return
  }

  const trimmed = displayName?.trim()

  // 2. 氏名一致での緩い bind（候補がちょうど 1 件のときのみ）
  if (trimmed) {
    const since = new Date(Date.now() - AUTO_BIND_WINDOW_DAYS * 24 * 60 * 60 * 1000)
    const matches = await prisma.lineLead
      .findMany({
        where: { lineUserId: null, createdAt: { gte: since }, name: trimmed },
        select: { id: true },
        take: 2,
      })
      .catch(() => [] as { id: string }[])
    if (matches.length === 1) {
      await prisma.lineLead
        .update({
          where: { id: matches[0].id },
          data: {
            lineUserId: userId,
            lineDisplayName: displayName,
            status: "line_added",
          },
        })
        .catch(() => {})
      return
    }
  }

  // 3. フォロワーレコードを作成（電話/メール未提供でも配信対象に）
  await prisma.lineLead
    .create({
      data: {
        name: trimmed && trimmed.length > 0 ? trimmed.slice(0, 100) : "LINE 友だち",
        phone: "",
        email: "",
        lineUserId: userId,
        lineDisplayName: displayName,
        status: "follower",
      },
    })
    .catch((e) =>
      console.warn(
        `[line.webhook] follower create failed: ${e instanceof Error ? e.message : e}`
      )
    )
}

/** 応募フォームの定型文 (src/lib/line.ts の buildLineMessage) かどうか。 */
function isApplyMessage(input: string): boolean {
  return input.includes("【応募希望】") || /求人ID[:：]/.test(input)
}

function autoReplyText(input: string): string | null {
  const normalized = input.replace(/\s+/g, "").toLowerCase()
  if (/求人|もとめる|求める|探/.test(normalized)) {
    return `最新の建設業求人はこちらからご覧いただけます👷‍♂️\n${SITE_URL}/jobs\n\n気になる求人が見つかりましたら、URL を貼り付けてお送りください。`
  }
  if (/料金|費用|プラン/.test(normalized)) {
    return [
      "💴 ご利用料金（求職者の方）",
      "完全無料です。",
      "",
      "💴 ご利用料金（企業様）",
      "・掲載料: 無料キャンペーン中",
      "・成果報酬: 採用者の理論年収の 35% / 名",
      "",
      `詳しくは: ${SITE_URL}/for-employers`,
    ].join("\n")
  }
  if (/会社|運営|company/.test(normalized)) {
    return [
      "運営会社: 株式会社LET",
      "所在地: 大阪府大阪市中央区南久宝寺町 4-4-12 IB CENTER ビル 8F",
      "TEL: 06-6786-8320",
      "",
      `詳しくは: ${SITE_URL}/about`,
    ].join("\n")
  }
  if (/ありがとう|thanks/.test(normalized)) {
    return "ご連絡ありがとうございます。担当者が改めてご返信いたします📝"
  }
  return null
}

export async function POST(request: NextRequest) {
  if (!isMessagingConfigured()) {
    console.warn("[line.webhook] LINE_CHANNEL_ACCESS_TOKEN / SECRET が未設定のため処理をスキップ")
    return new Response(null, { status: 200 })
  }

  const signature = request.headers.get("x-line-signature")
  const rawBody = await request.text()

  if (!verifyWebhookSignature(rawBody, signature)) {
    console.warn("[line.webhook] 署名検証失敗")
    return new Response("invalid signature", { status: 401 })
  }

  let payload: { events?: LineEvent[] }
  try {
    payload = JSON.parse(rawBody) as { events?: LineEvent[] }
  } catch {
    return new Response("invalid json", { status: 400 })
  }

  const events = payload.events ?? []
  await Promise.allSettled(events.map((ev) => handleEvent(ev)))

  return new Response(null, { status: 200 })
}

async function handleEvent(ev: LineEvent): Promise<void> {
  try {
    if (ev.type === "follow") {
      const userId = ev.source?.userId
      const profile = userId ? await getUserProfile(userId).catch(() => null) : null

      // 友だち追加時点で lineUserId を確実に捕捉（配信対象化）
      if (userId) {
        await captureFollowerOnFollow(userId, profile?.displayName ?? null)
      }

      if (ev.replyToken) {
        // あいさつ → 続けて適職診断への誘導カードを送る
        await replyMessage(ev.replyToken, [
          { type: "text", text: GREETING_TEXT },
          SHINDAN_FLEX,
        ])
      }
      return
    }

    if (ev.type === "unfollow") {
      const userId = ev.source?.userId
      if (userId) {
        // フォロワー専用レコードは削除。応募 lead は lineUserId を外して温存
        // （営業パイプライン上の情報を消さないため）。再追加時の混乱も回避。
        // 配信停止 (optedOut) の行は lineUserId を残す。外すと配信停止の記録が
        // どの LINE アカウントにも紐付かなくなり、ブロック解除 (再 follow) 時に
        // 新しいフォロワー行が作られて、停止を求めた人へ再び配信されていた。
        await prisma.lineLead
          .deleteMany({
            where: { lineUserId: userId, status: "follower", optedOut: false },
          })
          .catch(() => {})
        await prisma.lineLead
          .updateMany({
            where: { lineUserId: userId, optedOut: false },
            data: { lineUserId: null },
          })
          .catch(() => {})
      }
      return
    }

    if (ev.type === "message" && ev.message?.type === "text" && ev.replyToken) {
      const text = ev.message.text ?? ""
      const userId = ev.source?.userId

      // オプトアウト要求の検出
      if (isOptOutRequest(text) && userId) {
        const updated = await prisma.lineLead
          .updateMany({
            where: { lineUserId: userId, optedOut: false },
            data: {
              optedOut: true,
              optedOutAt: new Date(),
              optedOutSource: "webhook",
            },
          })
          .catch(() => null)
        if (!updated) {
          // 記録できていないのに「受け付けました」と返すと、配信が止まらないまま
          // 利用者は停止済みだと思い込む。もう一度送ってもらう
          await replyMessage(ev.replyToken, [
            {
              type: "text",
              text: "ただいま配信停止を受け付けられませんでした。お手数ですが、少し時間をおいてもう一度「停止」とお送りください。",
            },
          ])
          return
        }
        if (updated.count === 0) {
          // 友だち追加時の記録が無い利用者 (記録の導入前に追加した / 作成に失敗した)。
          // 何も残さないと、あとで LINE ログインや応募で行が作られたときに
          // 配信対象に戻ってしまう。停止済みの行を作って意思を残す
          const existing = await prisma.lineLead
            .findFirst({ where: { lineUserId: userId }, select: { id: true } })
            .catch(() => null)
          if (!existing) {
            await prisma.lineLead
              .create({
                data: {
                  name: "LINE 友だち",
                  phone: "",
                  email: "",
                  lineUserId: userId,
                  status: "follower",
                  optedOut: true,
                  optedOutAt: new Date(),
                  optedOutSource: "webhook",
                },
              })
              .catch((e) =>
                console.warn(
                  `[line.webhook] opt-out row create failed: ${e instanceof Error ? e.message : e}`
                )
              )
          }
        }
        const ack =
          updated.count > 0
            ? "配信停止を承りました。今後の一括配信は届きません。\n再開希望時は「再開」とお送りください。"
            : "配信停止のリクエストを受け付けました。"
        await replyMessage(ev.replyToken, [{ type: "text", text: ack }])
        return
      }

      // オプトイン（再開）要求
      if (isOptInRequest(text) && userId) {
        await prisma.lineLead
          .updateMany({
            where: { lineUserId: userId, optedOut: true },
            data: { optedOut: false, optedOutAt: null, optedOutSource: null },
          })
          .catch(() => {})
        await replyMessage(ev.replyToken, [
          { type: "text", text: "配信を再開しました。今後新着求人をお送りします。" },
        ])
        return
      }

      // プロフィール取得（自動 bind と AI 応答で共用）
      const profile = userId ? await getUserProfile(userId).catch(() => null) : null

      // 自動 bind トライ（電話番号 / メールが含まれる場合）
      if (userId) {
        const bound = await tryAutoBind(userId, profile?.displayName ?? null, text)
        if (bound) {
          // 電話番号下 8 桁 / メール一致だけで bind しており本人確認はしていないため、
          // 応募者名・求人名を返信に含めると第三者への PII 漏えいになる。
          // 紐付け成功の事実だけを伝える。
          const msg = [
            "応募内容と紐付けました🎉",
            "",
            "担当者より 1 営業日以内にこの LINE トークでご連絡いたします。",
          ].join("\n")
          await replyMessage(ev.replyToken, [{ type: "text", text: msg }])
          return
        }
      }

      // 応募フォームから送られる定型文 (buildLineMessage) への受付返信。
      // 定型文には必ず「求人」が含まれるため、以前は下の FAQ に一致して
      // 「最新の求人はこちら」と返しており、応募した人に受付の返事が届かなかった。
      if (isApplyMessage(text)) {
        const msg = [
          "応募のご希望を受け付けました。ありがとうございます。",
          "",
          "担当者より 1 営業日以内にこの LINE トークでご連絡いたします。",
          "お名前・ご連絡先がまだの場合は、このトークにお送りください。",
        ].join("\n")
        await replyMessage(ev.replyToken, [{ type: "text", text: msg }])
        return
      }

      // FAQ パターン応答（キーワード）
      const faqReply = autoReplyText(text)
      if (faqReply) {
        await replyMessage(ev.replyToken, [{ type: "text", text: faqReply }])
        return
      }

      // AI フォールバック（ANTHROPIC_API_KEY 設定時のみ）。
      // 定型応答と違って 1 回ごとに AI API の料金がかかる。以前は回数の上限が無く、
      // 友だち追加した人が定型応答に当たらない文面を送り続けるだけで、いくらでも
      // 呼び出せた。送信者が分からないイベントでは呼ばず、送信者ごとに回数を絞る。
      if (isAiReplyConfigured() && userId && checkLineAiReplyLimit(userId).allowed) {
        const aiReply = await generateAiReply(text, profile?.displayName ?? null)
        if (aiReply) {
          await replyMessage(ev.replyToken, [{ type: "text", text: aiReply }])
          return
        }
      }

      // どれにも該当しない場合は無音（運営が個別対応）
      return
    }
  } catch (e) {
    console.error(`[line.webhook] handleEvent failed: ${e instanceof Error ? e.message : e}`)
  }
}
