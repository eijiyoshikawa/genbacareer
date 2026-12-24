import { type NextRequest } from "next/server"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/db"
import { getSuspendedCompanyError } from "@/lib/company-auth"

export async function GET(request: NextRequest) {
  const session = await auth()
  if (!session?.user) {
    return Response.json({ error: "ログインが必要です" }, { status: 401 })
  }

  const role = (session.user as { role?: string }).role
  if (role !== "company_admin" && role !== "company_member") {
    return Response.json({ error: "企業アカウントでログインしてください" }, { status: 403 })
  }

  const companyId = (session.user as { companyId?: string }).companyId
  if (!companyId) {
    return Response.json({ error: "企業情報が見つかりません" }, { status: 403 })
  }

  // 利用停止 (rejected) の企業には、ログイン中のセッションが残っていても
  // 採用した応募者の氏名などを返さない (応募一覧・詳細・出力と同じ扱い)
  const suspended = await getSuspendedCompanyError(companyId)
  if (suspended) {
    return Response.json({ error: suspended }, { status: 403 })
  }

  const { searchParams } = request.nextUrl
  const page = Math.min(10_000, Math.max(1, Math.trunc(Number(searchParams.get("page"))) || 1))
  const perPage = 20

  const [events, total, summary] = await Promise.all([
    prisma.billingEvent.findMany({
      where: { companyId },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * perPage,
      take: perPage,
      include: {
        // include だけだと応募の全列 (応募者のメッセージ・社内メモ・選考履歴・
        // 内定時の給与スナップショット) まで返るので、課金履歴に要る列に絞る
        application: {
          select: {
            id: true,
            status: true,
            hiredAt: true,
            job: { select: { title: true } },
            user: { select: { name: true } },
          },
        },
      },
    }),
    prisma.billingEvent.count({ where: { companyId } }),
    prisma.billingEvent.groupBy({
      by: ["status"],
      where: { companyId },
      _sum: { amount: true },
      _count: true,
    }),
  ])

  return Response.json({ events, total, page, perPage, summary })
}
