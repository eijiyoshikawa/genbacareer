import { describe, it, expect, vi } from "vitest"

vi.mock("@prisma/client", () => ({
  PrismaClient: class {},
}))

import {
  isDbUnderPressure,
  isPoolExhaustionError,
  markDbPressure,
  noteDbError,
  withDbRetry,
} from "@/lib/db"

describe("isPoolExhaustionError", () => {
  it("detects Prisma pool timeouts by code", () => {
    expect(isPoolExhaustionError({ code: "P2024" })).toBe(true)
  })

  it("detects Supabase pooler checkout failures by message", () => {
    expect(
      isPoolExhaustionError(
        new Error(
          "Error in connector: Error querying the database: FATAL: (ECHECKOUTTIMEOUT) unable to check out connection from the pool after 60000ms in Transaction mode"
        )
      )
    ).toBe(true)
    expect(
      isPoolExhaustionError(
        new Error("FATAL: (ECHECKOUTRETRIES) failed to check out a connection after multiple retries")
      )
    ).toBe(true)
  })

  it("detects the pooler client connection limit (EMAXCONN)", () => {
    expect(
      isPoolExhaustionError(
        new Error("Error querying the database: FATAL: (EMAXCONN) max client connections reached, limit: 400")
      )
    ).toBe(true)
  })

  it("does not treat ordinary query errors as exhaustion", () => {
    expect(isPoolExhaustionError(new Error("function similarity(text, text) does not exist"))).toBe(false)
    expect(isPoolExhaustionError({ code: "P2022" })).toBe(false)
    expect(isPoolExhaustionError(null)).toBe(false)
  })
})

describe("db pressure window", () => {
  it("is on right after an exhaustion error and off once the window passes", () => {
    const t0 = 1_000_000
    expect(isDbUnderPressure(t0)).toBe(false)
    markDbPressure(t0)
    expect(isDbUnderPressure(t0 + 1_000)).toBe(true)
    expect(isDbUnderPressure(t0 + 31_000)).toBe(false)
  })

  it("noteDbError only records exhaustion errors", () => {
    expect(noteDbError(new Error("permission denied"))).toBe(false)
    expect(noteDbError({ code: "P2024" })).toBe(true)
    expect(isDbUnderPressure()).toBe(true)
  })
})

describe("withDbRetry", () => {
  const initError = (message: string) =>
    Object.assign(new Error(message), { name: "PrismaClientInitializationError" })

  it("does not retry while connections are exhausted, and records the pressure", async () => {
    const fn = vi.fn().mockRejectedValue(initError("FATAL: (EMAXCONN) max client connections reached, limit: 400"))
    await expect(withDbRetry(fn, { delayMs: 0 })).rejects.toThrow("EMAXCONN")
    expect(fn).toHaveBeenCalledTimes(1)
    expect(isDbUnderPressure()).toBe(true)
  })

  it("still retries a momentary connection failure once", async () => {
    const fn = vi.fn().mockRejectedValueOnce(initError("Can't reach database server")).mockResolvedValue("ok")
    await expect(withDbRetry(fn, { delayMs: 0 })).resolves.toBe("ok")
    expect(fn).toHaveBeenCalledTimes(2)
  })
})
