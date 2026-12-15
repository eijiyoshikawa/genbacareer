// next/og (satori) fetches a dynamic Google Font per glyph segment. Some symbols
// have no matching font and the fetch 400s, which breaks the ENTIRE OGP image
// render (not just that glyph). Job titles frequently contain decorative symbols
// (◇◆★☆■●▲ や罫線 │─ など) that trigger this.
//
// Strategy:
//  1) Map a few symbols to visually-equivalent CJK glyphs already covered by the
//     page fonts.
//  2) Strip decorative glyphs in the Unicode blocks that have no fetchable font.
//     These are purely decorative in titles, so removing them is safe.
const OG_TEXT_REPLACEMENTS: Record<string, string> = {
  "≪": "《",
  "≫": "》",
  // 二重矢印・白抜き矢印は Noto Sans Symbols に無く 400 になる (本番で「⇔」を確認)。
  // 取得できる単線の矢印 (← ↑ → ↓ ↔ ↕) に寄せる。
  "⇒": "→",
  "⇨": "→",
  "⇢": "→",
  "⇐": "←",
  "⇦": "←",
  "⇠": "←",
  "⇑": "↑",
  "⇧": "↑",
  "⇓": "↓",
  "⇩": "↓",
  "⇔": "↔",
  "⇄": "↔",
  "⇆": "↔",
  "⇕": "↕",
}
const OG_REPLACE_RE = new RegExp(`[${Object.keys(OG_TEXT_REPLACEMENTS).join("")}]`, "g")

// Decorative symbol blocks that 400 on dynamic font fetch:
//  - Box Drawing + Block Elements U+2500–U+259F (─ │ ┃ ▀ ▄ █ … 区切り線/ブロック)
//  - Geometric Shapes             U+25A0–U+25FF (■ □ ◆ ◇ ○ ● ◎ ▲ △ …)
//  - Misc Symbols + Dingbats       U+2600–U+27BF (★ ☆ ♪ ☀ ✓ ✶ ❤ …)
//  - Misc Symbols and Arrows       U+2B00–U+2BFF (⬛ ⭐ …)
//  - Emoji variation selectors     U+FE00–U+FE0F
//  - Arrows U+219C–U+21FF (↮ U+21AE を除く)。Google Fonts 実測で取得できるのは
//    ←↑→↓↔↕↖↗↘↙↚↛↮ のみ。よく使う二重矢印は上の置換で単線に寄せてから落とす。
// NOTE: 基本の矢印 (U+2190–219B), enclosed numbers (①…), and CJK brackets (【】《》)
// are intentionally NOT dropped — they carry meaning and are font-covered.
const OG_DROP_RANGES = /[\u219C-\u21AD\u21AF-\u21FF─-◿☀-➿⬀-⯿︀-️]/g

export function sanitizeOgText(text: string): string {
  return text
    .replace(OG_REPLACE_RE, (ch) => OG_TEXT_REPLACEMENTS[ch] ?? ch)
    .replace(OG_DROP_RANGES, "")
    // truncate() が絵文字 (サロゲートペア) の途中で切ると孤立サロゲートが残り、
    // 動的フォント取得が 400 になる。u フラグ下ではペアになっていないものだけに一致する。
    .replace(/[\ud800-\udfff]/gu, "")
    .replace(/\s{2,}/g, " ")
    .trim()
}
