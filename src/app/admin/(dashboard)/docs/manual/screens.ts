/**
 * 管理画面マニュアルの「画面ごとの使い方」。
 * id はマニュアル内のリンク先（#screen-<id>）なので、一度決めたら変えない。
 */

export type ManualScreen = {
  id: string
  name: string
  /** サイドバーの場所（URL） */
  href: string
  purpose: string
  steps: string[]
  notes?: string[]
  /** よく出るエラー（辞書のコード） */
  errors?: string[]
}

export const MANUAL_SCREENS: ManualScreen[] = [
  {
    id: "login",
    name: "ログイン（ハブから入る）",
    href: "/admin/login",
    purpose:
      "管理画面に入る入口です。LET 経営ハブのカード「ゲンバキャリア 管理画面」から入るか、メールアドレスとパスワードで入ります。",
    steps: [
      "LET 経営ハブを開き、「ゲンバキャリア 管理画面」のカードを押す",
      "自動で管理画面のダッシュボードが開く",
      "ハブが使えないときは、ログイン画面でメールアドレスとパスワードを入れる",
    ],
    notes: [
      "ハブのカードから入るログインは、押してから 60 秒だけ・1 回だけ使えます。「戻る」で送り直すと失敗します",
      "ハブから入った場合、ログインは 12 時間で切れます。切れたらハブからもう一度入ってください",
    ],
    errors: ["hub-expired", "hub-invalid", "hub-unavailable", "rate-limited", "session-expired"],
  },
  {
    id: "dashboard",
    name: "ダッシュボード",
    href: "/admin",
    purpose: "運営の状況と、対応が必要なこと（承認待ちの企業・通報など）をまとめて見る画面です。",
    steps: [
      "毎朝ここを開き、「対応待ち」の件数を確かめる",
      "件数を押すと、それぞれの画面に移動する",
    ],
  },
  {
    id: "status",
    name: "システム状態",
    href: "/admin/status",
    purpose:
      "求人・企業・会員の件数と、直近 24 時間の動き、外部サービスの設定状況を確かめる画面です。",
    steps: ["数字が急に 0 になっていないかを見る", "「未設定」の表示があれば開発担当に伝える"],
    errors: ["database"],
  },
  {
    id: "companies",
    name: "企業管理（企業の承認・却下）",
    href: "/admin/companies",
    purpose:
      "求人を出したい企業の登録を確かめ、承認・却下する画面です。承認すると、その企業は求人を出せるようになります。",
    steps: [
      "一覧から「承認待ち」の企業を押す",
      "会社名・所在地・連絡先などの内容を確かめる",
      "問題なければ「承認する」、問題があれば「却下する」を押し、却下の理由を書いて確定する",
    ],
    notes: [
      "却下の理由は企業にメールで届きます。相手に伝わる言葉で書いてください",
      "ほかの人が先に承認・却下していた場合はエラーになります。再読み込みして状態を確かめてください",
    ],
    errors: ["conflict", "not-found", "duplicate", "session-expired", "network"],
  },
  {
    id: "job-quality",
    name: "求人精査（求人のクローズ）",
    href: "/admin/job-quality",
    purpose:
      "内容の薄い求人・建設業と関係のない求人を見つけて、掲載を止める（クローズする）画面です。",
    steps: [
      "評価の低い求人の一覧を上から見る",
      "掲載に向かない求人は「不適切でクローズ」を押し、確認で「OK」を押す",
    ],
    notes: [
      "ゲンバキャリアは建設業の求人だけを載せます。建設業と関係のない求人を見つけたらクローズしてください",
      "「紹介求人」は人事システムから取り込んでいるため、ここで閉じても人事システムで「公開中」のままなら 1 時間以内に再び公開されます。止めたいときは人事システム側でステータスを変えてください",
    ],
    errors: ["job-update-failed", "not-found", "session-expired", "forbidden"],
  },
  {
    id: "articles",
    name: "記事管理",
    href: "/admin/articles",
    purpose: "求職者向けのマガジン記事を書く・直す・公開する画面です。",
    steps: [
      "書く前に「記事執筆ガイドライン」を読む",
      "「新規作成」から本文・カテゴリ・サムネイルを入れて保存する",
      "公開してよい記事は公開にする",
    ],
    errors: ["invalid-input", "duplicate"],
  },
  {
    id: "line-leads",
    name: "LINE リード",
    href: "/admin/line-leads",
    purpose:
      "公式 LINE の応募フォームから届いた応募の一覧です。状況の更新とメモの記録に使います。",
    steps: ["行を押して詳細を開く", "連絡したらステータスを変え、メモに内容を残す"],
    notes: ["応募者の個人情報が載っています。画面の写真を外部に送らないでください"],
    errors: ["session-expired", "network"],
  },
  {
    id: "billing",
    name: "課金管理・請求書発行待ち",
    href: "/admin/billing-todo",
    purpose:
      "企業への請求の状況を確かめる画面です。「請求書発行待ち」には、請求書を発行すべき案件が並びます。",
    steps: [
      "「請求書発行待ち」を開き、上から内容を確かめる",
      "請求書を発行したら「発行済をマーク」を押す",
    ],
    errors: ["conflict", "invalid-input"],
  },
  {
    id: "crawler",
    name: "クローラー（ハローワーク求人の取り込み）",
    href: "/admin/crawler",
    purpose:
      "ハローワークの求人を手動で取り込むための画面です。ふだんの取り込みは自動で定期的に動いているので、この画面を使う必要はほとんどありません。",
    steps: [
      "都道府県・職種・ページ数を選ぶ",
      "最初は「ドライラン（試しに動かすだけ）」のまま実行し、件数を確かめる",
      "結果の「エラー」の件数が多いときは開発担当に伝える",
    ],
    notes: [
      "建設業の 9 職種に当てはまらない求人は取り込みません（スキップとして数えます）",
      "手動の取り込みには管理用の鍵が要ります。「取り込みの実行に必要な鍵が無い」と出たら、開発担当に依頼してください",
    ],
    errors: ["crawler-api", "crawler-credentials", "crawler-orphans", "crawler-api-key", "timeout"],
  },
  {
    id: "crawler-sync",
    name: "同期 / 重複マージ（紹介求人の取り込み状況）",
    href: "/admin/crawler-sync",
    purpose:
      "ハローワーク・紹介求人（人事システム）の取り込みが最後にいつ成功したかと、重複した求人をまとめる操作の画面です。",
    steps: [
      "「ソース別 最終同期」で、各取り込みの最終同期の時刻を見る",
      "紹介求人（let-jobs）の取り込みが続けて失敗していると、赤い案内が出る。案内の直し方を試す",
      "重複をまとめたいときは「重複マージ」のボタンを押す",
    ],
    notes: [
      "紹介求人は、人事システムで「公開中」の建設業の求人を 1 時間ごとに取り込み、求人一覧の一番上に出します",
      "紹介求人には紹介先の企業名・番地を載せません。管理画面で企業名を書き足さないでください",
    ],
    errors: ["letjobs-failing", "letjobs-fetch", "letjobs-shape", "letjobs-empty", "letjobs-save"],
  },
  {
    id: "audit-log",
    name: "監査ログ",
    href: "/admin/audit-log",
    purpose: "企業の承認・ハブからのログインなど、大事な操作の履歴を確かめる画面です。",
    steps: ["「だれが・いつ・何をしたか」を新しい順に見る"],
  },
]
