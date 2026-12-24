/**
 * サイトの基準 URL (NEXT_PUBLIC_BASE_URL) を www ありに揃える。
 *
 * 本番は genbacareer.jp → www.genbacareer.jp へ転送している。環境変数が www なしだと、
 * canonical・sitemap・robots・フィード・通知の URL がすべて「転送される URL」になり、
 * 検索エンジンに正規の URL が伝わらない。next.config.ts で、ビルドに埋め込まれる前に直す。
 */
export function canonicalBaseUrl(raw: string | undefined): string | undefined {
  if (!raw) return raw
  const trimmed = raw.trim().replace(/\/+$/, "")
  return /^https?:\/\/(www\.)?genbacareer\.jp$/i.test(trimmed)
    ? "https://www.genbacareer.jp"
    : trimmed
}
