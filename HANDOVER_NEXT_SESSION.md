# ゲンバキャリア 引き継ぎ（2026-12-04 セッションより）

これは前セッションからの引き継ぎです。以下を前提として作業してください。

## プロジェクト
- 建設業界特化の求人サイト「ゲンバキャリア」 https://www.genbacareer.jp
- リポジトリ: eijiyoshikawa/genbacareer（旧名 let_kyujin。GitHub 上でリネーム済み。git push は旧 URL でもリダイレクトで通るが、gh api 等の API 操作は新名称 genbacareer を使うこと）
- 技術スタック・開発ルール・恒久ルールは CLAUDE.md を必ず読んで従う

## デプロイ運用
- GitHub↔Vercel 連携は復旧済み。**main へのマージ＝本番自動デプロイ**
- 開発フロー: セッション専用ブランチで開発 → push → PR 作成 → マージ（PR 作成・マージまで Claude が実行してよい運用で合意済み）
- push 時に「This repository moved」と出るが無害
- **空コミット・自動コミット生成は絶対禁止**（CLAUDE.md 恒久ルール。.githooks/pre-push と GitHub Actions guard-empty-commits の技術ガードも入っており、無効化しない）
- 再デプロイが必要なときは Vercel ダッシュボードの Redeploy か `vercel --prod`（GitHub 経由の再トリガーは禁止）

## 直近の完了作業（2026-12 月上旬）
- PR #305: モバイル版トップの表示数調整（ランキング 4 件 / サイドバー注目 3 件＋もっと見る / インタビュー 2×2）
- PR #306: Supabase RLS の CRITICAL 恒久対応（ENSURE_SCHEMA=false でもセキュリティ DDL は必ず実行される設計に変更）
- PR #307: 空コミット防止ガード（pre-push フック + CI）
- PR #313: 建設業界特化の再徹底（非建設求人の除外）
  - inferCategory 強化: 運送・倉庫・警備・清掃のブロック語追加、ドライバー判定の建設文脈を複合語に限定（src/lib/crawler/import-batch.ts）
  - 新 cron `/api/cron/rescreen-jobs`（毎日 02:40 UTC = 11:40 JST）: 掲載中のハローワーク求人全件を現行ルールで再判定し、非建設求人を closed に。管理画面の除外キーワード（/admin/blocklists）も掲載中求人へ適用（src/lib/crawler/rescreen.ts）
  - 取り込み時にも対象外化した既存求人を即 close（main 側 #312 の実装と統合。統計に excluded を追加）

## 要確認・ウォッチ項目
1. **非建設求人の消え具合**: #313 デプロイ後、rescreen cron は毎日 02:40 UTC に実行。サイトに運送などが残っていたら Vercel Runtime Logs で `[cron/rescreen-jobs]`（scanned/closed 件数）を確認。個別に残る求人はタイトルを聞いてブロック語を追加する
2. **Supabase セキュリティアドバイザー週次メール**: CRITICAL (rls_disabled_in_public) が消えているはず。再発したら Vercel ログで `[ensureSchema] statement skipped` を確認
3. Supabase ダッシュボードへのログイン（GitHub OAuth）はフラグ解除後に再試行できるはず（未確認ならユーザーに確認）
4. M3: スマホ版デザインのリクナビ風調整 → ユーザーのスクリーンショット待ち。勝手に進めない
5. 他リポジトリ（slack_let / agents）への空コミットガード展開は未実施（依頼があれば各リポジトリのセッションで）

## 既知の注意点（ハマりどころ）
- `prisma db push` は使用不可（partial index のドリフトで壊れる）。スキーマ変更は src/lib/ensure-schema.ts の冪等 DDL 方式で行う
- ブランチ claude/nice-curie-1541nh / claude/stoic-johnson-u5k5lp は main と共通祖先が無いためマージ・cherry-pick 禁止（必要なら差分を手で再適用）
- 応募フォーム・応募ボタンは変更禁止
- カテゴリは src/lib/categories.ts の 9 つで固定（建設業特化。他業界への拡張はしない）
- Next.js の params / searchParams は Promise（await 必須）、Zod v4（issues ベース）
- Vercel MCP 用: projectId `prj_fQyP0ZP7KzwTr7HuBbEik5qX6CGd` / teamId `team_B1xfUOG4CDslpKpTn4Q867m0`
- 本番環境変数 ENSURE_SCHEMA=false（ただしセキュリティ DDL は常時実行される設計）
- main は別セッションの「定期バグ検査」で頻繁に進む。作業前に `git fetch origin main && git merge --no-edit FETCH_HEAD` で取り込むこと
