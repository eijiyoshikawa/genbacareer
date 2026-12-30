import { unstable_cache } from "next/cache"

/** 取得に失敗した内容で作ったページを保持する秒数。 */
export const ISR_RETRY_SECONDS = 60

/**
 * ISR ページの描画中に DB 取得が失敗し、空の内容で代用したときに呼ぶ。
 * そのページのキャッシュ期間を ISR_RETRY_SECONDS に縮め、すぐ作り直させる。
 *
 * 縮めないと、数分の接続枯渇中に再生成が重なっただけで、空のホーム
 * (revalidate 24 時間) や資格別ページ (6 時間) が復旧後も出続ける。
 * 例外を投げて前回の内容を残す手もあるが、revalidatePath で前回分が破棄された直後や
 * ビルド中はページ自体が落ちるため、こちらを使う。
 *
 * ページの revalidate は描画中に読んだ unstable_cache の最短の値に合わせて縮む
 * (Next.js の仕様)。それを利用して、短い期限の空のキャッシュを読む。
 */
export async function shortenIsrAfterFailure(): Promise<void> {
  try {
    await unstable_cache(async () => true, ["isr-retry-soon"], {
      revalidate: ISR_RETRY_SECONDS,
    })()
  } catch {
    // リクエスト外 (vitest / スクリプト)。縮める対象が無い
  }
}

/**
 * ISR ページ用の `.catch()` ハンドラ。失敗を記録し、キャッシュ期間を縮めたうえで
 * 代わりの値を返す。
 */
export function isrFallback<T>(label: string, fallback: T) {
  return async (error: unknown): Promise<T> => {
    console.error(
      `[isr] ${label} failed:`,
      error instanceof Error ? error.message : error
    )
    await shortenIsrAfterFailure()
    return fallback
  }
}
