"use client"

import { useEffect, useRef } from "react"

/**
 * 記事の閲覧を 1 回だけ記録するビーコン (POST /api/journal/[slug]/view)。
 * 記事ページは ISR で使い回すため、サーバー側の描画では閲覧数を数えられない。
 */
export function ArticleViewBeacon({ slug }: { slug: string }) {
  const sentSlug = useRef<string | null>(null)

  useEffect(() => {
    if (sentSlug.current === slug) return
    if (navigator.webdriver) return
    sentSlug.current = slug

    const url = `/api/journal/${encodeURIComponent(slug)}/view`
    try {
      if (navigator.sendBeacon?.(url)) return
    } catch {
      // fetch に切り替える
    }
    fetch(url, { method: "POST", keepalive: true }).catch(() => {})
  }, [slug])

  return null
}
