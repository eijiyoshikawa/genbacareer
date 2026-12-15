import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

/**
 * 面接予定の Google カレンダー同期。
 *
 * 回帰テスト: 面接情報を短い間に 2 回保存すると 2 つの同期が並行して走り、どちらも
 * 「予定はまだ無い」と読んで予定を 2 つ作っていた (求職者に招待が 2 通届き、片方の
 * 予定は ID が上書きされて以後の変更・削除が届かなくなる)。
 */

type Row = {
  id: string
  companyId: string | null
  status: string
  interviewAt: Date | null
  interviewVenue: string | null
  interviewUrl: string | null
  googleCalendarEventId: string | null
}

const APP_ID = "app-1"
const COMPANY_ID = "company-1"

const state = vi.hoisted(() => ({
  row: null as Row | null,
  /** Google 側に存在する予定 (ID → 開始時刻) */
  events: new Map<string, string>(),
  nextEventNo: 1,
  /** createCalendarEvent が解決する前に差し込む処理 (並行実行の再現用) */
  beforeCreateResolves: null as null | (() => Promise<void>),
  createShouldFail: false,
  userStatus: "active",
  userPrefs: null as unknown,
  email: "taro@example.com" as string | null,
}))

vi.mock("@/lib/db", () => ({
  prisma: {
    application: {
      findUnique: vi.fn(async () =>
        state.row
          ? {
              ...state.row,
              user: {
                name: "山田 太郎",
                email: state.email,
                status: state.userStatus,
                notificationPrefs: state.userPrefs,
              },
              job: { title: "型枠大工" },
              company: { name: "テスト建設" },
            }
          : null
      ),
      // 無条件の上書き (修正前のコードが使っていた書き方。後から書いた方が勝つ)
      update: vi.fn(
        async ({ data }: { data: { googleCalendarEventId: string | null } }) => {
          if (state.row) state.row.googleCalendarEventId = data.googleCalendarEventId
          return state.row
        }
      ),
      // 本物と同じく「いまの値が条件に合うときだけ書く」を 1 操作で判定する
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string; googleCalendarEventId: string | null }
          data: { googleCalendarEventId: string | null }
        }) => {
          if (!state.row || state.row.id !== where.id) return { count: 0 }
          if (state.row.googleCalendarEventId !== where.googleCalendarEventId) return { count: 0 }
          state.row.googleCalendarEventId = data.googleCalendarEventId
          return { count: 1 }
        }
      ),
    },
  },
}))

vi.mock("@/lib/google-calendar", () => ({
  isCompanyCalendarConnected: vi.fn(async () => ({ connected: true })),
  createCalendarEvent: vi.fn(async (_companyId: string, input: { startIso: string }) => {
    if (state.createShouldFail) throw new Error("Calendar createEvent failed: 500")
    const hook = state.beforeCreateResolves
    state.beforeCreateResolves = null
    state.userStatus = "active"
    state.userPrefs = null
    if (hook) await hook()
    const id = `event${state.nextEventNo++}`
    state.events.set(id, input.startIso)
    return id
  }),
  updateCalendarEvent: vi.fn(async (_companyId: string, eventId: string, input: { startIso: string }) => {
    if (!state.events.has(eventId)) return false
    state.events.set(eventId, input.startIso)
    return true
  }),
  deleteCalendarEvent: vi.fn(async (_companyId: string, eventId: string) => {
    state.events.delete(eventId)
  }),
}))

import { syncApplicationToCalendar } from "@/lib/application-calendar-sync"
import {
  createCalendarEvent,
  deleteCalendarEvent,
  updateCalendarEvent,
} from "@/lib/google-calendar"

const FIRST = new Date("2026-12-10T01:00:00.000Z")
const SECOND = new Date("2026-12-11T05:00:00.000Z")

