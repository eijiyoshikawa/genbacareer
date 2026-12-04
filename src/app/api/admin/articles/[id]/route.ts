import { type NextRequest } from "next/server"
import { z } from "zod"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { revalidateAfterArticleChange } from "@/lib/revalidate-public"
import { buildActorFromSession, logAudit } from "@/lib/audit-log"

const articleUpdateSchema = z.object({
  slug: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[a-z0-9-]+$/, "slugは小文字英数字とハイフンのみ使用できます")
    .optional(),
  title: z.string().min(1).max(200).optional(),
  excerpt: z.string().max(500).nullable().optional(),
  body: z.string().min(1).optional(),
  category: z.string().min(1).max(50).optional(),
  tags: z.array(z.string()).optional(),
  imageUrl: z.string().url().max(500).nullable().optional().or(z.literal("")),
  metaDescription: z.string().max(300).nullable().optional(),
  authorName: z.string().max(100).optional(),
  status: z.enum(["draft", "published"]).optional(),
  featured: z.boolean().optional(),
  publishedAt: z.string().datetime().nullable().optional().or(z.literal("")),
})

async function requireAdmin() {
  const session = await auth()
  if (!session?.user) return null
  const role = (session.user as { role?: string }).role
  if (role !== "admin") return null
  return session
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireAdmin()
  if (!session) {
    return Response.json({ error: "管理者権限が必要です" }, { status: 401 })
  }

  const { id } = await params
  const article = await prisma.article.findUnique({ where: { id } })
  if (!article) {
    return Response.json({ error: "記事が見つかりません" }, { status: 404 })
  }

  return Response.json({ article })
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireAdmin()
  if (!session) {
    return Response.json({ error: "管理者権限が必要です" }, { status: 401 })
  }

  const { id } = await params
  const existing = await prisma.article.findUnique({ where: { id } })
  if (!existing) {
    return Response.json({ error: "記事が見つかりません" }, { status: 404 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json(
      { error: "リクエストの形式が正しくありません" },
      { status: 400 }
    )
  }

  const parsed = articleUpdateSchema.safeParse(body)
  if (!parsed.success) {
    return Response.json(
      { error: "入力内容に誤りがあります", details: parsed.error.issues },
      { status: 400 }
    )
  }

  const d = parsed.data

  // slug 変更時は重複チェック
  if (d.slug && d.slug !== existing.slug) {
    const conflict = await prisma.article.findUnique({ where: { slug: d.slug } })
    if (conflict) {
      return Response.json(
        { error: `slug "${d.slug}" はすでに使われています` },
        { status: 409 }
      )
    }
  }

  const empty = (v: string | null | undefined) => (v && v.length > 0 ? v : null)
  const nextStatus = d.status ?? existing.status

  // 下書き → 公開 に切り替わる場合、publishedAt が無ければ現在時刻を入れる
  let nextPublishedAt: Date | null | undefined = undefined
  if (d.publishedAt !== undefined) {
    nextPublishedAt =
      d.publishedAt && d.publishedAt.length > 0 ? new Date(d.publishedAt) : null
  } else if (
    existing.status === "draft" &&
    nextStatus === "published" &&
    !existing.publishedAt
  ) {
    nextPublishedAt = new Date()
  }
  // 公開状態なのに publishedAt が空になる保存を防ぐ。編集フォームは日時欄が空だと
  // 常に null を送るため、下書きを「公開」に切り替えて保存すると
  // status=published / publishedAt=NULL になり、管理画面では公開済みなのに
  // サイト上は 404・一覧 / sitemap / RSS にも出ない記事になっていた。
  if (nextStatus === "published" && nextPublishedAt === null) {
    nextPublishedAt = existing.publishedAt ?? new Date()
  }

  const article = await prisma.article.update({
    where: { id },
    data: {
      ...(d.slug !== undefined ? { slug: d.slug } : {}),
      ...(d.title !== undefined ? { title: d.title } : {}),
      ...(d.excerpt !== undefined ? { excerpt: empty(d.excerpt) } : {}),
      ...(d.body !== undefined ? { body: d.body } : {}),
      ...(d.category !== undefined ? { category: d.category } : {}),
      ...(d.tags !== undefined ? { tags: d.tags } : {}),
      ...(d.imageUrl !== undefined ? { imageUrl: empty(d.imageUrl) } : {}),
      ...(d.metaDescription !== undefined
        ? { metaDescription: empty(d.metaDescription) }
        : {}),
      ...(d.authorName !== undefined ? { authorName: d.authorName } : {}),
      ...(d.status !== undefined ? { status: d.status } : {}),
      ...(d.featured !== undefined ? { featured: d.featured } : {}),
      ...(nextPublishedAt !== undefined ? { publishedAt: nextPublishedAt } : {}),
    },
  })

  // 公開中の記事を編集した場合、または公開状態に変更された場合に
  // 公開ページ (ホーム / マガジン一覧 / 記事詳細) を再生成する。
  // slug 変更時は旧 slug も再生成して即座に 404 化させる。
  if (nextStatus === "published" || existing.status === "published") {
    revalidateAfterArticleChange({ slug: article.slug })
    if (d.slug && d.slug !== existing.slug) {
      revalidateAfterArticleChange({ slug: existing.slug })
    }
  }

  return Response.json({ article })
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireAdmin()
  if (!session) {
    return Response.json({ error: "管理者権限が必要です" }, { status: 401 })
  }

  const { id } = await params
  const existing = await prisma.article.findUnique({ where: { id } })
  if (!existing) {
    return Response.json({ error: "記事が見つかりません" }, { status: 404 })
  }

  await prisma.article.delete({ where: { id } })

  // 削除は元に戻せない。何を消したかを残す (本文は残さない)。
  const actor = await buildActorFromSession()
  await logAudit({
    ...actor,
    resourceType: "article",
    resourceId: id,
    action: "delete",
    summary: `記事「${existing.title}」を削除`.slice(0, 500),
    diff: { slug: existing.slug, status: existing.status, category: existing.category },
  })

  if (existing.status === "published") {
    revalidateAfterArticleChange({ slug: existing.slug })
  }

  return Response.json({ success: true })
}
