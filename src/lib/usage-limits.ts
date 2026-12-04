/**
 * 用途ごとの回数制限 (上限値をここに集める)。
 *
 * いずれも src/lib/rate-limit.ts の簡易カウンタを使う。サーバーのインスタンスごとに
 * 数えるため厳密な上限ではないが、1 人 (1 社) が連続で叩き続けることへの歯止めになる。
 */

import { checkRateLimit, type RateLimitResult } from "@/lib/rate-limit"

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS

/**
 * 求人投稿の AI 提案 (タイトル案 / 仕事内容の下書き)。
 * 1 回ごとに外部の AI API の料金がかかるため、企業ごとに 10 分 30 回まで。
 * 通常の利用 (1 求人につき数回) では届かない。
 */
export function checkAiSuggestLimit(companyId: string): RateLimitResult {
  return checkRateLimit({
    key: `company-jobs-suggest:${companyId}`,
    limit: 30,
    windowMs: 10 * MINUTE_MS,
  })
}

/**
 * LINE の AI 自動応答。友だち追加した人なら誰でも、定型応答に当たらない文面を
 * 送るたびに AI API が呼ばれる。LINE ユーザーごとに 1 時間 20 回まで。
 * 超えた分は応答しない (運営の個別対応に任せる)。
 */
export function checkLineAiReplyLimit(lineUserId: string): RateLimitResult {
  return checkRateLimit({
    key: `line-ai-reply:${lineUserId}`,
    limit: 20,
    windowMs: HOUR_MS,
  })
}

/**
 * LINE での応募の自動紐付け (電話番号 / メールアドレスの照合)。
 * 「紐付けました」の返信の有無から、その番号・アドレスで応募した人がいるかを
 * 探れるため、照合の試行そのものを LINE ユーザーごとに 1 時間 5 回までにする。
 */
export function checkLineAutoBindLimit(lineUserId: string): RateLimitResult {
  return checkRateLimit({
    key: `line-autobind:${lineUserId}`,
    limit: 5,
    windowMs: HOUR_MS,
  })
}

/**
 * 企業アカウントのパスワード変更。ログイン済みの画面を他人に使われたときに
 * 「現在のパスワード」を当てずっぽうで試せないよう、利用者ごとに 15 分 10 回まで。
 */
export function checkCompanyPasswordChangeLimit(companyUserId: string): RateLimitResult {
  return checkRateLimit({
    key: `company-change-password:${companyUserId}`,
    limit: 10,
    windowMs: 15 * MINUTE_MS,
  })
}

/**
 * 企業による求職者一覧 (スカウト候補) の閲覧。公開プロフィールの機械的な
 * 一括取得への歯止めとして、企業ごとに 1 時間 200 回 (= 4,000 人分) まで。
 */
export function checkCandidateBrowseLimit(companyId: string): RateLimitResult {
  return checkRateLimit({
    key: `candidates-browse:${companyId}`,
    limit: 200,
    windowMs: HOUR_MS,
  })
}
