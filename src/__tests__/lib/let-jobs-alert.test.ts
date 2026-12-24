// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  ALERT_REPEAT_INTERVAL_MS,
  INITIAL_ALERT_STATE,
  alertRecipients,
  buildFailureMessage,
  classifyLetImport,
  decideLetAlert,
  deliverLetAlert,
  describeImportError,
  parseAlertState,
  serializeAlertState,
  trackLetImportRun,
  type LetAlertState,
  type LetImportOutcome,
} from "@/lib/let-jobs/alert"
import { externalSendMode } from "@/lib/external-send"
import type { LetImportStats } from "@/lib/let-jobs/import"

const HOUR = 60 * 60 * 1000
const T0 = new Date("2026-12-09T00:20:00.000Z")
const at = (hours: number) => new Date(T0.getTime() + hours * HOUR)
const FAIL: LetImportOutcome = { ok: false, reason: "人事システムから求人を取得できませんでした (HTTP 401)" }
const OK: LetImportOutcome = { ok: true }

const stats = (over: Partial<Extract<LetImportStats, { configured: true }>> = {}): LetImportStats => ({
  configured: true,
  fetched: 5,
  invalid: 0,
  skipped: { no_title: 0, no_prefecture: 0, not_construction: 1 },
  created: 1,
  updated: 0,
  unchanged: 4,
  closed: 0,
  failed: 0,
  ...over,
})

/** 結果を順に流して、各回のお知らせの種類を返す */
function runSequence(outcomes: [LetImportOutcome, Date][], start: LetAlertState = INITIAL_ALERT_STATE) {
  let state = start
  return outcomes.map(([o, now]) => {
    const r = decideLetAlert(state, o, now)
    state = r.next
    return r.action
  })
}

describe("classifyLetImport", () => {
  it("鍵が未設定なら判定しない", () => {
    expect(classifyLetImport({ stats: { configured: false } })).toBeNull()
  })
  it("例外・保存失敗・0 件は失敗、それ以外は成功", () => {
    expect(classifyLetImport({ error: new Error("人事システムの応答の形が想定と違います") })).toEqual({
      ok: false,
      reason: "人事システムの応答の形が想定と違います",
    })
    expect(classifyLetImport({ stats: stats({ failed: 2 }) })).toEqual({
      ok: false,
      reason: "求人 2 件をゲンバキャリアに保存できませんでした",
    })
    expect(classifyLetImport({ stats: stats({ fetched: 0 }) })?.ok).toBe(false)
    // 読めない行があると掲載終了を止めているので、失敗として数える
    expect(classifyLetImport({ stats: stats({ invalid: 1 }) })?.ok).toBe(false)
    // 届いた行がすべて掲載対象外 (表記の変更など) も失敗として数える
    expect(
      classifyLetImport({ stats: stats({ fetched: 2, skipped: { no_title: 0, no_prefecture: 2, not_construction: 0 } }) })?.ok
    ).toBe(false)
    expect(classifyLetImport({ stats: stats() })).toEqual({ ok: true })
  })
})

describe("describeImportError", () => {
  it("生のエラー文 (接続先など) は出さず、日本語の理由にする", () => {
    const prismaErr = new Error("Can't reach database server at `db.example.internal:5432` password=xyz")
    const text = describeImportError(prismaErr)
    expect(text).not.toContain("example.internal")
    expect(text).not.toContain("password")
    expect(describeImportError(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }))).toBe(
      "人事システムの応答が時間内に返ってきませんでした"
    )
    expect(describeImportError(new TypeError("fetch failed"))).toBe("人事システムに接続できませんでした")
  })
})

