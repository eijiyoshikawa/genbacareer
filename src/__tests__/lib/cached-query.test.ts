import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

// Data Cache は素通し (毎回ミス扱い) にして、同時実行の制御だけを確かめる
vi.mock("next/cache", () => ({
  unstable_cache:
    <T,>(fn: () => Promise<T>) =>
    () =>
      fn(),
}))

type Deferred = { promise: Promise<string>; resolve: (v: string) => void }
function deferred(): Deferred {
  let resolve!: (v: string) => void
  const promise = new Promise<string>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe("cachedQuery", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("records pool exhaustion so optional DB work backs off", async () => {
    const { cachedQuery } = await import("@/lib/cached-query")
    const { isDbUnderPressure } = await import("@/lib/db")
    expect(isDbUnderPressure()).toBe(false)
    const err = new Error(
      "FATAL: (ECHECKOUTTIMEOUT) unable to check out connection from the pool after 60000ms in Transaction mode"
    )
    await expect(cachedQuery(["exhausted"], 60, () => Promise.reject(err))).rejects.toBe(err)
    expect(isDbUnderPressure()).toBe(true)
  })

  it("does not record ordinary query failures as pressure", async () => {
    const { cachedQuery } = await import("@/lib/cached-query")
    const { isDbUnderPressure } = await import("@/lib/db")
    await expect(
      cachedQuery(["broken"], 60, () => Promise.reject(new Error("syntax error")))
    ).rejects.toThrow("syntax error")
    expect(isDbUnderPressure()).toBe(false)
  })

  it("lets light queries run while heavy queries hold every slot", async () => {
    const { cachedQuery } = await import("@/lib/cached-query")
    const heavy = [deferred(), deferred(), deferred()]
    const pending = heavy.map((d, i) => cachedQuery([`heavy-${i}`], 60, () => d.promise))
    const queued = vi.fn(async () => "queued")
    const q = cachedQuery(["queued"], 60, queued)
    expect(await cachedQuery(["light"], 60, async () => "light", { light: true })).toBe("light")
    expect(queued).not.toHaveBeenCalled()
    heavy.forEach((d) => d.resolve("done"))
    await Promise.all(pending)
    expect(await q).toBe("queued")
  })

  it("still gives up on a light query that never answers", async () => {
    const { cachedQuery, CachedQueryBusyError } = await import("@/lib/cached-query")
    const p = cachedQuery(["stuck"], 60, () => new Promise<string>(() => {}), { light: true })
    const assertion = expect(p).rejects.toBeInstanceOf(CachedQueryBusyError)
    await vi.advanceTimersByTimeAsync(25_000)
    await assertion
  })

  it("shares one execution between concurrent calls with the same key", async () => {
    const { cachedQuery } = await import("@/lib/cached-query")
    const d = deferred()
    const fn = vi.fn(() => d.promise)
    const a = cachedQuery(["k"], 60, fn)
    const b = cachedQuery(["k"], 60, fn)
    d.resolve("ok")
    expect(await a).toBe("ok")
    expect(await b).toBe("ok")
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it("runs at most 3 misses at once and hands the slot to the next waiter", async () => {
    const { cachedQuery } = await import("@/lib/cached-query")
    const ds = [deferred(), deferred(), deferred(), deferred()]
    const fns = ds.map((d) => vi.fn(() => d.promise))
    const results = fns.map((fn, i) => cachedQuery([`k${i}`], 60, fn))
    await vi.advanceTimersByTimeAsync(0)
    expect(fns.map((f) => f.mock.calls.length)).toEqual([1, 1, 1, 0])

    ds[0].resolve("a")
    await vi.advanceTimersByTimeAsync(0)
    expect(fns[3]).toHaveBeenCalledTimes(1)

    ds[1].resolve("b")
    ds[2].resolve("c")
    ds[3].resolve("d")
    expect(await Promise.all(results)).toEqual(["a", "b", "c", "d"])
  })

  it("gives up instead of waiting forever when every slot is stuck", async () => {
    const { cachedQuery, CachedQueryBusyError } = await import("@/lib/cached-query")
    const stuck = [deferred(), deferred(), deferred()]
    const holders = stuck.map((d, i) => cachedQuery([`stuck${i}`], 60, () => d.promise))
    await vi.advanceTimersByTimeAsync(0)

    const fn = vi.fn(async () => "never")
    const waiting = cachedQuery(["waiting"], 60, fn)
    const outcome = waiting.then(
      () => "resolved",
      (e: unknown) => e
    )
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await outcome).toBeInstanceOf(CachedQueryBusyError)
    expect(fn).not.toHaveBeenCalled()

    // 諦めた待機者は列から抜けている: 枠が空いたあとは通常どおり実行できる
    stuck.forEach((d) => d.resolve("done"))
    await Promise.all(holders)
    const later = vi.fn(async () => "later")
    expect(await cachedQuery(["later"], 60, later)).toBe("later")
    expect(later).toHaveBeenCalledTimes(1)
  })

  it("keeps the function alive while a stale entry is refreshed in the background", async () => {
    // 期限切れ: 古い値をすぐ返し、再取得は裏で走らせる (unstable_cache の挙動)
    vi.doMock("next/cache", () => ({
      unstable_cache:
        <T,>(fn: () => Promise<T>) =>
        async () => {
          void fn()
          return "stale"
        },
    }))
    const held: Promise<unknown>[] = []
    vi.doMock("next/server", () => ({
      after: (task: Promise<unknown>) => {
        held.push(task)
      },
    }))
    try {
      const { cachedQuery } = await import("@/lib/cached-query")
      const d = deferred()
      expect(await cachedQuery(["stale"], 60, () => d.promise)).toBe("stale")
      expect(held).toHaveLength(1)

      let released = false
      void held[0].then(() => {
        released = true
      })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(released).toBe(false)

      // クエリが終わっても、キャッシュへの書き戻しの猶予ぶんは生かしておく
      d.resolve("fresh")
      await vi.advanceTimersByTimeAsync(1_000)
      expect(released).toBe(false)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(released).toBe(true)
    } finally {
      vi.doUnmock("next/cache")
      vi.doUnmock("next/server")
    }
  })

  it("does not hold the function for a plain cache miss", async () => {
    const after = vi.fn()
    vi.doMock("next/server", () => ({ after }))
    try {
      const { cachedQuery } = await import("@/lib/cached-query")
      expect(await cachedQuery(["miss"], 60, async () => "value")).toBe("value")
      expect(after).not.toHaveBeenCalled()
    } finally {
      vi.doUnmock("next/server")
    }
  })
})
