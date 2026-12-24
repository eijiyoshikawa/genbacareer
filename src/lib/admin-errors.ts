/**
 * 管理画面（/admin）のエラー辞書。
 *
 * - 画面に出すエラーの「何が起きたか」「直し方」「だれが直すか」と、
 *   マニュアル（/admin/docs/manual）のどこを開けばよいか（アンカー）をここ 1 か所で持つ。
 * - マニュアルの「エラー一覧」もこの辞書から描画する（文言を二重に持たない）。
 * - アンカー（`err-<code>`）はマニュアルへのリンク先なので、一度決めたら変えない。
 *
 * 公開側（求職者・企業向け）の画面ではこの辞書を使わない。
 */

export type AdminErrorWho = "担当者" | "管理者" | "開発"

export type AdminErrorEntry = {
  /** 変わらない識別子。アンカーは `err-${code}` */
  code: string
  /** 見出し（短く） */
  title: string
  /** 何が起きたか */
  cause: string
  /** 直し方 */
  fix: string
  /** だれが直すか */
  who: AdminErrorWho
  /** マニュアルのアンカー（`#` なし） */
  anchor: string
  /** 生のエラー文に当てる正規表現（unknown は空） */
  patterns: readonly RegExp[]
}

export const ADMIN_MANUAL_PATH = "/admin/docs/manual"

type EntryInput = Omit<AdminErrorEntry, "anchor">

function entry(input: EntryInput): AdminErrorEntry {
  return { ...input, anchor: `err-${input.code}` }
}

/**
 * 並び順 = 当てる順番。個別の連携（紹介求人・クローラー・ハブ）を先に、
 * 「ログイン切れ」「通信エラー」などの一般的なものを後に置く。
 */
