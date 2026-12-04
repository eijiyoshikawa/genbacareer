/**
 * scripts/job-default-images/build.mjs
 *
 * 写真の無い求人に出す「イメージ写真」をサイトに取り込む。
 *
 *   # 選んだ写真を軽い WebP に変換して public/images/job-defaults/ に置き、一覧を書き直す
 *   node scripts/job-default-images/build.mjs --from=<写真のあるフォルダ>
 *
 *   # 一覧（src/lib/default-job-images.manifest.ts）だけ書き直す（写真を手で消したあとなど）
 *   node scripts/job-default-images/build.mjs
 *
 * 入力のファイル名は <職種>-<連番 2 桁>.png（例: civil-03.png）。職種は下の CATEGORIES のどれか。
 * それ以外の名前のファイルは取り込まない（一覧に出して知らせる）。
 * 写真の作り方・選ぶ基準は docs/job-default-images.md。
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import sharp from "sharp"

// src/lib/categories.ts の建設 8 職種と同じ並び（「その他」は全職種の写真から選ぶので持たない）
const CATEGORIES = [
  "construction",
  "civil",
  "electrical",
  "interior",
  "demolition",
  "driver",
  "management",
  "survey",
]

const OUT_DIR = "public/images/job-defaults"
const MANIFEST_PATH = "src/lib/default-job-images.manifest.ts"
const INPUT_NAME = /^([a-z]+)-(\d{2})\.(png|jpe?g|webp)$/
const OUTPUT_NAME = /^([a-z]+)-(\d{2})\.webp$/

// 一覧カードは最大でも横 640px ほど（2 倍の画面で 1280px）。16:9 にそろえる。
const WIDTH = 1280
const HEIGHT = 720
const QUALITY = 78

function parseName(pattern, name) {
  const m = pattern.exec(name)
  return m && CATEGORIES.includes(m[1]) ? { category: m[1], no: m[2] } : null
}

async function convertAll(fromDir) {
  if (!existsSync(fromDir)) {
    throw new Error(`フォルダが見つかりません: ${fromDir}`)
  }
  mkdirSync(OUT_DIR, { recursive: true })
  const skipped = []
  let converted = 0
  for (const name of readdirSync(fromDir).sort()) {
    const parsed = parseName(INPUT_NAME, name)
    if (!parsed) {
      skipped.push(name)
      continue
    }
    await sharp(join(fromDir, name))
      .resize(WIDTH, HEIGHT, { fit: "cover", position: "centre" })
      .webp({ quality: QUALITY })
      .toFile(join(OUT_DIR, `${parsed.category}-${parsed.no}.webp`))
    converted++
  }
  console.log(`変換: ${converted} 枚 → ${OUT_DIR}`)
  if (skipped.length > 0) {
    console.log(`名前が合わず取り込まなかったファイル: ${skipped.join(", ")}`)
  }
}

function writeManifest() {
  const files = existsSync(OUT_DIR) ? readdirSync(OUT_DIR).sort() : []
  const byCategory = Object.fromEntries(CATEGORIES.map((c) => [c, []]))
  for (const name of files) {
    const parsed = parseName(OUTPUT_NAME, name)
    if (parsed) byCategory[parsed.category].push(name)
  }
  const lines = [
    "// このファイルは scripts/job-default-images/build.mjs が書き出す。手で編集しない。",
    "// 写真の実体は public/images/job-defaults/ にある。",
    "export const DEFAULT_JOB_IMAGE_FILES: Record<string, string[]> = {",
    ...CATEGORIES.flatMap((category) => [
      `  ${category}: [`,
      ...byCategory[category].map((name) => `    "${name}",`),
      "  ],",
    ]),
    "}",
    "",
  ]
  writeFileSync(MANIFEST_PATH, lines.join("\n"))
  const summary = CATEGORIES.map(
    (c) => `${c} ${byCategory[c].length}`
  ).join(" / ")
  const total = CATEGORIES.reduce((n, c) => n + byCategory[c].length, 0)
  console.log(`一覧を書き出しました: 合計 ${total} 枚（${summary}）`)
}

const fromArg = process.argv.find((a) => a.startsWith("--from="))
if (fromArg) {
  await convertAll(fromArg.slice("--from=".length))
}
writeManifest()
