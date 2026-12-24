import { describe, expect, it } from "vitest"
import type { Session } from "next-auth"
import { isSeekerSession } from "@/lib/seeker-session"

const UUID = "123e4567-e89b-42d3-a456-426614174000"
const s = (user: Record<string, unknown> | undefined) =>
  ({ user, expires: "" }) as unknown as Session

describe("isSeekerSession", () => {
  it("求職者セッションは true", () => {
    expect(isSeekerSession(s({ id: UUID, role: "seeker" }))).toBe(true)
  })
  it("role の無い古いトークンでも id が UUID なら true", () => {
    expect(isSeekerSession(s({ id: UUID }))).toBe(true)
  })
  it("企業担当者・運営・未ログインは false", () => {
    expect(isSeekerSession(s({ id: UUID, role: "company_admin" }))).toBe(false)
    expect(isSeekerSession(s({ id: UUID, role: "company_member" }))).toBe(false)
    expect(isSeekerSession(s({ id: "admin", role: "admin" }))).toBe(false)
    expect(isSeekerSession(s(undefined))).toBe(false)
    expect(isSeekerSession(null)).toBe(false)
  })
})