export const ADMIN_ERRORS: readonly AdminErrorEntry[] = [
  // ---- 紹介求人の取り込み（人事システム → ゲンバキャリア） ----
  entry({
    code: "letjobs-failing",
    title: "紹介求人の取り込みが続けて失敗している",
    cause:
      "人事システムの「公開中」の求人を 1 時間ごとに取り込む処理が、何回か続けてうまくいっていません。掲載中の紹介求人はそのまま残っています（自動で閉じることはありません）。",
    fix:
      "まず人事システムが開けるか、求人が「公開中」になっているかを確かめてください。半日たっても直らないときは、開発担当に「紹介求人の取り込みが止まっている」と伝えてください。",
    who: "管理者",
    patterns: [/紹介求人の取り込みが.*続けて失敗/, /取り込みの途中でエラーが起きました/],
  }),
  entry({
    code: "letjobs-fetch",
    title: "人事システムから求人を受け取れない",
    cause:
      "人事システムにつながらない、時間内に返事がない、または合言葉（鍵）が合わずに断られました。",
    fix:
      "人事システムが止まっていないかを確かめ、1 時間後の次の取り込みを待ってください。「HTTP 401」「HTTP 403」と出ているときは鍵の設定が合っていないので、開発担当に連絡してください。",
    who: "開発",
    patterns: [
      /人事システムから求人を取得できません/,
      /人事システムに接続できません/,
      /人事システムの応答が時間内/,
    ],
  }),
  entry({
    code: "letjobs-shape",
    title: "人事システムの返事の形が想定と違う",
    cause:
      "人事システム側の変更などで、届いたデータを読めませんでした。安全のため、掲載中の紹介求人には何も変更していません。",
    fix: "開発担当に連絡してください（人事システム側の変更と合わせて直す必要があります）。",
    who: "開発",
    patterns: [/人事システムの応答の形が想定と違/],
  }),
  entry({
    code: "letjobs-empty",
    title: "人事システムに公開中の求人が 1 件も無い",
    cause:
      "人事システムから届いた「公開中」の求人が 0 件でした。人事システムで全部が停止になっているか、公開の設定が外れている可能性があります。",
    fix:
      "人事システムで、載せたい求人のステータスが「公開中」になっているかを確かめてください。建設の職種でない求人は取り込みません。",
    who: "担当者",
    patterns: [/公開中の求人が\s*1\s*件も届きません/],
  }),
  entry({
    code: "letjobs-save",
    title: "紹介求人の一部を保存できなかった",
    cause: "受け取った求人のうち、何件かをゲンバキャリアのデータベースに保存できませんでした。",
    fix: "次の取り込み（1 時間後）で直ることが多いです。続くときは開発担当に連絡してください。",
    who: "開発",
    patterns: [/ゲンバキャリアに保存できません/],
  }),

  // ---- ハローワーク求人の取り込み（クローラー） ----
  entry({
    code: "crawler-credentials",
    title: "ハローワークの取り込み設定が足りない",
    cause:
      "ハローワークの求人を取り込むための ID・パスワードが設定されていないか、ハローワーク側で受け付けられませんでした。",
    fix: "開発担当に「ハローワーク取り込みの認証が通らない」と伝えてください。",
    who: "開発",
    patterns: [/HelloWork API 認証情報が未設定/, /トークン取得に失敗/],
  }),
  entry({
    code: "crawler-api",
    title: "ハローワーク側の応答がエラーになった",
    cause: "ハローワークのサーバーが混んでいるか、一時的に止まっています。",
    fix:
      "しばらく（30 分〜数時間）おいてからやり直してください。自動の取り込みは次の回で続きから再開します。",
    who: "担当者",
    patterns: [/HelloWork API リクエスト失敗/],
  }),
  entry({
    code: "crawler-orphans",
    title: "「取得できなかった求人を閉じる」は件数を絞ると使えない",
    cause:
      "件数を絞った取り込みで「取得できなかった求人を閉じる」を選ぶと、取得しなかっただけの求人まで閉じてしまうため、止めました。",
    fix: "「閉じる」のチェックを外して実行してください。全件を選んでいても、件数が多く途中で打ち切られたときは同じ理由で止まります。掲載期限の過ぎた求人は毎日自動で閉じるので、ふだんは不要です。",
    who: "担当者",
    patterns: [/closeOrphans/],
  }),
  entry({
    code: "crawler-api-key",
    title: "取り込みを実行できる人だと確認できなかった",
    cause:
      "手動の取り込みは、管理者としてログインしている人（またはスクリプトから管理用の鍵を付けた呼び出し）だけを受け付けます。ログインの有効期限が切れたか、ログアウトしています。",
    fix:
      "画面を再読み込みし、管理者のアカウントでログインし直してからもう一度実行してください。それでも続くときは開発担当に連絡してください。",
    who: "担当者",
    patterns: [/有効な API キーを Authorization/],
  }),

  // ---- ハブからのログイン ----
  entry({
    code: "hub-expired",
    title: "ハブからのログインの有効期限が切れた",
    cause:
      "ハブのカードを押してから時間がたった（60 秒以上）か、ブラウザの「戻る」で同じログインを送り直しました。1 回のログインは 1 回しか使えません。",
    fix: "LET 経営ハブに戻り、カードをもう一度押してください。",
    who: "担当者",
    patterns: [/HUB_EXPIRED/],
  }),
  entry({
    code: "hub-invalid",
    title: "ハブからのログインを確認できない",
    cause:
      "ハブとゲンバキャリアの合言葉の設定が合っていないか、ハブ以外の場所から送られたログインでした。",
    fix:
      "もう一度ハブから開いてください。何度やっても同じときは、メールアドレスとパスワードでログインし、開発担当に連絡してください。",
    who: "開発",
    patterns: [/HUB_INVALID/],
  }),
  entry({
    code: "hub-unavailable",
    title: "ハブからのログインが今は使えない",
    cause: "ゲンバキャリア側でハブからのログインが有効になっていないか、データベースにつながりませんでした。",
    fix: "メールアドレスとパスワードでログインしてください。続くときは開発担当に連絡してください。",
    who: "開発",
    patterns: [/HUB_UNAVAILABLE/],
  }),
  entry({
    code: "rate-limited",
    title: "短い時間に何度も試した",
    cause: "続けて何度も操作したため、安全のため一時的に止めています。",
    fix: "5〜10 分ほど待ってから、もう一度お試しください。",
    who: "担当者",
    patterns: [/RATE_LIMITED/, /試行回数が多すぎ/, /Too Many Requests/i, /HTTP 429/],
  }),

  // ---- 求人・企業の操作 ----
  entry({
    code: "duplicate",
    title: "同じものが既に登録されている",
    cause: "同じ名前・メールアドレス・キーワードのものが、すでに登録されています。",
    fix: "一覧で既にあるものを探して、そちらを使うか直してください。",
    who: "担当者",
    patterns: [/既に.*登録されています/, /同名の.*既に/],
  }),
  entry({
    code: "conflict",
    title: "ほかの人が先に操作していた",
    cause: "同じ求人・企業・申請を、ほかの人（または別のタブ）が先に変更していました。",
    fix: "画面を再読み込みして、今の状態を確かめてから操作し直してください。",
    who: "担当者",
    patterns: [/他の操作で/, /(既に|すでに)(対応済み|承認済み|受領済み)/, /HTTP 409/],
  }),
  entry({
    code: "not-found",
    title: "対象が見つからない",
    cause: "操作しようとした求人・企業・記事などが、削除されたか、URL が違っています。",
    fix: "一覧の画面に戻り、再読み込みしてから選び直してください。",
    who: "担当者",
    patterns: [/見つかりません/, /not[ _]?found/i, /HTTP 404/],
  }),
  entry({
    code: "invalid-input",
    title: "入力内容に足りない所・誤りがある",
    cause: "必須の項目が空か、数字や日付の形が違っています。",
    fix: "赤く表示された項目や、入力した内容を見直してから、もう一度保存してください。",
    who: "担当者",
    patterns: [
      /入力(内容)?(に|エラー)/,
      /形式が(正しく|不正)/,
      /JSON/,
      /Bad Request/i,
      /invalid_body/,
      /必須です|入力してください/,
      /HTTP 400/,
    ],
  }),
  entry({
    code: "job-update-failed",
    title: "求人の掲載状態を変えられなかった",
    cause: "求人のクローズ・掲載の切り替えを保存する途中で失敗しました。",
    fix:
      "画面を再読み込みして、状態が変わっていないことを確かめてから、もう一度押してください。紹介求人は人事システム側で「公開中以外」にしないと、次の取り込みで再び公開されます。",
    who: "担当者",
    patterns: [/Update failed/, /更新に失敗/, /作成に失敗/],
  }),

  // ---- ログイン・権限 ----
  entry({
    code: "session-expired",
    title: "ログインが切れている",
    cause: "しばらく操作しなかったため、ログインの有効期限が切れました（ハブから入った場合は 12 時間で切れます）。",
    fix: "画面を再読み込みし、ログインし直してから、もう一度操作してください。",
    who: "担当者",
    patterns: [/ログインが必要/, /管理者権限が必要/, /unauthorized/i, /HTTP 401/],
  }),
  entry({
    code: "forbidden",
    title: "この操作をする権限が無い",
    cause: "ログインしているアカウントに、この操作の権限がありません。",
    fix: "管理者のアカウントでログインしているかを確かめてください。分からないときは管理者に相談してください。",
    who: "管理者",
    patterns: [/権限がありません/, /forbidden/i, /HTTP 403/],
  }),

  // ---- 通信・サーバー ----
  entry({
    code: "timeout",
    title: "時間内に終わらなかった",
    cause: "処理に時間がかかりすぎて、途中で打ち切られました。件数の多い処理で起きやすいです。",
    fix: "少し待ってから、件数を減らすなどしてやり直してください。",
    who: "担当者",
    patterns: [/timeout|timed out/i, /TimeoutError|AbortError/, /HTTP 504/],
  }),
  entry({
    code: "network",
    title: "通信がつながらなかった",
    cause: "インターネットの接続が切れたか、サーバーに届きませんでした。",
    fix: "ネットの接続を確かめてから、画面を再読み込みしてやり直してください。",
    who: "担当者",
    patterns: [
      /通信エラー/,
      /Failed to fetch/i,
      /fetch failed/i,
      /NetworkError/i,
      /ECONNREFUSED|ECONNRESET|ENOTFOUND/,
    ],
  }),
  entry({
    code: "database",
    title: "データベースにつながらない",
    cause: "データの保存先に一時的につながりませんでした。",
    fix: "1〜2 分待ってから、もう一度お試しください。続くときは開発担当に連絡してください。",
    who: "開発",
    patterns: [
      /Can't reach database/i,
      /prisma/i,
      /P1001|P1002|P2024/,
      /connection pool/i,
      /database/i,
    ],
  }),
  entry({
    code: "server",
    title: "サーバーでエラーが起きた",
    cause: "サーバー側の処理が途中で失敗しました。",
    fix:
      "少し待ってからやり直してください。同じ操作で何度も起きるときは、下の「困ったとき」の手順で開発担当に連絡してください。",
    who: "開発",
    patterns: [/HTTP 5\d\d/, /Internal Server Error/i],
  }),
] as const

