import { afterEach, describe, expect, it, vi } from "vitest"
import { verifyCronRequest } from "@/lib/cron-auth"

function req(auth?: string) {
  return new Request("https://example.com/api/cron/x", {
    headers: auth ? { authorization: auth } : {},
  })
}

describe("verifyCronRequest", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("accepts the correct bearer token", () => {
    vi.stubEnv("CRON_SECRET", "s3cret")
    expect(verifyCronRequest(req("Bearer s3cret"))).toBeNull()
  })

  it("rejects a wrong or missing token", () => {
    vi.stubEnv("CRON_SECRET", "s3cret")
    expect(verifyCronRequest(req("Bearer nope"))?.status).toBe(401)
    expect(verifyCronRequest(req())?.status).toBe(401)
  })

  it("fails closed in production when CRON_SECRET is unset", () => {
    vi.stubEnv("CRON_SECRET", "")
    vi.stubEnv("NODE_ENV", "production")
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect(verifyCronRequest(req())?.status).toBe(401)
  })

  it("allows unauthenticated calls in development when CRON_SECRET is unset", () => {
    vi.stubEnv("CRON_SECRET", "")
    vi.stubEnv("NODE_ENV", "development")
    expect(verifyCronRequest(req())).toBeNull()
  })
})
