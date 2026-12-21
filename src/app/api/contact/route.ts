/**
 * お問い合わせフォーム送信エンドポイント
 *
 * POST /api/contact
 * Body: { name, email, subject, message }
 *
 * info@let-inc.net 宛にメール転送する。
 * 認証不要（誰でも送信可能）のため、レート制限を厳しめにかける。
 */
import { type NextRequest } from "next/server"
import { z } from "zod"
import { sendEmail } from "@/lib/email"
import { checkRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit"

const CONTACT_TO = "info@let-inc.net"

const schema = z.object({
  name: z.string().min(1, "お名前を入力してください").max(100),
  email: z.string().email("有効なメールアドレスを入力してください"),
  subject: z.string().min(1, "件名を入力してください").max(200),
  message: z.string().min(1, "お問い合わせ内容を入力してください").max(5000),
  // Honeypot — bot のみが埋める想定。値があれば件名に印を付けて転送する
  website: z.string().max(200).optional(),
})

export async function POST(request: NextRequest) {
  // レート制限: 同一 IP から 15 分間に 3 回まで（スパム対策）
  const rl = checkRateLimit({
    key: `contact:${getClientIp(request)}`,
    limit: 3,
    windowMs: 15 * 60 * 1000,
  })
  if (!rl.allowed) return rateLimitResponse(rl)

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json(
      { error: "リクエストの形式が正しくありません" },
      { status: 400 }
    )
  }

  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    const firstError =
      parsed.error.issues[0]?.message ?? "入力内容に誤りがあります"
    return Response.json({ error: firstError }, { status: 400 })
  }

  // Honeypot 反応: 破棄はせず、件名に印を付けて届ける。以前は「送信しました」と
  // 返して捨てていたため、自動入力で欄が埋まった本物の問い合わせが、送信者にも
  // 運営にも気づかれないまま失われていた (送信量は上のレート制限で抑える)。
  const suspicious = !!parsed.data.website
  if (suspicious) {
    console.info("[contact] honeypot triggered; forwarding as suspected spam")
  }

  const { name, email, subject, message } = parsed.data

  // テキスト本文をエスケープして HTML メールに埋め込む
  const escapedMessage = escapeHtml(message)
  const escapedName = escapeHtml(name)
  const escapedEmail = escapeHtml(email)
  const escapedSubject = escapeHtml(subject)

  try {
    const result = await sendEmail({
      to: CONTACT_TO,
      // 返信が送信元 (システムの送信アドレス) へ向かい、問い合わせ者に届かなかった。
      // 返信ボタンで問い合わせ者へ返せるようにする。件名の改行はヘッダーに入れない。
      replyTo: email,
      subject: `${suspicious ? "[迷惑メールの疑い] " : ""}[ゲンバキャリア お問い合わせ] ${subject.replace(/[\r\n]+/g, " ")}`,
      html: `
        <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
          <h2>お問い合わせを受信しました</h2>
          <table style="border-collapse: collapse; width: 100%; margin-top: 16px;">
            <tr>
              <td style="padding: 8px; border: 1px solid #e5e7eb; background: #f9fafb; width: 120px;">お名前</td>
              <td style="padding: 8px; border: 1px solid #e5e7eb;">${escapedName}</td>
            </tr>
            <tr>
              <td style="padding: 8px; border: 1px solid #e5e7eb; background: #f9fafb;">メール</td>
              <td style="padding: 8px; border: 1px solid #e5e7eb;">${escapedEmail}</td>
            </tr>
            <tr>
              <td style="padding: 8px; border: 1px solid #e5e7eb; background: #f9fafb;">件名</td>
              <td style="padding: 8px; border: 1px solid #e5e7eb;">${escapedSubject}</td>
            </tr>
          </table>
          <h3 style="margin-top: 24px;">お問い合わせ内容</h3>
          <div style="white-space: pre-wrap; padding: 16px; border: 1px solid #e5e7eb; background: #f9fafb;">${escapedMessage}</div>
          <p style="color: #6b7280; font-size: 12px; margin-top: 24px;">
            このメールはゲンバキャリアのお問い合わせフォームから自動送信されています。
            返信は <strong>${escapedEmail}</strong> 宛にお願いします。
          </p>
        </div>
      `,
    })
    // sendEmail は SMTP 未設定などで送れなかったとき、例外ではなく success:false を返す。
    // これを見ないと、届いていない問い合わせに「受け付けました」と答えてしまう。
    if (!result.success) {
      throw new Error("mail not sent (SMTP unavailable)")
    }
  } catch (error) {
    console.error("[contact] Failed to send email:", error)
    return Response.json(
      {
        error:
          "送信に失敗しました。しばらく時間を置いてから再度お試しください。",
      },
      { status: 500 }
    )
  }

  return Response.json({
    success: true,
    message: "お問い合わせを受け付けました。担当者よりご連絡いたします。",
  })
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}
