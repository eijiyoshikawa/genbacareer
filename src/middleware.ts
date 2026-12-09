import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import {
  extractClientIp,
  isAdminAccessAllowed,
  parseAllowlist,
} from "@/lib/admin-ip-allowlist"

const SESSION_COOKIE_NAME = "gc_sid"
const SESSION_MAX_AGE = 365 * 24 * 60 * 60

// ============================================================
// 同一 IP の過剰アクセス(スクレイパー/暴走bot)を 429 で抑制する軽量レート制限。
// Edge の isolate ごとにメモリ上でスライディングウィンドウを持つ。外部ストア
// (KV/Upstash) 不要。地理分散した攻撃は完全には防げないが、「単一IPの高速連打」
// を“ページ関数が走る前に”遮断でき、Function Invocations と DB 負荷を削減する。
//
// 誤爆防止:
//  - 閾値を十分緩く設定(20 req/s/IP)。通常ユーザーや Googlebot(自己制御された
//    巡回で毎秒1〜2程度)は到達しない。スクレイパーの毎秒数十〜数百のみ 429。
//  - セッション Cookie を持つリクエストは上限を 3 倍に緩める (対象外にはしない。
//    Cookie は名前があるだけで中身を検証できないため、適当な値を付けるだけで
//    制限を素通りでき、ゲスト扱いの重いクエリを無制限に叩けていた)。
//  - GET のみ対象(フォーム送信などの POST は巻き込まない)。
// ============================================================
const RL_WINDOW_MS = 10_000 // 10 秒窓
const RL_MAX_HITS = 200 // 1 IP あたり 10 秒で 200 (= 20 req/s) まで許容
const RL_MAX_HITS_WITH_SESSION = 600 // セッション Cookie 付き (管理画面の連続操作を巻き込まない)
const RL_MAX_ENTRIES = 20_000 // メモリ肥大ガード
const rlHits = new Map<string, number[]>()

/** 同一 IP が直近 RL_WINDOW_MS 内に RL_MAX_HITS 以上叩いていれば true。 */
function isRateLimited(ip: string, maxHits: number = RL_MAX_HITS): boolean {
  const now = Date.now()
  const windowStart = now - RL_WINDOW_MS
  const arr = rlHits.get(ip)
  if (!arr) {
    rlHits.set(ip, [now])
    // メモリ上限を超えたら、窓外になった IP を掃除
    if (rlHits.size > RL_MAX_ENTRIES) {
      for (const [k, v] of rlHits) {
        if (v.length === 0 || v[v.length - 1] < windowStart) rlHits.delete(k)
      }
    }
    return false
  }
  // 窓外のタイムスタンプを捨てる
  let i = 0
  while (i < arr.length && arr[i] < windowStart) i++
  if (i > 0) arr.splice(0, i)
  if (arr.length >= maxHits) return true
  arr.push(now)
  return false
}

/**
 * スクレイピング防止: 明らかにブラウザを偽装していない UA を 403 で弾く。
 *
 * 通常のブラウザは "Mozilla/" で始まるため、それ以外の主要なデータ収集ツール
 * (curl, wget, python-requests, axios, Go-http-client, java HttpURLConnection など)
 * は名前で判定して拒否する。
 *
 * Googlebot や Bingbot の正規 SE クローラはこのリストに含めない（公式 UA が
 * "Mozilla/5.0 (compatible; Googlebot/2.1; ...)" のように Mozilla プレフィクスを
 * 持つため通過する）。
 *
 * AI 学習系クローラ（GPTBot 等）は robots.txt で disallow + ここでも UA 名で拒否。
 */
const BLOCKED_UA_PATTERNS: ReadonlyArray<RegExp> = [
  // 開発者ツール / スクリプト系（典型的なスクレイピングツール）
  /\bcurl\//i,
  /\bwget\//i,
  /\bpython-requests\b/i,
  /\bpython-urllib\b/i,
  /\bGo-http-client\b/i,
  /\baxios\/(?!.*Mozilla)/i,
  /\bnode-fetch\b/i,
  /\bokhttp\b/i,
  /\bRESTSharp\b/i,
  /\bJava\/[\d.]+$/i,
  /\bRuby\b/i,
  /\bphp\/[\d.]+\b/i,
  /\bScrapy\b/i,
  /\bcolly\b/i,
  // ヘッドレス / 自動化ツール
  /\bHeadlessChrome\b/i,
  /\bPhantomJS\b/i,
  /\bSlimerJS\b/i,
  /\bElectron\b/i,
  // AI 学習・データ収集ボット（robots.txt と重複でも UA レベルでブロック）
  /\bGPTBot\b/i,
  /\bChatGPT-User\b/i,
  /\bClaudeBot\b/i,
  /\banthropic-ai\b/i,
  /\bPerplexityBot\b/i,
  /\bCCBot\b/i,
  /\bBytespider\b/i,
  /\bDataForSeoBot\b/i,
  /\bAhrefsBot\b/i,
  /\bSemrushBot\b/i,
  /\bMJ12bot\b/i,
  /\bDotBot\b/i,
  /\bPetalBot\b/i,
]

