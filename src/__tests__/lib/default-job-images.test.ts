import { existsSync } from "node:fs"
import { join } from "node:path"
import { describe, it, expect } from "vitest"
import {
  pickFromImages,
  pickDefaultJobImage,
  assignDefaultJobImages,
  DEFAULT_JOB_IMAGES,
  DEFAULT_JOB_IMAGES_BY_CATEGORY,
} from "@/lib/default-job-images"
import { CONSTRUCTION_CATEGORY_VALUES } from "@/lib/categories"

const SAMPLE = Array.from({ length: 15 }, (_, i) => `https://cdn/${i + 1}.webp`)

describe("pickFromImages", () => {
  it("候補が空なら null", () => {
    expect(pickFromImages([], "any-seed")).toBeNull()
  })

  it("同じシードなら常に同じ画像（決定的）", () => {
    const a = pickFromImages(SAMPLE, "job-uuid-123")
    const b = pickFromImages(SAMPLE, "job-uuid-123")
    expect(a).toBe(b)
    expect(SAMPLE).toContain(a)
  })

  it("異なるシードは候補内に散らばる", () => {
    const picked = new Set(
      Array.from({ length: 200 }, (_, i) =>
        pickFromImages(SAMPLE, `seed-${i}`)
      )
    )
    // 200 シードあれば 15 枚のうち十分な種類が選ばれるはず
    expect(picked.size).toBeGreaterThan(5)
  })
})

describe("イメージ写真の一覧", () => {
  it("建設 8 職種すべてに写真がある", () => {
    for (const category of CONSTRUCTION_CATEGORY_VALUES) {
      expect(
        DEFAULT_JOB_IMAGES_BY_CATEGORY[category]?.length ?? 0,
        category
      ).toBeGreaterThan(0)
    }
  })

  it("一覧にある写真はすべて public に実在し、職種名で始まる", () => {
    for (const [category, images] of Object.entries(
      DEFAULT_JOB_IMAGES_BY_CATEGORY
    )) {
      for (const image of images) {
        expect(image.startsWith(`/images/job-defaults/${category}-`)).toBe(true)
        expect(existsSync(join(process.cwd(), "public", image)), image).toBe(
          true
        )
      }
    }
  })

  it("同じ写真が 2 回載っていない", () => {
    expect(new Set(DEFAULT_JOB_IMAGES).size).toBe(DEFAULT_JOB_IMAGES.length)
  })
})

describe("pickDefaultJobImage", () => {
  it("職種に合う写真を決定的に返す", () => {
    for (const category of CONSTRUCTION_CATEGORY_VALUES) {
      const picked = pickDefaultJobImage("job-uuid-123", category)
      expect(DEFAULT_JOB_IMAGES_BY_CATEGORY[category]).toContain(picked)
      expect(pickDefaultJobImage("job-uuid-123", category)).toBe(picked)
    }
  })

  it("職種が「その他」・不明・未指定なら全職種の写真から選ぶ", () => {
    for (const category of ["other", "unknown-category", null, undefined]) {
      const picked = pickDefaultJobImage("job-uuid-123", category)
      expect(DEFAULT_JOB_IMAGES).toContain(picked)
    }
  })
})

describe("assignDefaultJobImages", () => {
  const jobsOf = (category: string, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      id: `${category}-job-${i}`,
      category,
    }))

  it("渡した求人すべてに、その職種の写真を割り当てる", () => {
    const jobs = [...jobsOf("civil", 3), ...jobsOf("survey", 2)]
    const assigned = assignDefaultJobImages(jobs)
    expect(assigned.size).toBe(jobs.length)
    for (const job of jobs) {
      expect(DEFAULT_JOB_IMAGES_BY_CATEGORY[job.category]).toContain(
        assigned.get(job.id)
      )
    }
  })

  it("職種の写真の枚数までは、同じ画面で写真が重ならない", () => {
    for (const category of CONSTRUCTION_CATEGORY_VALUES) {
      const available = DEFAULT_JOB_IMAGES_BY_CATEGORY[category].length
      const assigned = assignDefaultJobImages(jobsOf(category, available))
      expect(new Set(assigned.values()).size, category).toBe(available)
    }
  })

  it("写真より求人が多いときは、使う回数を偏らせない", () => {
    const category = "construction"
    const available = DEFAULT_JOB_IMAGES_BY_CATEGORY[category].length
    const assigned = assignDefaultJobImages(jobsOf(category, available * 2 + 1))
    const counts = new Map<string, number>()
    for (const image of assigned.values()) {
      counts.set(image, (counts.get(image) ?? 0) + 1)
    }
    expect(counts.size).toBe(available)
    expect(Math.max(...counts.values())).toBeLessThanOrEqual(3)
    expect(Math.min(...counts.values())).toBeGreaterThanOrEqual(2)
  })

  it("同じ並びなら何度計算しても同じ結果（決定的）", () => {
    const jobs = [...jobsOf("interior", 6), ...jobsOf("other", 4)]
    expect([...assignDefaultJobImages(jobs)]).toEqual([
      ...assignDefaultJobImages(jobs),
    ])
  })

  it("重なりが無ければ、求人単体で選ぶ写真と同じになる", () => {
    const job = { id: "single-job", category: "driver" }
    expect(assignDefaultJobImages([job]).get(job.id)).toBe(
      pickDefaultJobImage(job.id, job.category)
    )
  })
})
