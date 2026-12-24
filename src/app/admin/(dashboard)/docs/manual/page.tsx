import { requireAdminPage } from "@/lib/admin-page-auth"
import Link from "next/link"
import type { Metadata } from "next"
import { ArrowLeft, LifeBuoy, ListChecks, Monitor } from "lucide-react"
import {
  ADMIN_ERRORS,
  UNKNOWN_ADMIN_ERROR,
  getAdminError,
  type AdminErrorEntry,
} from "@/lib/admin-errors"
import { MANUAL_SCREENS, type ManualScreen } from "./screens"

export const metadata: Metadata = {
  title: "管理画面マニュアル",
  robots: { index: false, follow: false },
}

/** 見出しへ飛んだときにページ上部に隠れないようにする */
const ANCHOR = "scroll-mt-6"

export default async function AdminManualPage() {
  await requireAdminPage()
  return (
    <article className="max-w-3xl text-gray-800">
      <Link
        href="/admin/docs"
        className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-primary-600"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        ドキュメント一覧に戻る
      </Link>

      <header className="mt-3 mb-6">
        <h1 className="text-2xl font-extrabold text-gray-900">管理画面マニュアル</h1>
        <p className="mt-2 text-sm leading-relaxed text-gray-600">
          ゲンバキャリア管理画面の、画面ごとの使い方とエラーが出たときの直し方です。
          エラーの案内にある「マニュアルの該当箇所 ›」を押すと、このページの該当する所が開きます。
        </p>
      </header>

      <Toc />
      <ScreensSection />
      <ErrorsSection />
      <HelpSection />
    </article>
  )
}

function Toc() {
  return (
    <nav className="mb-8 border bg-white p-4 text-sm">
      <p className="mb-2 text-xs font-bold text-gray-700">目次</p>
      <ol className="space-y-1">
        <li>
          <a href="#screens" className="text-primary-700 hover:underline">
            1. 画面ごとの使い方
          </a>
          <ul className="mt-1 ml-4 grid gap-x-4 gap-y-1 sm:grid-cols-2">
            {MANUAL_SCREENS.map((s) => (
              <li key={s.id}>
                <a href={`#screen-${s.id}`} className="text-gray-600 hover:underline">
                  {s.name}
                </a>
              </li>
            ))}
          </ul>
        </li>
        <li>
          <a href="#errors" className="text-primary-700 hover:underline">
            2. エラー一覧
          </a>
        </li>
        <li>
          <a href={`#${UNKNOWN_ADMIN_ERROR.anchor}`} className="text-primary-700 hover:underline">
            3. 困ったとき（原因が分からないとき）
          </a>
        </li>
      </ol>
    </nav>
  )
}

function ScreensSection() {
  return (
    <section id="screens" className={`mb-10 ${ANCHOR}`}>
      <h2 className="flex items-center gap-2 text-lg font-bold text-gray-900">
        <Monitor className="h-5 w-5 text-primary-600" />
        1. 画面ごとの使い方
      </h2>
      <div className="mt-4 space-y-4">
        {MANUAL_SCREENS.map((s) => (
          <ScreenCard key={s.id} screen={s} />
        ))}
      </div>
    </section>
  )
}

function ScreenCard({ screen: s }: { screen: ManualScreen }) {
  return (
    <div id={`screen-${s.id}`} className={`border bg-white p-4 ${ANCHOR}`}>
      <h3 className="text-base font-bold text-gray-900">{s.name}</h3>
      <p className="mt-0.5 text-xs text-gray-500">
        場所：
        <Link href={s.href} className="break-all text-primary-700 hover:underline">
          {s.href}
        </Link>
      </p>
      <p className="mt-2 text-sm leading-relaxed">{s.purpose}</p>
      <p className="mt-3 text-xs font-bold text-gray-700">手順</p>
      <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm leading-relaxed">
        {s.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {s.notes && s.notes.length > 0 && (
        <>
          <p className="mt-3 text-xs font-bold text-gray-700">注意</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-sm leading-relaxed">
            {s.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </>
      )}
      {s.errors && s.errors.length > 0 && (
        <p className="mt-3 text-xs leading-relaxed text-gray-600">
          よく出るエラー：
          {s.errors.map((code, i) => {
            const e = getAdminError(code)
            return (
              <span key={code}>
                {i > 0 && "／"}
                <a href={`#${e.anchor}`} className="text-primary-700 hover:underline">
                  {e.title}
                </a>
              </span>
            )
          })}
        </p>
      )}
    </div>
  )
}

function ErrorsSection() {
  return (
    <section id="errors" className={`mb-10 ${ANCHOR}`}>
      <h2 className="flex items-center gap-2 text-lg font-bold text-gray-900">
        <ListChecks className="h-5 w-5 text-primary-600" />
        2. エラー一覧
      </h2>
      <p className="mt-1 text-sm text-gray-600">
        「だれが直すか」が「開発」のものは、自分で直そうとせず開発担当に連絡してください。
      </p>
      <div className="mt-4 space-y-3">
        {ADMIN_ERRORS.map((e) => (
          <ErrorCard key={e.code} entry={e} />
        ))}
      </div>
    </section>
  )
}

const WHO_STYLE: Record<AdminErrorEntry["who"], string> = {
  担当者: "bg-emerald-50 text-emerald-700 border-emerald-200",
  管理者: "bg-amber-50 text-amber-800 border-amber-200",
  開発: "bg-sky-50 text-sky-800 border-sky-200",
}

function ErrorCard({ entry: e }: { entry: AdminErrorEntry }) {
  return (
    <div id={e.anchor} className={`border bg-white p-4 target:border-primary-400 target:bg-primary-50 ${ANCHOR}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 text-base font-bold text-gray-900">{e.title}</h3>
        <span className={`border px-1.5 py-0.5 text-[11px] font-bold ${WHO_STYLE[e.who]}`}>
          だれが直すか：{e.who}
        </span>
      </div>
      <dl className="mt-2 space-y-1.5 text-sm leading-relaxed">
        <div>
          <dt className="font-bold text-gray-700">何が起きたか</dt>
          <dd>{e.cause}</dd>
        </div>
        <div>
          <dt className="font-bold text-gray-700">直し方</dt>
          <dd>{e.fix}</dd>
        </div>
      </dl>
    </div>
  )
}

function HelpSection() {
  const e = UNKNOWN_ADMIN_ERROR
  return (
    <section
      id={e.anchor}
      className={`border bg-white p-4 target:border-primary-400 target:bg-primary-50 ${ANCHOR}`}
    >
      <h2 className="flex items-center gap-2 text-lg font-bold text-gray-900">
        <LifeBuoy className="h-5 w-5 text-primary-600" />
        3. 困ったとき（原因が分からないとき）
      </h2>
      <p className="mt-2 text-sm leading-relaxed">
        エラー一覧に当てはまらないとき、直し方を試しても直らないときは、次の手順で開発担当に連絡してください。
      </p>
      <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm leading-relaxed">
        <li>画面を再読み込みして、もう一度だけ同じ操作をしてみる</li>
        <li>
          直らなければ、次の 4 つを開発担当に送る
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            <li>起きた日時（だいたいでよい）</li>
            <li>開いていた画面の URL と、押したボタン</li>
            <li>エラーの案内に出ている「元のエラー文」と「問い合わせ番号」（あれば）</li>
            <li>画面の写真（応募者の名前・電話番号などが写っていたら隠す）</li>
          </ul>
        </li>
        <li>パスワードや鍵は送らない（開発担当が聞くこともありません）</li>
      </ol>
    </section>
  )
}
