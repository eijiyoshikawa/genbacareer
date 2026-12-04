/**
 * TOTP (RFC 6238) ヘルパー。otplib v13 の functional API をラップして
 * 設定一貫性・サービス名・recovery code 生成を集約する。
 */

import {
  generateSecret,
  generateSync,
  verifySync,
  generateURI,
} from "otplib"
import { randomBytes } from "node:crypto"
import bcrypt from "bcryptjs"

const SERVICE_NAME = "ゲンバキャリア"

// 30 秒ステップ、6 桁。クロックドリフトに ±1 ステップ猶予。
const COMMON = {
  digits: 6 as const,
  period: 30,
  epochTolerance: 30 as const,
}

export function generateTotpSecret(): string {
  return generateSecret({ length: 20 })
}

export function buildOtpAuthUrl(email: string, secret: string): string {
  return generateURI({
    issuer: SERVICE_NAME,
    label: email,
    secret,
    digits: COMMON.digits,
    period: COMMON.period,
  })
}

/**
 * 6 桁コードを検証し、一致した時間枠の番号 (RFC 6238 の time step) を返す。
 * 不一致・形式不正・使用済みの枠なら null。
 *
 * 真偽値だけを返す版は置いていない。6 桁コードは有効な間 (前後 1 枠の猶予込みで
 * 最大 90 秒ほど) 何度でも検証を通るため、呼び出し側が「直近で受理した枠」を
 * 保存して次回ここへ渡さないと、盗み見たコードをそのまま使い回せてしまう。
 *
 * @param afterTimeStep 直近で受理した時間枠。これ以下の枠のコードは、
 *   6 桁が正しくても拒否する。未使用 (初回) なら null / 省略。
 */
export function verifyTotpStep(
  token: string,
  secret: string,
  afterTimeStep?: number | null
): number | null {
  if (!/^\d{6}$/.test(token)) return null
  try {
    const result = verifySync({
      token,
      secret,
      digits: COMMON.digits,
      period: COMMON.period,
      epochTolerance: COMMON.epochTolerance,
      ...(afterTimeStep != null ? { afterTimeStep } : {}),
    })
    if (!result.valid) return null
    // otplib の戻り値の型は TOTP / HOTP 共通で、timeStep は TOTP のときだけ入る。
    const timeStep = (result as { timeStep?: unknown }).timeStep
    return typeof timeStep === "number" ? timeStep : null
  } catch {
    return null
  }
}

// デバッグ用に現在のコードを生成
export function currentCode(secret: string): string {
  return generateSync({
    secret,
    digits: COMMON.digits,
    period: COMMON.period,
  })
}

/**
 * 1 回限りリカバリコード 8 件を生成。
 * @returns plain（ユーザーに 1 度だけ見せる） + hashed（DB 保存用）
 */
export async function generateRecoveryCodes(): Promise<{
  plain: string[]
  hashed: string[]
}> {
  const plain = Array.from({ length: 8 }, () => formatCode(randomBytes(5)))
  const hashed = await Promise.all(plain.map((c) => bcrypt.hash(c, 10)))
  return { plain, hashed }
}

function formatCode(buf: Buffer): string {
  const hex = buf.toString("hex").toUpperCase()
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 10)}`
}

/**
 * リカバリコードを照合し、消費。一致するものがあれば残り 7 件を返す。
 */
export async function consumeRecoveryCode(
  input: string,
  hashedCodes: string[]
): Promise<{ remaining: string[] } | null> {
  const normalized = input.trim().toUpperCase()
  for (let i = 0; i < hashedCodes.length; i++) {
    if (await bcrypt.compare(normalized, hashedCodes[i])) {
      const remaining = hashedCodes.filter((_, j) => j !== i)
      return { remaining }
    }
  }
  return null
}
