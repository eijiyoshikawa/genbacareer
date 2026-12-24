// next/og (satori) fetches a dynamic Google Font per glyph segment. Some symbols
// have no matching font and the fetch 400s; the glyph is then drawn as a tofu
// box (☒) in the OGP image. Job titles frequently contain decorative symbols
// (◇◆★☆■●▲ や罫線 │─ / ⇒ ⇔ ≒ など) that trigger this.
//
// Strategy:
//  1) Map symbols to visually-equivalent glyphs that the dynamic font loader
//     can fetch (verified against the real loader, 2026-12).
//  2) Strip decorative glyphs in the Unicode blocks that have no fetchable font.
//     These are purely decorative in titles, so removing them is safe.
const OG_TEXT_REPLACEMENTS: Record<string, string> = {
  "≪": "《",
  "≫": "》",
  // 矢印 (U+2190–21FF): 基本の ←↑→↓↔↕ 等は取得できるが、⇒ ⇔ などの二重矢印は 400 になる
  "⇒": "→",
  "⇨": "→",
  "⇛": "→",
  "⇢": "→",
  "⇉": "→",
  "⇀": "→",
  "⇁": "→",
  "↠": "→",
  "↣": "→",
  "↦": "→",
  "⇾": "→",
  "⇐": "←",
  "⇦": "←",
  "⇚": "←",
  "⇠": "←",
  "⇇": "←",
  "↼": "←",
  "↽": "←",
  "↞": "←",
  "↢": "←",
  "↤": "←",
  "⇽": "←",
  "⇑": "↑",
  "⇡": "↑",
  "⇈": "↑",
  "⇓": "↓",
  "⇣": "↓",
  "⇊": "↓",
  "⇩": "↓",
  "⇔": "↔",
  "⇄": "↔",
  "⇆": "↔",
  "⇋": "↔",
  "⇌": "↔",
  "↭": "↔",
  "⇿": "↔",
  "⇕": "↕",
  "⇅": "↕",
  // 数学記号: 給与・年齢の条件で使われるもの
  "≒": "≈",
  "≦": "≤",
  "≧": "≥",
  "℃": "°C",
}

// 矢印ブロックのうち動的フォントで取得できるもの (これ以外は置換後に除去する)
//   U+2190–2199 ←↑→↓↔↕↖↗↘↙, U+219D ↝, U+21A9–21AA ↩↪, U+21B0–21B1 ↰↱,
//   U+21B3–21B5 ↳↴↵, U+21E4–21E5 ⇤⇥, U+21E7 ⇧
const OG_UNSUPPORTED_ARROWS = /[↚-↜↞-↨↫-↯↲↶-⇣⇦⇨-⇿]/g

// Decorative symbol blocks that 400 on dynamic font fetch:
//  - Box Drawing + Block Elements U+2500–U+259F (─ │ ┃ ▀ ▄ █ … 区切り線/ブロック)
//  - Geometric Shapes             U+25A0–U+25FF (■ □ ◆ ◇ ○ ● ◎ ▲ △ …)
//  - Misc Symbols + Dingbats       U+2600–U+27BF (★ ☆ ♪ ☀ ✓ ✶ ❤ …)
//  - Misc Symbols and Arrows       U+2B00–U+2BFF (⬛ ⭐ …)
//  - Emoji variation selectors     U+FE00–U+FE0F
// NOTE: enclosed numbers (①…) and CJK brackets (【】《》) are intentionally NOT
// dropped — they carry meaning and are font-covered.
const OG_DROP_RANGES = /[─-◿☀-➿⬀-⯿︀-️]/g

const OG_REPLACE_PATTERN = new RegExp(
  `[${Object.keys(OG_TEXT_REPLACEMENTS).join("")}]`,
  "g"
)

export function sanitizeOgText(text: string): string {
  return text
    .replace(OG_REPLACE_PATTERN, (ch) => OG_TEXT_REPLACEMENTS[ch] ?? ch)
    .replace(OG_UNSUPPORTED_ARROWS, "")
    .replace(OG_DROP_RANGES, "")
    // truncate() が絵文字 (サロゲートペア) の途中で切ると孤立サロゲートが残り、
    // 動的フォント取得が 400 になる。u フラグ下ではペアになっていないものだけに一致する。
    .replace(/[\ud800-\udfff]/gu, "")
    .replace(/\s{2,}/g, " ")
    .trim()
}