describe("decideLetAlert", () => {
  it("1〜2 回の失敗では知らせず、3 回続けたら知らせる", () => {
    expect(runSequence([[FAIL, at(0)], [FAIL, at(1)], [FAIL, at(2)]])).toEqual(["none", "none", "alert"])
  })

  it("途中で成功すると数え直す (単発の失敗では知らせない)", () => {
    expect(
      runSequence([[FAIL, at(0)], [FAIL, at(1)], [OK, at(2)], [FAIL, at(3)], [FAIL, at(4)]])
    ).toEqual(["none", "none", "none", "none", "none"])
  })

  it("失敗が続く間は 24 時間に 1 回だけ知らせる", () => {
    const seq: [LetImportOutcome, Date][] = []
    for (let h = 0; h <= 27; h++) seq.push([FAIL, at(h)])
    const actions = runSequence(seq)
    const alertHours = actions.flatMap((a, h) => (a === "alert" ? [h] : []))
    // 3 回目 (2 時間後) と、その 24 時間後 (26 時間後)
    expect(alertHours).toEqual([2, 26])
    expect(ALERT_REPEAT_INTERVAL_MS).toBe(24 * HOUR)
  })

  it("知らせたあとに成功したら「元に戻りました」を 1 回だけ出す", () => {
    expect(runSequence([[FAIL, at(0)], [FAIL, at(1)], [FAIL, at(2)], [OK, at(3)], [OK, at(4)]])).toEqual([
      "none",
      "none",
      "alert",
      "recovered",
      "none",
    ])
  })

  it("知らせていなければ、成功しても「元に戻りました」は出さない", () => {
    expect(runSequence([[FAIL, at(0)], [OK, at(1)]])).toEqual(["none", "none"])
  })

  it("成功した時刻を覚え、失敗の間は保つ", () => {
    const a = decideLetAlert(INITIAL_ALERT_STATE, OK, at(0)).next
    const b = decideLetAlert(a, FAIL, at(1)).next
    expect(b.lastSuccessAt).toEqual(at(0))
    expect(b.consecutiveFailures).toBe(1)
  })
})

describe("保存の形 (crawler_sync_checkpoints.last_cursor)", () => {
  it("書いて読むと同じ状態に戻る。200 文字に収まる", () => {
    const state: LetAlertState = {
      consecutiveFailures: 123,
      lastSuccessAt: at(0),
      alertSentAt: at(5),
      alerting: true,
      lastRunAt: at(6),
    }
    const row = serializeAlertState(state)
    expect(row.lastCursor!.length).toBeLessThanOrEqual(200)
    expect(parseAlertState(row)).toEqual(state)
  })
  it("一度も成功していなければ 1970 年で保存し、読むと null", () => {
    const row = serializeAlertState({ ...INITIAL_ALERT_STATE, consecutiveFailures: 1 })
    expect(row.lastSyncedAt.getTime()).toBe(0)
    expect(parseAlertState(row).lastSuccessAt).toBeNull()
  })
  it("壊れた値でも落ちない", () => {
    expect(parseAlertState({ lastSyncedAt: at(0), lastCursor: "{not json" })).toMatchObject({
      consecutiveFailures: 0,
      alerting: false,
    })
  })
})

describe("文面", () => {
  it("回数と理由を入れ、鍵などは入れない", () => {
    const msg = buildFailureMessage({ ...INITIAL_ALERT_STATE, consecutiveFailures: 3, lastSuccessAt: at(0) }, FAIL.ok ? "" : FAIL.reason)
    expect(msg.text).toContain("ゲンバキャリアの紹介求人の取り込みが3回続けて失敗しています（理由: 人事システムから求人を取得できませんでした (HTTP 401)）")
    expect(msg.text).toContain("人事システム側の公開設定や鍵を確認してください")
    expect(msg.text).toContain("2026年12月9日 09:20")
  })
})

describe("externalSendMode", () => {
  it("KILL_SWITCH を DRY_RUN より優先する", () => {
    expect(externalSendMode({})).toBe("send")
    expect(externalSendMode({ DRY_RUN: "1" })).toBe("dry_run")
    expect(externalSendMode({ KILL_SWITCH: "1", DRY_RUN: "1" })).toBe("killed")
    expect(externalSendMode({ KILL_SWITCH: "true" })).toBe("killed")
    expect(externalSendMode({ DRY_RUN: "0" })).toBe("send")
  })
})