/** UA がブロック対象かどうか */
function isBlockedUA(ua: string | null): boolean {
  if (!ua) return true // UA なしも怪しいので拒否
  return BLOCKED_UA_PATTERNS.some((p) => p.test(ua))
}

/** UUID v4 を crypto から生成（Edge Runtime 互換） */
function generateSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  // フォールバック（Edge ランタイムでは到達しない想定）
  const bytes = new Uint8Array(16)
  for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

// 本番として公開する正規ホスト名。これ以外で本番デプロイへ到達した場合は
// SEO 統合のため 301 で集約する。プレビュー / ブランチデプロイはこの集合に
// 含めない（VERCEL_ENV !== "production" の場合は noindex のみ）。
const CANONICAL_HOSTS = new Set(["genbacareer.jp", "www.genbacareer.jp"])

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl
  const host = (request.headers.get("host") ?? "").toLowerCase()

  // ============================================================
  // 0a) Canonical host へのリダイレクト
  //     本番デプロイは genbacareer.jp / www.genbacareer.jp のみで配信したい。
  //     let-kyujin.vercel.app などへ到達したアクセスは 301 で本番ドメインへ。
  //     プレビュー (VERCEL_ENV=preview) は QA 用にアクセス可能にする代わり
  //     後段の withTrackingCookie で noindex ヘッダを必ず付ける。
  // ============================================================
  const isVercelHost = host.endsWith(".vercel.app")
  // /api/cron/* と /api/webhooks/* は Vercel Cron / 外部 Webhook が deployment URL
  // を直接叩く。canonical へ 301 すると Authorization ヘッダが落ちて認証失敗するため
  // ホスト書き換えからは除外する（後段の noindex は引き続き付与）。
  // /api/exec-summary は経営ダッシュボード (slack_let) がサーバーから共有鍵ヘッダー付きで叩く集計口。
  const isExecSummary = pathname === "/api/exec-summary"
  const isInfraEndpoint =
    pathname.startsWith("/api/cron") ||
    pathname.startsWith("/api/webhooks") ||
    isExecSummary
  // 本番の正規ホストは www.genbacareer.jp に集約する。
  //   - *.vercel.app（ブランチ/プレビュー以外で本番到達したもの）→ www
  //   - apex genbacareer.jp → www（www/非www の重複・redirect_uri 不一致を解消）
  const isApexHost = host === "genbacareer.jp"
  if (
    process.env.VERCEL_ENV === "production" &&
    !isInfraEndpoint &&
    ((isVercelHost && !CANONICAL_HOSTS.has(host)) || isApexHost)
  ) {
    const canonicalUrl = new URL(request.nextUrl)
    canonicalUrl.host = "www.genbacareer.jp"
    canonicalUrl.protocol = "https:"
    canonicalUrl.port = ""
    return NextResponse.redirect(canonicalUrl, 301)
  }

  // ============================================================
  // 0) スクレイピング防止: 公開コンテンツに対する明らかな bot UA を 403。
  //    Googlebot 等の正規 SE は "Mozilla/" で始まるため通過する。
  //    認証エリア (/mypage 等) や API は別系統で守られているのでここでは
  //    公開ページのみガード（/jobs, /companies, /journal, /, /[prefecture] 等）。
  // ============================================================
  const ua = request.headers.get("user-agent")
  // LINE webhook 等の外部 webhook は自前 UA なので /api/webhooks は除外。
  // /api/cron も Bearer 認証で守られているので除外。
  const isExempt =
    pathname.startsWith("/api/webhooks") ||
    pathname.startsWith("/api/cron") ||
    pathname.startsWith("/api/health") ||
    pathname.startsWith("/api/auth") ||
    // 共有鍵 (x-exec-summary-key) で守られた集計口。Node の fetch の UA で弾かない
    isExecSummary
  // 求人アグリゲータ / RSS リーダーは Java・python・okhttp 等の UA で取得する。
  // 公開前提の XML フィードを 403 にすると外部配信が止まるため UA 判定からは除外する。
  // ただしレート制限は掛ける: 最大 5,000 件を本文ごと読む一番重い経路で、
  // クエリ文字列を変えれば CDN キャッシュも素通りできるため、無制限だと連打で
  // DB 接続を占有できた (上限は 10 秒あたり数百回で、正規の取得には影響しない)。
  const isFeed =
    pathname === "/jobs.xml" ||
    pathname.startsWith("/feed/") ||
    pathname.endsWith("/rss.xml")
  if (!isExempt && !isFeed && isBlockedUA(ua)) {
    return new NextResponse("Forbidden", {
      status: 403,
      headers: {
        "X-Robots-Tag": "noindex, nofollow",
        "Cache-Control": "no-store",
      },
    })
  }

  // ============================================================
  // 0b) レート制限: 匿名 GET への単一 IP 高速連打を 429 で遮断。
  //     ページ関数が走る前に返すため、スクレイパー由来の Function Invocations /
  //     DB アクセスを未然に削減する。POST・インフラ経路は対象外 (Cookie 付きは上限を緩める)。
  // ============================================================
  const hasSession =
    !!request.cookies.get("authjs.session-token")?.value ||
    !!request.cookies.get("__Secure-authjs.session-token")?.value
  if (!isExempt && request.method === "GET") {
    const rlIp = extractClientIp(request.headers)
    if (
      rlIp &&
      (hasSession
        ? isRateLimited(`s:${rlIp}`, RL_MAX_HITS_WITH_SESSION)
        : isRateLimited(rlIp))
    ) {
      return new NextResponse("Too Many Requests", {
        status: 429,
        headers: {
          "Retry-After": "10",
          "X-Robots-Tag": "noindex, nofollow",
          "Cache-Control": "no-store",
        },
      })
    }
  }

  // ============================================================
  // 1) 匿名トラッキング: gc_sid cookie 発行（未発行ユーザーのみ）
  //    閲覧 / クリック / lead を sessionId で串刺し集計するため。
  //    Server Component 側からは Cookie set できないので middleware で発行。
  // ============================================================
  let trackingSetCookie: { name: string; value: string } | null = null
  const existingSid = request.cookies.get(SESSION_COOKIE_NAME)?.value
  if (!existingSid || !/^[a-f0-9-]{36}$/i.test(existingSid)) {
    const fresh = generateSessionId()
    // 同一リクエスト内で server component から読めるよう request にもセット
    request.cookies.set(SESSION_COOKIE_NAME, fresh)
    trackingSetCookie = { name: SESSION_COOKIE_NAME, value: fresh }
  }

  // Check for session token (NextAuth stores JWT in this cookie)
  const token =
    request.cookies.get("authjs.session-token")?.value ??
    request.cookies.get("__Secure-authjs.session-token")?.value

  const isLoggedIn = !!token

  // 保護されたルート
  const seekerRoutes = ["/mypage"]
  const companyRoutes = [
    "/company/dashboard",
    "/company/jobs",
    "/company/applications",
    "/company/billing",
    "/company/candidates",
  ]
  const adminRoutes = ["/admin"]
  // /api/admin/* は画面を経由せず直接叩けるため、IP allowlist は /admin と同様に適用する。
  const adminApiRoutes = ["/api/admin"]

  const isSeekerRoute = seekerRoutes.some((r) => pathname.startsWith(r))
  const isCompanyRoute = companyRoutes.some((r) => pathname.startsWith(r))
  const isAdminRoute =
    adminRoutes.some((r) => pathname.startsWith(r)) && pathname !== "/admin/login"
  const isAdminAnyRoute =
    adminRoutes.some((r) => pathname.startsWith(r)) ||
    adminApiRoutes.some((r) => pathname.startsWith(r))

  // /admin/* への IP allowlist 制御。ADMIN_IP_ALLOWLIST 未設定なら無制限。
  // 設定済みなら /admin/login 含めて全 /admin パスに適用 (ブルートフォース防御も兼ねる)。
  if (isAdminAnyRoute) {
    const allowlist = parseAllowlist(process.env.ADMIN_IP_ALLOWLIST)
    if (allowlist.length > 0) {
      const clientIp = extractClientIp(request.headers)
      const ok = isAdminAccessAllowed({
        clientIp,
        allowlist,
        isDevelopment: process.env.NODE_ENV !== "production",
      })
      if (!ok) {
        return new NextResponse("Forbidden", {
          status: 403,
          headers: {
            "X-Robots-Tag": "noindex, nofollow",
            "Cache-Control": "no-store",
          },
        })
      }
    }
  }

  /** すべての応答に gc_sid Cookie + 必要なら noindex ヘッダを乗せるヘルパー。 */
  function withTrackingCookie(res: NextResponse): NextResponse {
    if (trackingSetCookie) {
      res.cookies.set({
        name: trackingSetCookie.name,
        value: trackingSetCookie.value,
        httpOnly: false,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: SESSION_MAX_AGE,
      })
    }
    // 認証必須エリア / プレビュー / API / *.vercel.app は検索エンジンインデックス対象外。
    // <meta name="robots"> より速く確実なので CDN レベルで X-Robots-Tag を出す。
    if (
      isVercelHost ||
      pathname.startsWith("/mypage") ||
      pathname.startsWith("/company") ||
      pathname.startsWith("/admin") ||
      pathname.startsWith("/api/") ||
      pathname.startsWith("/login") ||
      pathname.startsWith("/signup") ||
      pathname.startsWith("/liff") ||
      pathname.includes("/preview/")
    ) {
      res.headers.set("X-Robots-Tag", "noindex, nofollow")
    } else {
      // 公開ページ: Google にはインデックスさせるが、
      // Wayback Machine / Common Crawl / アーカイブ系には保存させない
      // (noarchive)。スニペット長も制限してデータ流出を抑制。
      res.headers.set(
        "X-Robots-Tag",
        "index, follow, noarchive, max-snippet:160"
      )
    }
    return res
  }

  // Redirect unauthenticated users to login
  if ((isSeekerRoute || isCompanyRoute || isAdminRoute) && !isLoggedIn) {
    const loginUrl = new URL("/login", request.url)
    loginUrl.searchParams.set("callbackUrl", pathname)
    return withTrackingCookie(NextResponse.redirect(loginUrl))
  }

  // Role-based access control via JWT payload
  // NextAuth v5 JWT is base64-encoded JSON with a "role" claim
  if (isLoggedIn && token) {
    const role = decodeRoleFromJwt(token)

    if (isCompanyRoute && role && role !== "company_admin" && role !== "company_member") {
      return withTrackingCookie(NextResponse.redirect(new URL("/mypage", request.url)))
    }

    if (isAdminRoute && role && role !== "admin") {
      return withTrackingCookie(NextResponse.redirect(new URL("/", request.url)))
    }

    if (isSeekerRoute && role && (role === "company_admin" || role === "company_member")) {
      return withTrackingCookie(NextResponse.redirect(new URL("/company/dashboard", request.url)))
    }
  }

  return withTrackingCookie(NextResponse.next())
}

/**
 * NextAuth v5 JWTからroleクレームを抽出する。
 * JWTは暗号化(JWE)されているため、Edge Runtimeでは完全にデコードできない場合がある。
 * その場合はnullを返し、ページ/APIレベルでの検証にフォールバックする。
 */
function decodeRoleFromJwt(token: string): string | null {
  try {
    // NextAuth v5 uses encrypted JWE tokens by default.
    // Try to extract payload from unencrypted JWT (3-part dot-separated).
    const parts = token.split(".")
    if (parts.length === 3) {
      const payload = JSON.parse(atob(parts[1]))
      return payload.role ?? null
    }
    // Encrypted JWE token — cannot decode in middleware without the secret.
    // Fall back to page/API-level role checks.
    return null
  } catch {
    return null
  }
}

export const config = {
  // 認証チェック対象に加え、トラッキング Cookie 発行のため公開ページもマッチ。
  // _next/* / favicon / icon / api/auth / 静的ファイルは除外（静的アセットには Cookie 不要）。
  matcher: [
    "/((?!_next/|favicon|icon|apple-icon|opengraph-image|robots|sitemap|api/auth|.*\\.(?:png|jpg|jpeg|gif|svg|webp|ico|css|js)$).*)",
  ],
}
