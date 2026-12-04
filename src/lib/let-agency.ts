/**
 * 株式会社LET の人材紹介（人事システム jinji.let-inc.net）が扱う求人 = 「紹介求人」の共通定義。
 *
 * 2026-12-04 代表依頼: 人事システムに掲載している建設業界の求人を、求人一覧の一番上位に掲載する。
 *
 * 仕組み:
 *   - 人事システムで「公開中」の求人を、cron (/api/cron/let-jobs-import) が取り込む (src/lib/let-jobs/)
 *   - 取り込んだ求人は、下の「紹介求人の掲載元」企業 (固定 ID) の直接掲載求人 (source='direct') として保存する。
 *     応募 (LINE)・一覧・詳細・サイトマップなど、既存の直接掲載求人の仕組みをそのまま使うため
 *   - 表示順は Job.displayPriority = 0 (最上位。src/lib/job-display-priority.ts)
 *   - 紹介先の企業名は載せない (社名非公開の紹介求人)。企業名は面談のときに LET から伝える
 *   - 掲載元の企業は無料枠 (campaign_free) なので、成果報酬の請求や外部フィード (Indeed 等) の対象にならない
 */

/** 紹介求人の掲載元として使う企業レコードの ID (固定値。取り込み時に無ければ作る) */
export const LET_AGENCY_COMPANY_ID = "1e7a6e0c-7000-4000-8000-000000000001"

/** 掲載元の企業名 (一覧・詳細に表示される。取り込みのたびにこの名前へそろえる) */
export const LET_AGENCY_COMPANY_NAME = "ゲンバキャリア エージェント（株式会社LET 人材紹介）"

/** 一覧・詳細で「認定企業」の代わりに出すラベル */
export const LET_AGENCY_LABEL = "紹介求人"

/** 有料職業紹介事業の許可番号 (求人詳細の注記に表示) */
export const LET_AGENCY_LICENSE = "27-ユ-304693"

export const LET_AGENCY_NOTICE = `この求人は、株式会社LET（有料職業紹介事業 許可番号 ${LET_AGENCY_LICENSE}）がご紹介する求人です。企業名と詳しい勤務地は、ご相談のときに担当者からお伝えします。`

/** 掲載元の企業レコードの中身 (取り込み時に作成・更新する) */
export const LET_AGENCY_COMPANY_PROFILE = {
  name: LET_AGENCY_COMPANY_NAME,
  industry: "人材紹介（建設業界専門）",
  prefecture: "大阪府",
  city: "大阪市中央区",
  description: [
    "ゲンバキャリア エージェントは、株式会社LET が運営する建設業界専門の人材紹介サービスです。",
    "ここに並ぶ求人は、担当者が企業から直接お預かりしている「紹介求人」です。企業名は掲載していませんが、ご相談のときに、会社の雰囲気や選考のポイントまで詳しくお伝えします。",
    "ご利用は無料です。「LINE で応募」から、お気軽にご相談ください。",
    `有料職業紹介事業 許可番号: ${LET_AGENCY_LICENSE}`,
  ].join("\n"),
} as const

export function isLetAgencyCompanyId(companyId: string | null | undefined): boolean {
  return companyId === LET_AGENCY_COMPANY_ID
}

/**
 * 紹介求人かどうか。companyId が分かればそれで、一覧カードのように企業名しか持たない箇所では名前で判定する。
 */
export function isLetAgencyJob(job: {
  companyId?: string | null
  company?: { name?: string | null } | null
}): boolean {
  if (job.companyId !== undefined && job.companyId !== null) {
    return isLetAgencyCompanyId(job.companyId)
  }
  return job.company?.name === LET_AGENCY_COMPANY_NAME
}

/**
 * 求人の出どころのラベル (一覧・詳細・印刷・比較で共通)。
 * 紹介求人 → 「紹介求人」 / 企業が直接掲載 → 「認定企業」 / ハローワーク由来 → 「公共求人」
 */
export function jobSourceLabel(job: {
  source: string
  companyId?: string | null
  company?: { name?: string | null } | null
}): string {
  if (job.source !== "direct") return "公共求人"
  return isLetAgencyJob(job) ? LET_AGENCY_LABEL : "認定企業"
}

/**
 * 紹介求人なら、元になった人事システムの求人 ID を返す (取り込み時に rawData.letJobId へ保存している)。
 * 紹介求人でなければ null。
 */
export function letJobIdOf(job: { companyId?: string | null; rawData?: unknown }): string | null {
  if (!isLetAgencyCompanyId(job.companyId)) return null
  const raw = job.rawData
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const id = (raw as Record<string, unknown>).letJobId
    if (typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)) return id
  }
  return null
}

/** 人事システムの求人ページの URL (社内向け。応募の通知に載せて、担当者がどの求人か分かるようにする) */
export function letJobAdminUrl(letJobId: string): string {
  let origin = "https://jinji.let-inc.net"
  try {
    if (process.env.JINJI_PUBLIC_JOBS_URL) origin = new URL(process.env.JINJI_PUBLIC_JOBS_URL).origin
  } catch {
    // URL として読めない設定値は無視して既定のアドレスを使う
  }
  return `${origin}/jobs/${letJobId}`
}
