/**
 * LET 経営ハブ (hub.let-inc.net) からの管理者ログイン引き継ぎ。
 *
 * ゲンバキャリアは独自ドメインのため、ハブの共通 Cookie (let_hub, Domain=.let-inc.net)
 * が届かない。そこでハブが「60 秒だけ有効・1 回だけ使える署名つきチケット」を発行し、
 * ブラウザの POST で /api/admin/hub-login に渡す。ここではその検証だけを行う
 * (副作用なし。使用済みの記録は hub-sso-claim.ts)。
 *
 * チケットの形式はハブ側 (eijiyoshikawa/agents の hub/lib/genba-sso.ts) と揃える:
 *   base64url(JSON) + "." + base64url(HMAC-SHA256(secret, base64url(JSON)))
 * 秘密は専用の GENBACAREER_SSO_SECRET。ハブの HUB_SESSION_SECRET は受け取らない
 * (公開サービス側から社内ダッシュボードの共通 Cookie を偽造できないようにするため)。
 */

import { createHmac, timingSafeEqual } from "node:crypto"

export const HUB_TICKET_AUDIENCE = "genbacareer-admin"
/** ハブが発行する有効期間 (60 秒) より長いチケットは受け付けない */
const MAX_TICKET_LIFETIME_SEC = 120
/** ハブとこのサーバーの時計のずれとして許す幅 */
const CLOCK_SKEW_SEC = 30
/** 短すぎる秘密は総当たりされうるので、設定されていても無効として扱う */
const MIN_SECRET_LENGTH = 32
const MAX_TICKET_LENGTH = 4096
const DEFAULT_HUB_ORIGIN = "https://hub.let-inc.net"
const JTI_RE = /^[A-Za-z0-9_-]{16,64}$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export type HubTicket = {
  email: string
  name: string
  /** ハブ上の役割 (exec / manager / staff)。記録用で、権限の判定には使わない */
  role: string
  /** 1 回しか使えないようにするための通し番号 */
  jti: string
  iat: number
  exp: number
}

export type HubTicketError =
  | "disabled"
  | "malformed"
  | "bad_signature"
  | "wrong_audience"
  | "expired"
  | "invalid_claims"

export type HubTicketResult =
  | { ok: true; ticket: HubTicket }
  | { ok: false; error: HubTicketError }

/** 連携用の秘密。未設定・短すぎる場合は null (= ハブからのログインは無効) */
export function getHubSsoSecret(
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const secret = (env.GENBACAREER_SSO_SECRET ?? "").trim()
  return secret.length >= MIN_SECRET_LENGTH ? secret : null
}

export function isHubSsoEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return getHubSsoSecret(env) !== null
}

/** チケットを送ってよいハブの origin (既定は本番のハブ) */
export function getHubOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.HUB_SSO_ORIGIN ?? "").trim()
  if (!raw) return DEFAULT_HUB_ORIGIN
  try {
    const url = new URL(raw)
    const isLocal =
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1")
    if (url.protocol === "https:" || isLocal) return url.origin
  } catch {
    // 下で既定に戻す
  }
  return DEFAULT_HUB_ORIGIN
}

/** ハブ側の入口 (ハブに未ログインならハブのログイン画面を経由して戻ってくる) */
export function getHubLoginUrl(env: NodeJS.ProcessEnv = process.env): string {
  return `${getHubOrigin(env)}/sso/genbacareer`
}

/** POST の送信元がハブかどうか。ブラウザは別サイトへの POST に必ず Origin を付ける */
export function isFromHub(
  originHeader: string | null,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return !!originHeader && originHeader === getHubOrigin(env)
}

function hasValidSignature(payload: string, sig: string, secret: string): boolean {
  const expected = createHmac("sha256", secret).update(payload).digest()
  let given: Buffer
  try {
    given = Buffer.from(sig, "base64url")
  } catch {
    return false
  }
  return given.length === expected.length && timingSafeEqual(given, expected)
}

function parsePayload(payload: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8")
    )
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function isWithinLifetime(iat: number, exp: number, nowSec: number): boolean {
  if (exp <= nowSec) return false
  if (iat > nowSec + CLOCK_SKEW_SEC) return false
  return exp > iat && exp - iat <= MAX_TICKET_LIFETIME_SEC
}

function toTicket(claims: Record<string, unknown>): HubTicket | null {
  const { email, name, role, jti, iat, exp } = claims
  if (typeof email !== "string" || email.length > 255 || !EMAIL_RE.test(email)) {
    return null
  }
  if (typeof jti !== "string" || !JTI_RE.test(jti)) return null
  if (typeof role !== "string" || role.length > 32) return null
  if (!Number.isInteger(iat) || !Number.isInteger(exp)) return null
  const displayName =
    typeof name === "string" && name.trim() ? name.trim().slice(0, 100) : email
  return {
    email: email.toLowerCase(),
    name: displayName,
    role,
    jti,
    iat: iat as number,
    exp: exp as number,
  }
}

/**
 * チケットの署名・宛先・期限・中身を確かめる。
 * 「使用済みかどうか」はここでは見ない (DB が要るため claimHubTicket で確かめる)。
 */
export function verifyHubTicket(
  token: unknown,
  secret: string | null = getHubSsoSecret(),
  nowSec: number = Math.floor(Date.now() / 1000)
): HubTicketResult {
  if (!secret) return { ok: false, error: "disabled" }
  if (typeof token !== "string" || !token || token.length > MAX_TICKET_LENGTH) {
    return { ok: false, error: "malformed" }
  }
  const parts = token.split(".")
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, error: "malformed" }
  }
  const [payload, sig] = parts
  if (!hasValidSignature(payload, sig, secret)) {
    return { ok: false, error: "bad_signature" }
  }
  const claims = parsePayload(payload)
  if (!claims || claims.v !== 1) return { ok: false, error: "malformed" }
  if (claims.aud !== HUB_TICKET_AUDIENCE) {
    return { ok: false, error: "wrong_audience" }
  }
  const ticket = toTicket(claims)
  if (!ticket) return { ok: false, error: "invalid_claims" }
  if (!isWithinLifetime(ticket.iat, ticket.exp, nowSec)) {
    return { ok: false, error: "expired" }
  }
  return { ok: true, ticket }
}

/**
 * ハブ経由の管理者セッションの長さ。
 * ハブでメンバーを無効にしたり「ログインできるサイト」から外したりしても、発行済みの
 * セッションをハブ側から取り消す手段は無い。通常のログイン (30 日) より短く切り、
 * 半日ごとにハブの現在の権限で入り直させる。
 */
export const HUB_ADMIN_SESSION_MS = 12 * 60 * 60 * 1000

/** jwt に入れた期限 (hubExp) を過ぎていれば true。ハブ経由でないセッションは常に false */
export function isHubSessionExpired(
  hubExp: unknown,
  nowMs: number = Date.now()
): boolean {
  return typeof hubExp === "number" && nowMs > hubExp
}
