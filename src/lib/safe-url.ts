/**
 * 利用者が入力した外部 URL を、公開ページに埋め込んでよいか確かめる。
 *
 * - https のみ (http / javascript: / data: / file: などは不可)
 * - new URL() で解釈できること
 * - 自分自身や社内ネットワークを指すホストでないこと
 *   (localhost、プライベート IP、リンクローカル、IPv6 の同等範囲)
 * - 500 文字以内 (保存先の列の上限)
 *
 * 日程調整 URL・企業ロゴ・職場写真・求人画像で共通に使う。
 */
export function isSafeHttpsUrl(value: string): boolean {
  if (value.length === 0 || value.length > 500) return false
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return false
  }
  if (parsed.protocol !== "https:") return false
  // URL は IPv6 を "[::1]" のように角括弧つきで返す
  // 末尾のドット ("localhost.") は同じホストを指すので外してから判定する
  const host = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "")
  return !isLocalOrPrivateHost(host)
}

function isLocalOrPrivateHost(host: string): boolean {
  if (host === "localhost" || host.endsWith(".localhost")) return true
  // IPv4
  if (/^127\./.test(host) || /^0\./.test(host)) return true
  // キャリアグレード NAT (100.64.0.0/10)
  if (/^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./.test(host)) return true
  if (/^10\./.test(host)) return true
  if (/^172\.(1[6-9]|2[0-9]|3[01])\./.test(host)) return true
  if (/^192\.168\./.test(host)) return true
  if (/^169\.254\./.test(host)) return true
  // IPv6 (ループバック / ユニークローカル fc00::/7 / リンクローカル fe80::/10)
  if (host.includes(":")) {
    if (host === "::1" || host === "::") return true
    // IPv4 射影・互換・NAT64 アドレス (::ffff:7f00:1 = 127.0.0.1 など) は
    // 中の IPv4 を確かめられないため一律に拒否する
    if (/^::ffff:/.test(host) || /^64:ff9b:/.test(host)) return true
    if (/^::[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(host)) return true
    if (/^f[cd][0-9a-f]{2}:/.test(host)) return true
    if (/^fe[89ab][0-9a-f]:/.test(host)) return true
  }
  return false
}
