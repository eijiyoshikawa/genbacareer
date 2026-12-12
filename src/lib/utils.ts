import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * クエリ文字列の正の整数パラメータ (page / limit 等) を安全に解釈する。
 *
 * `Math.max(1, Number("abc"))` は NaN、`Number("1.5")` は小数になり、
 * Prisma の skip/take に渡ると実行時エラー (500) になるため、
 * 非数・小数・負数・空はすべて fallback に丸め、max で上限を掛ける。
 */
export function parsePositiveInt(
  value: string | string[] | null | undefined,
  fallback: number,
  max = 10_000,
): number {
  const raw = Array.isArray(value) ? value[0] : value
  const n = Number.parseInt(raw ?? "", 10)
  if (!Number.isFinite(n) || n < 1) return fallback
  return Math.min(n, max)
}
