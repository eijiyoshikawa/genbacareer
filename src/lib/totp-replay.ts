/**
 * 企業ログインの 6 桁コード (TOTP) を「1 つの時間枠につき 1 回だけ」通す。
 *
 * 6 桁コードは有効な間 (前後 1 枠の猶予込みで最大 90 秒ほど) 何度検証しても
 * 通る。以前は検証するだけだったので、のぞき見・通信の記録・ログなどから
 * コードを得た第三者が、本人のログイン直後に同じコードでログインできた。
 * 受理した時間枠を CompanyUser.totpLastUsedStep に記録し、同じ枠・古い枠の
 * コードを拒否する。
 */

import { prisma } from "@/lib/db"
import { verifyTotpStep } from "@/lib/totp"

/**
 * コードが正しく、かつその時間枠がまだ使われていなければ true。
 * true を返した時点で、その枠は使用済みとして記録されている。
 */
export async function verifyAndClaimTotp(
  companyUserId: string,
  code: string,
  secret: string
): Promise<boolean> {
  const row = await prisma.companyUser.findUnique({
    where: { id: companyUserId },
    select: { totpLastUsedStep: true },
  })
  const step = verifyTotpStep(code, secret, row?.totpLastUsedStep)
  if (step === null) return false
  return claimTotpStep(companyUserId, step)
}

/**
 * 時間枠を使用済みとして記録する。記録できた 1 件だけが true を受け取る。
 *
 * 「読んでから書く」だと、同じコードの同時ログインが両方とも古い値を読んで
 * 両方通ってしまう。条件付き更新 (記録済みの枠より新しいときだけ書く) にして、
 * 先に書けた 1 件だけを通す。
 */
export async function claimTotpStep(
  companyUserId: string,
  step: number
): Promise<boolean> {
  const claimed = await prisma.companyUser.updateMany({
    where: {
      id: companyUserId,
      OR: [{ totpLastUsedStep: null }, { totpLastUsedStep: { lt: step } }],
    },
    data: { totpLastUsedStep: step },
  })
  return claimed.count === 1
}
