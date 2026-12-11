/**
 * 給与の「万」表記。0.1 万円単位で切り捨てる (例: 255,000 → "25.5"、200,000 → "20")。
 *
 * 以前は各画面で (n / 10000).toFixed(0) と四捨五入していたため、月給 25.5 万円の求人が
 * 「26万円」と実際より高く表示されていた (求人の労働条件は正確に示す必要がある)。
 */
export function formatManYen(yen: number): string {
  const tenths = Math.floor(yen / 1000)
  return tenths % 10 === 0 ? String(tenths / 10) : (tenths / 10).toFixed(1)
}
