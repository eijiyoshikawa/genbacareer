import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import {
  checkAiSuggestLimit,
  checkCandidateBrowseLimit,
  checkCompanyPasswordChangeLimit,
  checkLineAiReplyLimit,
  checkLineAutoBindLimit,
} from "@/lib/usage-limits"

// カウンタはプロセス内で共有されるため、テストごとに違うキーを使う
let seq = 0
function uniqueId(label: string): string {
  seq += 1
  return `${label}-${seq}-${Math.random().toString(36).slice(2)}`
}

function consume(check: (id: string) => { allowed: boolean }, id: string, times: number): boolean[] {
  return Array.from({ length: times }, () => check(id).allowed)
}

describe("usage-limits", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-12-04T00:00:00Z"))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ["AI 提案 (企業ごと 10 分 30 回)", checkAiSuggestLimit, 30, 10 * 60 * 1000],
    ["LINE の AI 応答 (1 時間 20 回)", checkLineAiReplyLimit, 20, 60 * 60 * 1000],
    ["LINE の自動紐付け (1 時間 5 回)", checkLineAutoBindLimit, 5, 60 * 60 * 1000],
    ["企業のパスワード変更 (15 分 10 回)", checkCompanyPasswordChangeLimit, 10, 15 * 60 * 1000],
    ["求職者一覧の閲覧 (1 時間 200 回)", checkCandidateBrowseLimit, 200, 60 * 60 * 1000],
  ])("%s: 上限までは通し、次で止め、時間が過ぎたら戻る", (_label, check, limit, windowMs) => {
    const id = uniqueId("subject")
    expect(consume(check, id, limit).every(Boolean)).toBe(true)

    const blocked = check(id)
    expect(blocked.allowed).toBe(false)
    expect(blocked.retryAfterSec).toBeGreaterThan(0)

    vi.advanceTimersByTime(windowMs - 1)
    expect(check(id).allowed).toBe(false)

    vi.advanceTimersByTime(1)
    expect(check(id).allowed).toBe(true)
  })

  it("ある利用者が上限に達しても、別の利用者は影響を受けない", () => {
    const heavy = uniqueId("line-user")
    const other = uniqueId("line-user")
    consume(checkLineAiReplyLimit, heavy, 20)
    expect(checkLineAiReplyLimit(heavy).allowed).toBe(false)
    expect(checkLineAiReplyLimit(other).allowed).toBe(true)
  })

  it("用途ごとに別々に数える (AI 応答を使い切っても自動紐付けは通る)", () => {
    const lineUser = uniqueId("line-user")
    consume(checkLineAiReplyLimit, lineUser, 20)
    expect(checkLineAiReplyLimit(lineUser).allowed).toBe(false)
    expect(checkLineAutoBindLimit(lineUser).allowed).toBe(true)
  })
})
