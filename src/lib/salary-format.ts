/**
 * 円 → 「万」表記の数値部分 (例: 185000 → "18.5", 250000 → "25")。
 *
 * 以前は `(n / 10000).toFixed(0)` で四捨五入しており、月給 185,000 円が
 * 「19万円」、255,000 円が「26万円」と実際より高く表示されていた
 * (職業安定法の的確表示義務に反する)。0.1 万円単位で切り捨て、
 * 末尾の ".0" は落とす。
 */
export function formatManYen(n: number): string {
  const tenths = Math.floor(n / 1000)
  return tenths % 10 === 0 ? String(tenths / 10) : (tenths / 10).toFixed(1)
}