export const UNKNOWN_ADMIN_ERROR: AdminErrorEntry = {
  code: "unknown",
  title: "原因の分からないエラー",
  cause: "決まった原因に当てはまらないエラーが起きました。",
  fix:
    "画面を再読み込みしてやり直してください。直らないときは、マニュアルの「困ったとき」の手順で開発担当に連絡してください。",
  who: "開発",
  anchor: "err-unknown",
  patterns: [],
}

const MAX_RAW_LENGTH = 200

/** 表示前に秘密らしき部分を伏せる（トークン・接続文字列・URL の問い合わせ部分など） */
export function redactSecrets(text: string): string {
  return text
    .replace(/\b(postgres(ql)?|mysql|mongodb(\+srv)?|redis):\/\/\S+/gi, "[接続先を伏せました]")
    .replace(/\bBearer\s+\S+/gi, "Bearer [伏せました]")
    .replace(/((?:key|token|secret|password|pass|sig|signature)=)[^&\s]+/gi, "$1[伏せました]")
    .replace(/(https?:\/\/[^\s?]+)\?\S*/gi, "$1?[伏せました]")
    .replace(/[A-Za-z0-9_\-+=]{32,}/g, "[伏せました]")
}

function toMessage(input: unknown): string {
  if (input == null) return ""
  if (typeof input === "string") return input
  if (input instanceof Error) return input.message
  if (typeof input === "object" && "message" in input) {
    const m = (input as { message?: unknown }).message
    if (typeof m === "string") return m
  }
  return String(input)
}

