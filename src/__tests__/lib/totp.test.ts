import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { generateSync } from "otplib"
import { generateTotpSecret, verifyTotpStep, currentCode } from "@/lib/totp"

const PERIOD = 30
// 時間枠の途中 (枠の先頭から 10 秒) に固定する。実時計だと枠の境目で結果が揺れる。
const NOW_SEC = 1_800_000_010
const NOW_STEP = Math.floor(NOW_SEC / PERIOD)

function codeAt(secret: string, epochSec: number): string {
  return generateSync({ secret, digits: 6, period: PERIOD, epoch: epochSec })
}

describe("verifyTotpStep", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(NOW_SEC * 1000))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("正しいコードなら、一致した時間枠の番号を返す", () => {
    const secret = generateTotpSecret()
    expect(verifyTotpStep(currentCode(secret), secret)).toBe(NOW_STEP)
  })

  it("違うコード・別の秘密鍵のコードは null", () => {
    const secret = generateTotpSecret()
    const valid = currentCode(secret)
    const wrong = String((Number(valid) + 1) % 1_000_000).padStart(6, "0")
    expect(verifyTotpStep(wrong, secret)).toBeNull()
    expect(verifyTotpStep(valid, generateTotpSecret())).toBeNull()
  })

  it("6 桁の数字でなければ null", () => {
    const secret = generateTotpSecret()
    for (const bad of ["12345", "1234567", "abcdef", "", "12 456"]) {
      expect(verifyTotpStep(bad, secret)).toBeNull()
    }
  })

  it("初回 (直近の枠が null / 未指定) は使い回しの判定をしない", () => {
    const secret = generateTotpSecret()
    const code = currentCode(secret)
    expect(verifyTotpStep(code, secret, null)).toBe(NOW_STEP)
    expect(verifyTotpStep(code, secret, undefined)).toBe(NOW_STEP)
  })

  // 回帰テスト: 以前は検証するだけで、同じコードを有効な間ずっと使い回せた。
  it("受理済みの枠と同じコードは、6 桁が正しくても拒否する", () => {
    const secret = generateTotpSecret()
    const code = currentCode(secret)
    const firstStep = verifyTotpStep(code, secret)
    expect(firstStep).toBe(NOW_STEP)
    expect(verifyTotpStep(code, secret, firstStep)).toBeNull()
  })

  it("受理済みの枠より古い枠のコード (猶予内) も拒否する", () => {
    const secret = generateTotpSecret()
    const previous = codeAt(secret, NOW_SEC - PERIOD)
    // 未使用なら、時計のずれの猶予として 1 つ前の枠も通る
    expect(verifyTotpStep(previous, secret)).toBe(NOW_STEP - 1)
    // いまの枠を使ったあとは通らない
    expect(verifyTotpStep(previous, secret, NOW_STEP)).toBeNull()
  })

  it("次の枠の新しいコードは、前の枠を使ったあとでも通る", () => {
    const secret = generateTotpSecret()
    vi.setSystemTime(new Date((NOW_SEC + PERIOD) * 1000))
    expect(verifyTotpStep(currentCode(secret), secret, NOW_STEP)).toBe(NOW_STEP + 1)
  })

  it("古い枠が記録されているだけなら、いまのコードは通る", () => {
    const secret = generateTotpSecret()
    expect(verifyTotpStep(currentCode(secret), secret, NOW_STEP - 100)).toBe(NOW_STEP)
  })
})
