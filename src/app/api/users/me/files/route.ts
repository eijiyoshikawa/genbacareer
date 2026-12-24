import { auth } from "@/lib/auth"
import { isSeekerSession } from "@/lib/seeker-session"
import { prisma } from "@/lib/db"

export async function GET() {
  const session = await auth()
  if (!isSeekerSession(session)) {
    return Response.json({ error: "ログインが必要です" }, { status: 401 })
  }

  const files = await prisma.uploadedFile.findMany({
    where: { userId: session.user.id },
    orderBy: { createdAt: "desc" },
  })

  return Response.json({ files })
}

export async function POST(request: Request) {
  const session = await auth()
  if (!isSeekerSession(session)) {
    return Response.json({ error: "ログインが必要です" }, { status: 401 })
  }

  // multipart 以外の POST は formData() が throw して 500 になっていた
  const formData = await request.formData().catch(() => null)
  if (!formData) {
    return Response.json({ error: "ファイルが選択されていません" }, { status: 400 })
  }
  const fileEntry = formData.get("file")
  const file = fileEntry instanceof File ? fileEntry : null
  const fileType = (formData.get("fileType") as string) || "other"

  if (!file) {
    return Response.json({ error: "ファイルが選択されていません" }, { status: 400 })
  }

  if (!["resume", "cv", "other"].includes(fileType)) {
    return Response.json({ error: "無効なファイルタイプです" }, { status: 400 })
  }

  try {
    const { uploadFile } = await import("@/lib/storage")
    const { url } = await uploadFile(
      session.user.id,
      file,
      fileType as "resume" | "cv" | "other"
    )

    const uploaded = await prisma.uploadedFile.create({
      data: {
        userId: session.user.id,
        // 列の上限 (fileName 255 / mimeType 100) を超えると、アップロード済みの
        // ファイルだけがストレージに残り (どの行からも参照されず退会時も消えない)、
        // Prisma のエラー文がそのまま画面に出ていた。収まるように切り詰める。
        fileName: file.name.slice(-255),
        fileType,
        fileUrl: url,
        fileSize: file.size,
        mimeType: file.type.slice(0, 100),
      },
    })

    return Response.json({ file: uploaded }, { status: 201 })
  } catch (error) {
    const message = error instanceof Error ? error.message : "アップロードに失敗しました"
    return Response.json({ error: message }, { status: 400 })
  }
}