describe("deliverLetAlert", () => {
  const message = { subject: "件名", text: "本文" }
  const sendEmailImpl = vi.fn()
  const fetchImpl = vi.fn()
  const baseEnv = {
    LET_JOBS_ALERT_EMAILS: "a@example.com, b@example.com",
    LET_JOBS_ALERT_SLACK_WEBHOOK: "https://hooks.slack.test/xxx",
  }

  beforeEach(() => {
    sendEmailImpl.mockReset().mockResolvedValue({ success: true })
    fetchImpl.mockReset().mockResolvedValue(new Response("ok", { status: 200 }))
    vi.spyOn(console, "info").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  it("通常はメール (宛先ごと) と Slack に送る", async () => {
    const r = await deliverLetAlert(message, baseEnv, { sendEmailImpl, fetchImpl })
    expect(r).toEqual({ mode: "send", emails: 2, slack: true })
    expect(sendEmailImpl).toHaveBeenCalledTimes(2)
    expect(sendEmailImpl.mock.calls[0][0]).toMatchObject({ to: "a@example.com", subject: "件名", text: "本文" })
    expect(fetchImpl).toHaveBeenCalledWith("https://hooks.slack.test/xxx", expect.objectContaining({ method: "POST" }))
  })

  it("DRY_RUN=1 ならログだけで何も送らない", async () => {
    const r = await deliverLetAlert(message, { ...baseEnv, DRY_RUN: "1" }, { sendEmailImpl, fetchImpl })
    expect(r.mode).toBe("dry_run")
    expect(sendEmailImpl).not.toHaveBeenCalled()
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(console.info).toHaveBeenCalled()
    // Webhook の URL はログに出さない
    expect(String(vi.mocked(console.info).mock.calls[0][0])).not.toContain("hooks.slack.test")
  })

  it("KILL_SWITCH=1 なら何も送らない", async () => {
    const r = await deliverLetAlert(message, { ...baseEnv, KILL_SWITCH: "1" }, { sendEmailImpl, fetchImpl })
    expect(r).toEqual({ mode: "killed", emails: 0, slack: false })
    expect(sendEmailImpl).not.toHaveBeenCalled()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("Slack が未設定ならメールだけ。宛先が未設定なら ADMIN_EMAIL に送る", async () => {
    const r = await deliverLetAlert(message, { ADMIN_EMAIL: "admin@example.com" }, { sendEmailImpl, fetchImpl })
    expect(r).toEqual({ mode: "send", emails: 1, slack: false })
    expect(sendEmailImpl.mock.calls[0][0].to).toBe("admin@example.com")
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("宛先の書き方がおかしいものは除く", () => {
    expect(alertRecipients({ LET_JOBS_ALERT_EMAILS: "x@example.com,,not-an-email, y@example.com " })).toEqual([
      "x@example.com",
      "y@example.com",
    ])
  })
})

describe("trackLetImportRun", () => {
  function fakeDb(initial: { lastSyncedAt: Date; lastCursor: string | null } | null) {
    let row = initial
    const db = {
      crawlerSyncCheckpoint: {
        findUnique: vi.fn(async () => row),
        upsert: vi.fn(async (args: { create: { lastSyncedAt: Date; lastCursor: string | null }; update: { lastSyncedAt: Date; lastCursor: string | null } }) => {
          row = row ? { ...row, ...args.update } : { ...args.create }
          return row
        }),
      },
    }
    return db
  }
  const env = { LET_JOBS_ALERT_EMAILS: "ops@example.com" }

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  it("3 回続けて失敗したらメールを 1 通送り、成功したら「元に戻りました」を送る", async () => {
    const db = fakeDb(null)
    const sendEmailImpl = vi.fn().mockResolvedValue({ success: true })
    const err = { error: new Error("人事システムから求人を取得できませんでした (HTTP 500)") }
    for (let h = 0; h < 3; h++) {
      await trackLetImportRun(db as never, err, { now: at(h), env, sendEmailImpl })
    }
    expect(sendEmailImpl).toHaveBeenCalledTimes(1)
    expect(sendEmailImpl.mock.calls[0][0].text).toContain("3回続けて失敗")

    const r = await trackLetImportRun(db as never, { stats: stats() }, { now: at(3), env, sendEmailImpl })
    expect(r).toMatchObject({ tracked: true, action: "recovered" })
    expect(sendEmailImpl).toHaveBeenCalledTimes(2)
    expect(sendEmailImpl.mock.calls[1][0].subject).toContain("元に戻りました")
  })

  it("鍵が未設定なら状態を書かない", async () => {
    const db = fakeDb(null)
    const r = await trackLetImportRun(db as never, { stats: { configured: false } }, { now: at(0), env })
    expect(r).toEqual({ tracked: false })
    expect(db.crawlerSyncCheckpoint.upsert).not.toHaveBeenCalled()
  })

  it("累計の件数を足し込む", async () => {
    const db = fakeDb({ lastSyncedAt: at(-1), lastCursor: null })
    await trackLetImportRun(db as never, { stats: stats({ created: 2, updated: 3 }) }, { now: at(0), env })
    const args = db.crawlerSyncCheckpoint.upsert.mock.calls[0][0] as unknown as { update: Record<string, unknown> }
    expect(args.update.totalImported).toEqual({ increment: 2 })
    expect(args.update.totalUpdated).toEqual({ increment: 3 })
    expect(args.update.totalSkipped).toEqual({ increment: 1 })
    expect(args.update.totalErrors).toEqual({ increment: 0 })
  })
})
