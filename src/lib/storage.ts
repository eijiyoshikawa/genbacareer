import { randomBytes } from "node:crypto"
import { createClient } from "@supabase/supabase-js"

function getSupabaseClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!supabaseUrl || !supabaseServiceKey) {
    throw new Error("Supabase環境変数が設定されていません (NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)")
  }

  return createClient(supabaseUrl, supabaseServiceKey)
}

const BUCKET_NAME = "documents"
// Vercel の関数はリクエスト本文が 4.5MB を超えると関数に届く前に 413 で拒否する。
// 以前は 10MB と案内していたため、4.5MB を超えるファイルは必ず失敗していた。
const MAX_FILE_SIZE = 4 * 1024 * 1024 // 4MB
const ALLOWED_MIME_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document", // .docx
]

/**
 * 履歴書・職務経歴書の保存パスを作る。
 *
 * 以前は `${userId}/${fileType}/${Date.now()}.${ext}` で、時刻 (ミリ秒) 以外に
 * 変わる部分が無かった。ファイルは公開 URL で配るため、userId が分かれば
 * アップロード時刻を総当たりするだけで他人の履歴書 (氏名・住所・電話番号) に
 * 届き得た。推測できない乱数 (128 bit) をパスに含める。
 * 既存ファイルのパスは変えない (DB に保存済みの URL をそのまま使う)。
 */
export function buildDocumentPath(
  userId: string,
  fileType: "resume" | "cv" | "other",
  ext: "pdf" | "docx"
): string {
  const token = randomBytes(16).toString("hex")
  return `${userId}/${fileType}/${Date.now()}-${token}.${ext}`
}

/** 中身の判定に読む先頭バイト数。PDF は先頭 1024 バイト以内にヘッダがあればよい。 */
const SIGNATURE_SCAN_BYTES = 1024
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d] // "%PDF-"
const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04] // "PK\x03\x04" (.docx は ZIP)

function hasBytesAt(head: Uint8Array, signature: number[], offset: number): boolean {
  return signature.every((byte, i) => head[offset + i] === byte)
}

/**
 * ファイルの先頭バイトから、実際の形式 (PDF / Word) を判定する。
 *
 * ブラウザが送る MIME (file.type) は送信側が自由に書けるため、それだけを
 * 信じると PDF と名乗った別形式のファイルを「履歴書」として保存でき、
 * 企業の担当者がそれを開くことになる。
 *
 * - PDF: "%PDF-" が先頭 1024 バイト以内にある (先頭に BOM や余分な行が付いた
 *   PDF も実在し、主要なビューアも同じ範囲を探す)
 * - docx: 先頭が ZIP の署名
 */
export function detectDocumentType(head: Uint8Array): "pdf" | "docx" | null {
  if (hasBytesAt(head, ZIP_SIGNATURE, 0)) return "docx"
  const lastStart = Math.min(head.length, SIGNATURE_SCAN_BYTES) - PDF_SIGNATURE.length
  for (let offset = 0; offset <= lastStart; offset++) {
    if (hasBytesAt(head, PDF_SIGNATURE, offset)) return "pdf"
  }
  return null
}

export async function uploadFile(
  userId: string,
  file: File,
  fileType: "resume" | "cv" | "other"
): Promise<{ url: string; path: string }> {
  if (file.size > MAX_FILE_SIZE) {
    throw new Error("ファイルサイズは4MB以下にしてください")
  }

  if (!ALLOWED_MIME_TYPES.includes(file.type)) {
    throw new Error("PDF または Word (.docx) ファイルのみアップロード可能です")
  }

  // 拡張子は MIME から決める。ファイル名から取ると、拡張子の無い長い名前で
  // パス (= 公開 URL, VarChar(500)) が上限を超え、記録に失敗していた。
  const ext = file.type === "application/pdf" ? "pdf" : "docx"

  const head = new Uint8Array(await file.slice(0, SIGNATURE_SCAN_BYTES).arrayBuffer())
  if (detectDocumentType(head) !== ext) {
    throw new Error(
      "ファイルの中身が PDF / Word (.docx) として読み取れませんでした。ファイルを保存し直してからお試しください"
    )
  }

  const path = buildDocumentPath(userId, fileType, ext)

  const { error } = await getSupabaseClient().storage
    .from(BUCKET_NAME)
    .upload(path, file, {
      contentType: file.type,
      upsert: false,
    })

  if (error) {
    throw new Error(`アップロードに失敗しました: ${error.message}`)
  }

  const { data: urlData } = getSupabaseClient().storage
    .from(BUCKET_NAME)
    .getPublicUrl(path)

  return { url: urlData.publicUrl, path }
}

export async function deleteFile(path: string): Promise<void> {
  const { error } = await getSupabaseClient().storage
    .from(BUCKET_NAME)
    .remove([path])

  if (error) {
    console.error(`[storage] Failed to delete ${path}:`, error)
  }
}

/**
 * uploadFile() が返した公開 URL からオブジェクトを削除する (退会時の後始末用)。
 * 別バケット・別形式の URL は何もしない。失敗しても throw しない。
 */
export async function deleteFileByUrl(url: string): Promise<void> {
  const m = url.match(/\/storage\/v1\/object\/public\/documents\/(.+)$/)
  if (!m) return
  try {
    await deleteFile(decodeURIComponent(m[1]))
  } catch (e) {
    console.warn(
      `[storage] deleteFileByUrl failed: ${e instanceof Error ? e.message : e}`,
    )
  }
}
