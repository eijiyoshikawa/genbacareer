import { describe, expect, it } from "vitest"
import { isCronAuthorized } from "@/lib/cron-auth"

function req(auth?: string) {
  return new Request("https://example.com/api/cron/x", {
    headers: auth ? { authorization: auth } : {},
  })
}

describe("isCronAuthorized", () => {
  it("rejects in production when CRON_SECRET is unset (fail-closed)", () => {
    expect(isCronAuthorized(req(), { secret: undefined, nodeEnv: "production" })).toBe(false)
    expect(isCronAuthorized(req("Bearer x"), { secret: "", nodeEnv: "production" })).toBe(false)
  })
  it("allows in development when CRON_SECRET is unset", () => {
    expect(isCronAuthorized(req(), { secret: undefined, nodeEnv: "development" })).toBe(true)
  })
  it("accepts the correct bearer token", () => {
    expect(isCronAuthorized(req("Bearer s3cret"), { secret: "s3cret", nodeEnv: "production" })).toBe(true)
  })
  it("rejects wrong / missing / prefix tokens", () => {
    const env = { secret: "s3cret", nodeEnv: "production" }
    expect(isCronAuthorized(req(), env)).toBe(false)
    expect(isCronAuthorized(req("Bearer s3cre"), env)).toBe(false)
    expect(isCronAuthorized(req("Bearer s3cret2"), env)).toBe(false)
    expect(isCronAuthorized(req("s3cret"), env)).toBe(false)
  })
})
