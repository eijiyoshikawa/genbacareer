/**
 * メイン写真が無い求人に出す「イメージ写真」。
 *
 * 求人・会社いずれにも写真が無い場合、求人の職種（category）に合う写真の中から
 * 求人 ID をシードに「決定的に」1 枚を選んで表示する。
 *
 * 決定的に選ぶ理由:
 *   - リロードのたびに変わるとちらつく / SSR と CSR で不一致になる
 *   - 同じ求人は常に同じ写真になり、見た目が安定する
 *
 * 写真の置き場所: public/images/job-defaults/<職種>-<連番>.webp（リポジトリ内）。
 * 一覧は default-job-images.manifest.ts（scripts/job-default-images/build.mjs が書き出す）。
 * 写真は AI で作ったイメージなので、表示する側で必ず「写真はイメージです」を添える
 * （JOB_IMAGE_NOTICE）。作り方・足し方は docs/job-default-images.md。
 */
import { DEFAULT_JOB_IMAGE_FILES } from "./default-job-images.manifest"

/** イメージ写真を出すときに添える注記 */
export const JOB_IMAGE_NOTICE = "写真はイメージです"

const BASE_PATH = "/images/job-defaults"

/** 職種ごとのイメージ写真（公開パス） */
export const DEFAULT_JOB_IMAGES_BY_CATEGORY: Record<string, string[]> =
  Object.fromEntries(
    Object.entries(DEFAULT_JOB_IMAGE_FILES).map(([category, files]) => [
      category,
      files.map((file) => `${BASE_PATH}/${file}`),
    ])
  )

/** 全職種のイメージ写真。職種が分からない求人（その他など）に使う */
export const DEFAULT_JOB_IMAGES: string[] = Object.values(
  DEFAULT_JOB_IMAGES_BY_CATEGORY
).flat()

/** 文字列シードから安定したハッシュ値（FNV-1a 風）を作る */
function hashSeed(seed: string): number {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * 候補配列とシードから 1 枚を決定的に選ぶ純関数（テスト用に分離）。
 * 候補が空なら null。
 */
export function pickFromImages(
  images: string[],
  seed: string
): string | null {
  if (images.length === 0) return null
  return images[hashSeed(seed) % images.length]
}

/** その職種の候補。職種に写真が無ければ全職種の写真を候補にする */
function candidatesFor(category?: string | null): string[] {
  const own = category ? DEFAULT_JOB_IMAGES_BY_CATEGORY[category] : undefined
  return own && own.length > 0 ? own : DEFAULT_JOB_IMAGES
}

/**
 * 求人 ID と職種から、イメージ写真を 1 枚決定的に選ぶ。
 * 候補が無ければ null（呼び出し側で従来のネイビー帯にフォールバック）。
 */
export function pickDefaultJobImage(
  seed: string,
  category?: string | null
): string | null {
  return pickFromImages(candidatesFor(category), seed)
}

/**
 * 1 つの画面に並ぶ求人へ、できるだけ重ならないようにイメージ写真を割り当てる。
 *
 * - まず求人 ID で決まる 1 枚（pickDefaultJobImage と同じ）を試す
 * - その写真がこの画面で既に使われていたら、同じ職種の中で「まだ使っていない写真」へずらす
 * - 職種の写真を使い切ったら、使った回数がいちばん少ない写真を使う（偏らせない）
 *
 * 並び順と求人 ID だけで決まるので、同じ一覧なら何度描いても同じ結果になる。
 * 自前の写真を持つ求人は渡さない（渡された求人すべてに割り当てる）。
 */
export function assignDefaultJobImages(
  jobs: ReadonlyArray<{ id: string; category?: string | null }>
): Map<string, string> {
  const assigned = new Map<string, string>()
  const useCount = new Map<string, number>()
  for (const job of jobs) {
    const candidates = candidatesFor(job.category)
    if (candidates.length === 0) continue
    const start = hashSeed(job.id) % candidates.length
    let best = candidates[start]
    let bestCount = useCount.get(best) ?? 0
    for (let step = 1; step < candidates.length && bestCount > 0; step++) {
      const image = candidates[(start + step) % candidates.length]
      const count = useCount.get(image) ?? 0
      if (count < bestCount) {
        best = image
        bestCount = count
      }
    }
    assigned.set(job.id, best)
    useCount.set(best, bestCount + 1)
  }
  return assigned
}