function setRow(overrides: Partial<Row> = {}) {
  state.row = {
    id: APP_ID,
    companyId: COMPANY_ID,
    status: "interview",
    interviewAt: FIRST,
    interviewVenue: null,
    interviewUrl: null,
    googleCalendarEventId: null,
    ...overrides,
  }
}

describe("syncApplicationToCalendar", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.events.clear()
    state.nextEventNo = 1
    state.beforeCreateResolves = null
    state.createShouldFail = false
    state.email = "taro@example.com"
    setRow()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("不採用・取り消しになった応募は、面接日時が残っていても予定を消す", async () => {
    await syncApplicationToCalendar(APP_ID)
    expect(state.events.size).toBe(1)

    for (const status of ["rejected", "withdrawn"]) {
      setRow({ status, googleCalendarEventId: "event1" })
      state.events.set("event1", FIRST.toISOString())
      await syncApplicationToCalendar(APP_ID)
      expect(deleteCalendarEvent).toHaveBeenCalled()
      expect(state.events.size).toBe(0)
    }
  })

  it("LINE ログインの仮アドレスは招待の宛先に入れない", async () => {
    state.email = "line_abc@line.local"
    await syncApplicationToCalendar(APP_ID)
    const input = vi.mocked(createCalendarEvent).mock.calls[0][1] as { attendees?: string[]; description: string }
    expect(input.attendees).toBeUndefined()
    expect(input.description).not.toContain("line.local")
  })

  it("予定が無ければ作って ID を保存する", async () => {
    await syncApplicationToCalendar(APP_ID)

    expect(createCalendarEvent).toHaveBeenCalledTimes(1)
    expect(state.row?.googleCalendarEventId).toBe("event1")
    expect(state.events.get("event1")).toBe(FIRST.toISOString())
  })

  it("同時に 2 回呼ばれても、予定は 1 つしか作らない", async () => {
    await Promise.all([
      syncApplicationToCalendar(APP_ID),
      syncApplicationToCalendar(APP_ID),
    ])

    expect(createCalendarEvent).toHaveBeenCalledTimes(1)
    expect(state.events.size).toBe(1)
    expect(state.row?.googleCalendarEventId).toBe("event1")
  })

  it("作成中に日時が変更されたら、作成後に最新の日時へ合わせ直す", async () => {
    state.beforeCreateResolves = async () => {
      // 1 回目の作成が終わる前に、企業が日時を変えて保存 → 2 回目の同期が走る
      state.row!.interviewAt = SECOND
      await syncApplicationToCalendar(APP_ID)
    }

    await syncApplicationToCalendar(APP_ID)

    expect(createCalendarEvent).toHaveBeenCalledTimes(1)
    expect(state.events.size).toBe(1)
    expect(state.events.get("event1")).toBe(SECOND.toISOString())
    expect(state.row?.googleCalendarEventId).toBe("event1")
  })

  it("作成中に面接が取り消されたら、作成後に予定を削除する", async () => {
    state.beforeCreateResolves = async () => {
      state.row!.interviewAt = null
      await syncApplicationToCalendar(APP_ID)
    }

    await syncApplicationToCalendar(APP_ID)

    expect(state.events.size).toBe(0)
    expect(state.row?.googleCalendarEventId).toBeNull()
  })

  it("作成に失敗したら「作成中」の印を外し、次の保存で作り直せる", async () => {
    state.createShouldFail = true
    await syncApplicationToCalendar(APP_ID)
    expect(state.row?.googleCalendarEventId).toBeNull()

    state.createShouldFail = false
    await syncApplicationToCalendar(APP_ID)
    expect(state.row?.googleCalendarEventId).toBe("event1")
  })

  it("作成が途中で止まって残った古い印は引き継いで作り直す", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-12-04T00:10:00Z"))
    const staleClaim = `creating:${new Date("2026-12-04T00:00:00Z").getTime()}`
    setRow({ googleCalendarEventId: staleClaim })

    await syncApplicationToCalendar(APP_ID)

    expect(createCalendarEvent).toHaveBeenCalledTimes(1)
    expect(state.row?.googleCalendarEventId).toBe("event1")
  })

  it("新しい印 (別の同期が作成中) があるときは作らない", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-12-04T00:00:30Z"))
    const freshClaim = `creating:${new Date("2026-12-04T00:00:00Z").getTime()}`
    setRow({ googleCalendarEventId: freshClaim })

    await syncApplicationToCalendar(APP_ID)

    expect(createCalendarEvent).not.toHaveBeenCalled()
    expect(state.row?.googleCalendarEventId).toBe(freshClaim)
  })

  it("予定がすでにあれば更新するだけで、新しく作らない", async () => {
    state.events.set("existing", FIRST.toISOString())
    setRow({ googleCalendarEventId: "existing", interviewAt: SECOND })

    await syncApplicationToCalendar(APP_ID)

    expect(updateCalendarEvent).toHaveBeenCalledTimes(1)
    expect(createCalendarEvent).not.toHaveBeenCalled()
    expect(state.events.get("existing")).toBe(SECOND.toISOString())
  })

  it("Google 側で予定が消えていたら作り直す", async () => {
    setRow({ googleCalendarEventId: "gone" })

    await syncApplicationToCalendar(APP_ID)

    expect(createCalendarEvent).toHaveBeenCalledTimes(1)
    expect(state.row?.googleCalendarEventId).toBe("event1")
  })

  it("面接日時を消したら予定を削除して ID を外す", async () => {
    state.events.set("existing", FIRST.toISOString())
    setRow({ googleCalendarEventId: "existing", interviewAt: null })

    await syncApplicationToCalendar(APP_ID)

    expect(deleteCalendarEvent).toHaveBeenCalledWith(COMPANY_ID, "existing")
    expect(state.row?.googleCalendarEventId).toBeNull()
  })

  it("面接日時が無く古い印だけ残っている場合は、Google を呼ばずに印を片付ける", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-12-04T00:10:00Z"))
    setRow({
      interviewAt: null,
      googleCalendarEventId: `creating:${new Date("2026-12-04T00:00:00Z").getTime()}`,
    })

    await syncApplicationToCalendar(APP_ID)

    expect(deleteCalendarEvent).not.toHaveBeenCalled()
    expect(state.row?.googleCalendarEventId).toBeNull()
  })

  it("不採用・辞退になった応募は、面接日時が残っていても予定を取り消す", async () => {
    for (const status of ["rejected", "withdrawn"]) {
      state.events.clear()
      state.events.set("event-x", FIRST.toISOString())
      setRow({ status, googleCalendarEventId: "event-x" })
      await syncApplicationToCalendar(APP_ID)
      expect(state.events.has("event-x")).toBe(false)
      expect(state.row?.googleCalendarEventId).toBeNull()
    }
    expect(createCalendarEvent).not.toHaveBeenCalled()
  })

  it("退会済み・メール通知 OFF の求職者は招待しない (企業側の予定だけ作る)", async () => {
    const cases: Array<[string, unknown]> = [
      ["deleted", null],
      ["active", { emailEnabled: false }],
    ]
    for (const [userStatus, prefs] of cases) {
      vi.clearAllMocks()
      state.userStatus = userStatus
      state.userPrefs = prefs
      setRow()
      await syncApplicationToCalendar(APP_ID)
      const input = vi.mocked(createCalendarEvent).mock.calls[0][1] as { attendees?: string[] }
      expect(input.attendees).toBeUndefined()
    }
    vi.clearAllMocks()
    state.userStatus = "active"
    state.userPrefs = null
    setRow()
    await syncApplicationToCalendar(APP_ID)
    const input = vi.mocked(createCalendarEvent).mock.calls[0][1] as { attendees?: string[] }
    expect(input.attendees).toEqual(["taro@example.com"])
  })
})