/** 画面に出してよい形の元のエラー文（秘密を伏せ、短く切る。スタックトレースは含めない） */
export function safeRawMessage(input: unknown): string {
  const firstLine = toMessage(input).split("\n")[0]?.trim() ?? ""
  const redacted = redactSecrets(firstLine)
  return redacted.length > MAX_RAW_LENGTH ? `${redacted.slice(0, MAX_RAW_LENGTH)}…` : redacted
}

/** 生のエラー（Error・文字列・{message}）を辞書の項目に当てる。当たらなければ unknown */
export function explainError(input: unknown): AdminErrorEntry {
  const message = toMessage(input)
  if (!message) return UNKNOWN_ADMIN_ERROR
  for (const e of ADMIN_ERRORS) {
    if (e.patterns.some((re) => re.test(message))) return e
  }
  return UNKNOWN_ADMIN_ERROR
}

/** コードから項目を引く（無ければ unknown） */
export function getAdminError(code: string): AdminErrorEntry {
  return ADMIN_ERRORS.find((e) => e.code === code) ?? UNKNOWN_ADMIN_ERROR
}

/** マニュアルの該当箇所への URL */
export function manualHref(e: Pick<AdminErrorEntry, "anchor">): string {
  return `${ADMIN_MANUAL_PATH}#${e.anchor}`
}

/**
 * API の失敗を、辞書に当てやすい 1 行にまとめる。
 * 例: describeHttpFailure(404, { error: "企業が見つかりません" }) → "企業が見つかりません (HTTP 404)"
 */
export function describeHttpFailure(status: number, body: unknown): string {
  const err =
    body && typeof body === "object" && "error" in body
      ? (body as { error?: unknown }).error
      : undefined
  const text = typeof err === "string" && err ? err : "操作に失敗しました"
  return `${text} (HTTP ${status})`
}
